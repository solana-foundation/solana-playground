use std::{
    collections::HashSet,
    fs,
    io::{self, Read},
    os::unix::{fs::PermissionsExt, process::CommandExt},
    path::{Path, PathBuf},
    process::{Child, Command, ExitStatus, Stdio},
    sync::{
        mpsc::{self, RecvTimeoutError},
        LazyLock, Mutex, MutexGuard, PoisonError,
    },
    thread,
    time::{Duration, Instant, SystemTime},
};

use anyhow::anyhow;
use proc_macro2::{Delimiter, Spacing, TokenStream, TokenTree};
use regex::Regex;
use uuid::Uuid;

use crate::{
    log::{error, info, warn},
    utils::Files,
};

/// Directory name of where the programs are stored
const PROGRAMS_DIR: &str = "programs";

/// Program binary file name
pub const BINARY_FILE: &str = "binary.so";

/// Maximum amount of files to pass to the [`build`] function
pub const MAX_FILE_AMOUNT: usize = 64;

/// Maximum length of the file paths to pass to the [`build`] function
pub const MAX_PATH_LEN: usize = 128;

/// Max program build output stderr length
pub const MAX_STDERR_LEN: usize = 1024 * 1024; // 1 MiB

/// How many characters of a failed build's stderr the server log keeps
const LOGGED_STDERR_LEN: usize = 4096;

/// How long a program's build directory is kept after its last build
const BUILD_DIR_RETENTION: Duration = Duration::from_secs(24 * 60 * 60);

/// sBPF version to build for: devnet, testnet and mainnet-beta refuse to deploy v0 to v2 programs
/// (SIMD-0500).
///
/// Same as the `--arch` of the Dockerfile's builds, whose `target` each build slot reuses; a test
/// checks the two agree.
const SBPF_ARCH: &str = "v3";

/// Platform tools version, which the Dockerfile pins and sets in the environment: the Solana SDK's
/// default ships no sBPF v3 sysroot. The server runs only in its image, which always sets this, so
/// an unset value is not handled.
static PLATFORM_TOOLS_VERSION: LazyLock<Option<String>> =
    LazyLock::new(|| std::env::var("PLATFORM_TOOLS_VERSION").ok());

/// The `cargo-build-sbf` arguments that choose what to build for: `--arch` and, when given, the
/// platform tools.
fn target_args(tools_version: Option<&str>) -> Vec<&str> {
    let mut args = vec!["--arch", SBPF_ARCH];
    args.extend(tools_version.iter().flat_map(|v| ["--tools-version", v]));
    args
}

/// Build the program from the given program name and files.
///
/// `program_name` is only being used as the directory name of the program and it doesn't have an
/// effect on the name in `Cargo.toml`.
///
/// Only Rust source files starting with `/src` are allowed to be passed in, an error is returned
/// otherwise.
///
/// The build's process tree is stopped once `time_limit` passes, and an error is returned.
///
/// NOTE: This function doesn't return an error in the case of a compiler error, only for other
/// build failures.
///
/// No IDL is produced: Anchor 1.x builds one only by compiling and running user code
/// (`idl-build`), which this route does not do.
///
/// Sources that read a file at compile time are refused before anything is written, and the
/// compiler runs as `builder`.
// TODO: Remove
pub fn build(
    concurrency_id: usize,
    program_name: &str,
    files: &Files,
    time_limit: Duration,
    builder: &Builder,
) -> anyhow::Result<String> {
    // Check file count
    if files.len() > MAX_FILE_AMOUNT {
        return Err(anyhow!(
            "Exceeded maximum file amount: {} > {MAX_FILE_AMOUNT}",
            files.len()
        ));
    }

    // Check file paths
    static ALLOWED_REGEX: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^/src/[\w/-]+\.rs$").unwrap());
    for (path, _) in files {
        let is_valid = path.len() <= MAX_PATH_LEN
            && !path.contains("..")
            && !path.contains("//")
            && ALLOWED_REGEX.is_match(path);
        if !is_valid {
            return Err(anyhow!("Invalid path: {path}"));
        }
    }

    check_sources(files)?;

    // Keep the cleanup away from this program's directory while it builds
    let _building = Building::start(program_name);

    // Copy `Cargo.toml` into a separate directory (only once)
    let concurrency_path = Path::new(PROGRAMS_DIR).join(concurrency_id.to_string());
    let concurrency_ready_path = concurrency_path.join("ready");
    if !fs::exists(&concurrency_ready_path)? {
        info!("Initializing concurrency id {concurrency_id}");
        fs::create_dir_all(&concurrency_path)?;
        // A slot past the ones the image warmed: the build user writes its `target` here
        builder.share_dir(&concurrency_path)?;
        fs::copy(
            Path::new(PROGRAMS_DIR).join("Cargo.toml"),
            concurrency_path.join("Cargo.toml"),
        )?;
        fs::write(concurrency_ready_path, [])?;
        info!("Initialized concurrency id {concurrency_id}");
    }

    // A slot that survives an image upgrade would otherwise keep the old lock beside the new manifest
    fs::copy(
        Path::new(PROGRAMS_DIR).join("Cargo.lock"),
        concurrency_path.join("Cargo.lock"),
    )?;

    // Remove existing files
    //
    // TODO: Compare with existing files and only remove the unused ones instead of removing all
    let program_path = Path::new(PROGRAMS_DIR).join(program_name);
    if let Err(e) = fs::remove_dir_all(program_path.join("src"))
        && e.kind() != io::ErrorKind::NotFound
    {
        return Err(anyhow!("Failed to remove existing files: {e}"));
    };

    // Write files
    for (path, content) in files {
        let relative_path = path.trim_start_matches('/');
        let item_path = program_path.join(relative_path);

        // Create directories when necessary
        let parent_path = item_path.parent().expect("Must have parent");
        fs::create_dir_all(parent_path)?;

        // Write file
        fs::write(item_path, content)?;
    }

    // The build user writes the binary and its keypair here
    builder.share_dir(&program_path)?;

    // Stamp the directory as used now: the cleanup counts its age from this build
    fs::File::open(&program_path)?.set_modified(SystemTime::now())?;

    // Update manifest
    static MANIFEST: LazyLock<String> = LazyLock::new(|| {
        fs::read_to_string(Path::new(PROGRAMS_DIR).join("Cargo.toml"))
            .expect("Could not read manifest")
    });
    let manifest_path = concurrency_path.join("Cargo.toml");
    fs::write(
        &manifest_path,
        MANIFEST.replacen("default", &format!("../{program_name}"), 1),
    )?;

    let mut cmd = builder.command();
    cmd.args(target_args(PLATFORM_TOOLS_VERSION.as_deref()))
        .arg("--manifest-path")
        .arg(manifest_path)
        .arg("--sbf-out-dir")
        .arg(&program_path)
        .arg("--offline")
        .args(["--", "--locked"]);
    let (status, stderr) = run_with_time_limit(&mut cmd, builder, time_limit, STDERR_GRACE)
        .inspect_err(|e| warn!("Build of {program_name} in slot {concurrency_id}: {e}"))?;

    // Check output length
    if stderr.len() > MAX_STDERR_LEN {
        return Err(anyhow!(
            "Exceeded maximum build output length of {MAX_STDERR_LEN} bytes"
        ));
    }

    let stderr = String::from_utf8(stderr)?;
    check_build_output(status.success(), stderr)
}

/// The wrapper that runs `cargo-build-sbf` as the build user; the image installs it with the
/// sudoers rule that lets the server run it
const BUILD_WRAPPER: &str = "/usr/local/libexec/solpg/build-sbf";

/// The wrapper that kills a build's processes as the build user; installed with [`BUILD_WRAPPER`]
const KILL_WRAPPER: &str = "/usr/local/libexec/solpg/kill-build";

/// How long a killed build run by another user gets to end before the server stops waiting for it
const KILLED_BUILD_GRACE: Duration = Duration::from_secs(10);

/// Who runs the compiler for a build.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Builder {
    /// The server's own user: what the compiler reads, the server's files included, is limited
    /// only by [`check_sources`]. For local runs; the image selects [`Builder::User`].
    Server,
    /// Another user, through `sudo` and the wrappers the image installs (`server/build-user/`).
    ///
    /// A different uid cannot read the server binary (mode 700) nor signal the server. The
    /// server's environment is closed to every user by `isolation::hide_from_builds`, and other
    /// programs' sources only by [`check_sources`]: the build user shares the server's group.
    User(String),
}

impl Builder {
    /// The command that runs `cargo-build-sbf`, before its arguments.
    ///
    /// [`Builder::Server`]: the environment is cleared, then only the toolchain locators `PATH`
    /// and `HOME` are set back. [`Builder::User`]: cleared, then `sudo` resets it to its own
    /// minimal set and the wrapper sets the toolchain's `PATH` and `HOME`.
    fn command(&self) -> Command {
        match self {
            Self::Server => {
                let mut cmd = Command::new("cargo-build-sbf");
                cmd.env_clear()
                    .envs(["PATH", "HOME"].into_iter().filter_map(|key| {
                        std::env::var(key)
                            .inspect_err(|e| warn!("Failed to get env variable: `{key}`: {e}"))
                            .ok()
                            .map(|value| (key, value))
                    }));
                cmd
            }
            Self::User(user) => {
                let mut cmd = Command::new("/usr/bin/sudo");
                cmd.env_clear()
                    .args(["-n", "-u", user, "--", BUILD_WRAPPER]);
                cmd
            }
        }
    }

    /// Check at startup that builds can run as configured, so a broken image shows in the log
    /// before the first build fails.
    pub fn check(&self) -> anyhow::Result<()> {
        let mut cmd = self.command();
        let output = cmd.arg("--version").stdin(Stdio::null()).output()?;
        if !output.status.success() {
            return Err(anyhow!(
                "`cargo-build-sbf --version` as {self:?} failed ({}): {}",
                output.status,
                String::from_utf8_lossy(&output.stderr).trim()
            ));
        }
        Ok(())
    }

    /// Make a directory the server created writable by the build user, which writes the binary
    /// and its build output there.
    fn share_dir(&self, dir: &Path) -> io::Result<()> {
        match self {
            Self::Server => Ok(()),
            Self::User(_) => fs::set_permissions(dir, fs::Permissions::from_mode(0o775)),
        }
    }

    /// Kill every process in the process group `group`, which a build leads.
    ///
    /// Used at the time limit, when stderr stays open past the build, and whenever a build is
    /// dropped before it ends. The server cannot signal another user's processes, so for
    /// [`Builder::User`] the kill runs as that user, through [`KILL_WRAPPER`].
    fn kill_build(&self, group: u32) {
        let Self::User(user) = self else {
            kill_group(group);
            return;
        };
        match Command::new("/usr/bin/sudo")
            .env_clear()
            .args(["-n", "-u", user, "--", KILL_WRAPPER, &group.to_string()])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .output()
        {
            Ok(output) if output.status.success() => {}
            Ok(output) => error!(
                "Failed to kill build group {group} as {user} ({}): {}",
                output.status,
                String::from_utf8_lossy(&output.stderr).trim()
            ),
            Err(e) => error!("Failed to kill build group {group} as {user}: {e}"),
        }
    }
}

/// Why [`check_sources`] refuses a source
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Refusal {
    /// `include!`, `include_bytes!` or `include_str!`, called or named
    Include,
    /// The `path` or `debugger_visualizer` attribute, which load a file
    FileAttribute,
    /// `#![feature]`: the platform tools' compiler is a dev build and honours it
    Feature,
    /// Inline assembly, whose `.incbin` embeds a file
    Assembly,
    /// A `${...}` macro expression, or a macro variable inside brackets in a source that names a
    /// file attribute: through either, a macro could assemble one of the above from pieces
    MacroVariable,
    /// A source the check cannot read that holds a word the check looks for
    Unreadable,
}

impl Refusal {
    fn reason(self) -> &'static str {
        match self {
            Self::Include => "reads a file with `include!`, `include_bytes!` or `include_str!`",
            Self::FileAttribute => {
                "loads a file through a `path` or `debugger_visualizer` attribute"
            }
            Self::Feature => "turns on an unstable compiler feature (`#![feature]`)",
            Self::Assembly => "uses inline assembly",
            Self::MacroVariable => {
                "could assemble a `path` attribute from a macro variable inside brackets, or uses \
                 a `${...}` macro expression"
            }
            Self::Unreadable => "could not be checked; fix its syntax and build again",
        }
    }
}

/// Names that read a file at compile time, or embed one, wherever they appear
const REFUSED_NAMES: [(&str, Refusal); 7] = [
    ("include", Refusal::Include),
    ("include_bytes", Refusal::Include),
    ("include_str", Refusal::Include),
    ("asm", Refusal::Assembly),
    ("global_asm", Refusal::Assembly),
    ("naked_asm", Refusal::Assembly),
    ("llvm_asm", Refusal::Assembly),
];

/// Refuse sources that could read a file at compile time.
///
/// The compiler runs on the server, so such a read reaches the server's files: the bytes end up
/// in the binary `/deploy` returns, or in the compiler errors `/build` returns. The check works on
/// tokens, so comments and string literals never trip it; see [`Refusal`] for what it refuses.
/// An identifier with a refused name is refused whether or not it is called.
///
/// A source that does not tokenize cannot compile either, and the compiler stops before it expands
/// a macro in it, so it goes on to the compiler, which reports the syntax error, unless its text
/// holds a word the check looks for.
fn check_sources(files: &Files) -> anyhow::Result<()> {
    static CHECKED_WORDS: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"include|asm|feature|debugger_visualizer|path\s*=|\$").unwrap()
    });
    let refuse = |path: &str, refusal: Refusal| {
        anyhow!(
            "{path} {}, which the build server does not allow",
            refusal.reason()
        )
    };
    // A macro defined in one file can be called from another, so these two count across files
    let mut macro_variable_in_brackets = None;
    let mut names_file_attribute = false;
    for (path, content) in files {
        let Ok(tokens) = content.parse::<TokenStream>() else {
            if CHECKED_WORDS.is_match(content) {
                return Err(refuse(path, Refusal::Unreadable));
            }
            continue;
        };
        let mut scan = Scan::default();
        scan.walk(tokens, false);
        if let Some(refusal) = scan.refusal {
            return Err(refuse(path, refusal));
        }
        if scan.macro_variable_in_brackets {
            macro_variable_in_brackets.get_or_insert(path);
        }
        names_file_attribute |= scan.names_file_attribute;
    }
    match macro_variable_in_brackets {
        Some(path) if names_file_attribute => Err(refuse(path, Refusal::MacroVariable)),
        _ => Ok(()),
    }
}

/// What one source holds that could read a file at compile time.
#[derive(Default)]
struct Scan {
    /// The first construct refused on its own
    refusal: Option<Refusal>,
    /// A macro variable inside a bracket group, where it could fill in an attribute
    macro_variable_in_brackets: bool,
    /// The name of an attribute that loads a file, anywhere: an attribute assembled by a macro
    /// still takes its name from the source
    names_file_attribute: bool,
}

impl Scan {
    /// Walk `tokens`; `in_brackets` is set inside a bracket group, where attributes live.
    ///
    /// Groups wait on a work list rather than the call stack: the source comes from the caller,
    /// and nesting deep enough to overflow the stack would stop the whole server.
    fn walk(&mut self, tokens: TokenStream, in_brackets: bool) {
        let mut pending = vec![(tokens, in_brackets)];
        while let Some((tokens, in_brackets)) = pending.pop() {
            self.walk_flat(tokens, in_brackets, &mut pending);
        }
    }

    /// Walk the tokens of one group, leaving the groups inside it on `pending`.
    fn walk_flat(
        &mut self,
        tokens: TokenStream,
        in_brackets: bool,
        pending: &mut Vec<(TokenStream, bool)>,
    ) {
        let mut tokens = tokens.into_iter().peekable();
        while let Some(token) = tokens.next() {
            if self.refusal.is_some() {
                return;
            }
            match token {
                TokenTree::Ident(ident) => {
                    let name = ident.to_string();
                    let name = name.strip_prefix("r#").unwrap_or(&name);
                    if let Some((_, refusal)) = REFUSED_NAMES.iter().find(|(n, _)| *n == name) {
                        self.refusal = Some(*refusal);
                    }
                    if name == "path" || name == "debugger_visualizer" {
                        self.names_file_attribute = true;
                    }
                    if !in_brackets {
                        continue;
                    }
                    let next = tokens.peek();
                    // `==` is two `=` puncts, the first joint
                    let assigns = matches!(
                        next,
                        Some(TokenTree::Punct(p)) if p.as_char() == '=' && p.spacing() == Spacing::Alone
                    );
                    let calls = matches!(
                        next,
                        Some(TokenTree::Group(g)) if g.delimiter() == Delimiter::Parenthesis
                    );
                    if (name == "path" && assigns) || name == "debugger_visualizer" {
                        self.refusal = Some(Refusal::FileAttribute);
                    } else if name == "feature" && calls {
                        self.refusal = Some(Refusal::Feature);
                    }
                }
                TokenTree::Punct(punct) if punct.as_char() == '$' => {
                    let expression = matches!(
                        tokens.peek(),
                        Some(TokenTree::Group(g)) if g.delimiter() == Delimiter::Brace
                    );
                    if expression {
                        self.refusal = Some(Refusal::MacroVariable);
                    }
                    self.macro_variable_in_brackets |= in_brackets;
                }
                TokenTree::Group(group) => {
                    let brackets = in_brackets || group.delimiter() == Delimiter::Bracket;
                    pending.push((group.stream(), brackets));
                }
                _ => {}
            }
        }
    }
}

/// How often [`run_with_time_limit`] checks whether the process has ended
const POLL_INTERVAL: Duration = Duration::from_millis(50);

/// How long stderr may stay open after the build process has exited
const STDERR_GRACE: Duration = Duration::from_secs(5);

/// Run `cmd` in a process group of its own and return its exit status and stderr.
///
/// Once `limit` passes, the process group is killed, which stops the compiler processes `cmd`
/// started unless one left the group, and an error saying the build timed out is returned.
/// A process left in the group that still holds stderr open after the build process exits is
/// killed after `grace`, and the output read so far is returned with the build's status.
/// Stderr is kept up to one byte past [`MAX_STDERR_LEN`], enough for the caller to see it was
/// exceeded; the rest is drained.
fn run_with_time_limit(
    cmd: &mut Command,
    builder: &Builder,
    limit: Duration,
    grace: Duration,
) -> anyhow::Result<(ExitStatus, Vec<u8>)> {
    let deadline = Instant::now() + limit;
    let mut child = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .process_group(0)
        .spawn()?;
    let stderr = child.stderr.take().expect("stderr is piped");
    let mut group = ProcessGroup {
        child,
        builder: builder.clone(),
    };

    let (sender, receiver) = mpsc::channel();
    thread::spawn(move || sender.send(read_capped(stderr, MAX_STDERR_LEN + 1)));

    let status = loop {
        if let Some(status) = group.child.try_wait()? {
            break status;
        }
        if Instant::now() >= deadline {
            // Dropping `group` kills the group and reaps the build process
            return Err(anyhow!("Build timed out after {} seconds", limit.as_secs()));
        }
        thread::sleep(POLL_INTERVAL);
    };

    let output_error = || anyhow!("Failed to read the build output");
    let stderr = match receiver.recv_timeout(grace) {
        Ok(stderr) => stderr,
        Err(RecvTimeoutError::Timeout) => {
            builder.kill_build(group.child.id());
            receiver.recv_timeout(grace).map_err(|_| output_error())?
        }
        Err(RecvTimeoutError::Disconnected) => return Err(output_error()),
    };
    Ok((
        status,
        stderr.map_err(|e| anyhow!("{}: {e}", output_error()))?,
    ))
}

/// A build process leading its own process group.
///
/// Dropped before the build process has been reaped, it kills the group and reaps the process,
/// so no path out of [`run_with_time_limit`] leaves a build running.
struct ProcessGroup {
    child: Child,
    builder: Builder,
}

impl Drop for ProcessGroup {
    fn drop(&mut self) {
        if let Ok(Some(_)) = self.child.try_wait() {
            return;
        }
        let id = self.child.id();
        self.builder.kill_build(id);
        if matches!(self.builder, Builder::User(_)) {
            // The build process is `sudo`, which runs as root: the server cannot kill it, and it
            // ends once the build it ran is killed. A wait for it is bounded, so a kill that did
            // not take holds the request no longer than this
            let deadline = Instant::now() + KILLED_BUILD_GRACE;
            loop {
                match self.child.try_wait() {
                    Ok(Some(_)) => return,
                    Ok(None) if Instant::now() < deadline => thread::sleep(POLL_INTERVAL),
                    Ok(None) => {
                        error!("Build {id} still runs {KILLED_BUILD_GRACE:?} after its kill");
                        return;
                    }
                    Err(e) => {
                        error!("Failed to wait for build process {id}: {e}");
                        return;
                    }
                }
            }
        }
        if let Err(e) = self.child.kill() {
            error!("Failed to kill build process {id}: {e}");
        }
        if let Err(e) = self.child.wait() {
            error!("Failed to reap build process {id}: {e}");
        }
    }
}

/// Read up to `cap` bytes and drain the rest, so the writer never blocks on a full pipe.
fn read_capped(reader: impl Read, cap: usize) -> io::Result<Vec<u8>> {
    let mut reader = reader;
    let mut kept = Vec::new();
    reader.by_ref().take(cap as u64).read_to_end(&mut kept)?;
    io::copy(&mut reader, &mut io::sink())?;
    Ok(kept)
}

/// Kill every process in the process group `group`.
///
/// The group id is the build process's pid. While the build process is not reaped, or the group
/// still has a member, the kernel does not hand that id to another process or group.
fn kill_group(group: u32) {
    let Ok(group) = i32::try_from(group) else {
        error!("Process group id out of range: {group}");
        return;
    };
    // SAFETY: `kill` takes no pointers; a negative pid addresses a process group.
    if unsafe { libc::kill(-group, libc::SIGKILL) } != 0 {
        let e = io::Error::last_os_error();
        // ESRCH: the group is already empty. EPERM: macOS answers so for a group whose only
        // member is a zombie.
        if !matches!(e.raw_os_error(), Some(libc::ESRCH | libc::EPERM)) {
            error!("Failed to kill process group {group}: {e}");
        }
    }
}

/// Programs whose build is running, so the cleanup leaves their directories alone
static BUILDING: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(Default::default);

/// Lock [`BUILDING`], whose set stays valid even if a holder panicked.
fn building() -> MutexGuard<'static, HashSet<String>> {
    BUILDING.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Marks a program as building until dropped.
struct Building(String);

impl Building {
    fn start(program_name: &str) -> Self {
        building().insert(program_name.to_owned());
        Self(program_name.to_owned())
    }
}

impl Drop for Building {
    fn drop(&mut self) {
        building().remove(&self.0);
    }
}

/// Remove the program build directories under the programs directory that no build has used
/// for longer than [`BUILD_DIR_RETENTION`].
pub fn remove_old_build_dirs() {
    remove_build_dirs_older_than(
        Path::new(PROGRAMS_DIR),
        BUILD_DIR_RETENTION,
        SystemTime::now(),
    );
}

/// Remove the program build directories under `root` last used more than `retention` before
/// `now`, and return how many were removed.
///
/// Only directories named by a program UUID are build directories: the concurrency slots, the
/// manifest and the default program stay. [`build`] stamps its directory's modification time,
/// so the age counts from the last build, and a directory whose build is running is skipped.
fn remove_build_dirs_older_than(root: &Path, retention: Duration, now: SystemTime) -> usize {
    let entries = match fs::read_dir(root) {
        Ok(entries) => entries,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return 0,
        Err(e) => {
            error!("Failed to read {}: {e}", root.display());
            return 0;
        }
    };

    let mut removed = 0;
    for entry in entries {
        let entry = match entry {
            Ok(entry) => entry,
            Err(e) => {
                warn!("Failed to read an entry of {}: {e}", root.display());
                continue;
            }
        };
        let Some(name) = entry.file_name().to_str().map(ToOwned::to_owned) else {
            continue;
        };
        if Uuid::try_parse(&name).is_err() {
            continue;
        }

        // Held through the removal, so a build of this program cannot start meanwhile
        let building = building();
        if building.contains(&name) {
            continue;
        }
        let path = entry.path();
        let modified = match fs::metadata(&path).and_then(|meta| meta.modified()) {
            Ok(modified) => modified,
            Err(e) => {
                warn!("Failed to read the age of {}: {e}", path.display());
                continue;
            }
        };
        // A modification time after `now` is not old
        let is_old = now
            .duration_since(modified)
            .is_ok_and(|age| age > retention);
        if !is_old || !path.is_dir() {
            continue;
        }
        match fs::remove_dir_all(&path) {
            Ok(()) => removed += 1,
            Err(e) => error!("Failed to remove {}: {e}", path.display()),
        }
        drop(building);
    }

    if removed > 0 {
        info!("Removed {removed} old build directories");
    }
    removed
}

/// Marks the compiler errors the client shows to the user as a failed build
const COMPILE_ERROR_MARKER: &str = "error: could not compile";

/// Return the stderr of a build that succeeded or failed to compile, and an error otherwise.
fn check_build_output(success: bool, stderr: String) -> anyhow::Result<String> {
    // The client reads failure only from the compile error marker, so any other failure would pass as success
    if !success && !stderr.contains(COMPILE_ERROR_MARKER) {
        // The output names server paths and the toolchain, so only the server log sees it
        error!(
            "Build failed outside the compiler: {}",
            tail(&stderr, LOGGED_STDERR_LEN)
        );
        return Err(anyhow!("Build failed on the server"));
    }

    // A crash of the toolchain also reads as a compile error, so the client shows it as the user's
    if !success && is_toolchain_failure(&stderr) {
        warn!(
            "Build failed in the toolchain: {}",
            tail(&stderr, LOGGED_STDERR_LEN)
        );
    }

    Ok(stderr)
}

/// Whether build output shows the compiler or the linker failing, rather than the program's code
fn is_toolchain_failure(stderr: &str) -> bool {
    [
        "LLVM ERROR",
        "internal compiler error",
        "rust-lld: error",
        "error: linking with",
    ]
    .iter()
    .any(|marker| stderr.contains(marker))
}

/// The last `max_chars` characters of `text`, where cargo prints the cause
fn tail(text: &str, max_chars: usize) -> &str {
    let start = text
        .char_indices()
        .rev()
        .nth(max_chars.saturating_sub(1))
        .map_or(0, |(index, _)| index);
    &text[start..]
}

/// Read the program ELF and return its bytes.
///
/// In order for the program binary to exist, the program must be built using the [`build`] function
/// before this command is executed.
// TODO: Remove
pub async fn get_binary(program_name: &str) -> tokio::io::Result<Vec<u8>> {
    let binary_path = Path::new(PROGRAMS_DIR).join(program_name).join("solpg.so");
    tokio::fs::read(binary_path).await
}

/// Get the path to the process output directory.
pub fn get_out_path() -> PathBuf {
    Path::new(PROGRAMS_DIR).join("out")
}

/// Get the path to the program output directory.
///
/// `uuid` becomes a path component: pass it through [`check_uuid`] first.
pub fn get_program_out_path(uuid: &str) -> PathBuf {
    get_out_path().join(uuid)
}

/// Whether `name` is a folder the unstable routes keep under [`get_out_path`]: a program's,
/// named by its UUID, or a request's scratch folder.
pub fn is_out_dir_name(name: &str) -> bool {
    check_uuid(name).is_ok() || crate::host_fs::is_scratch_name(name)
}

/// Largest program binary the unstable routes keep and serve: Solana's
/// `MAX_PERMITTED_DATA_LENGTH`, the largest account a program can be deployed to.
pub const MAX_BINARY_LEN: usize = 10 * 1024 * 1024; // 10 MiB

/// Fail with "Invalid UUID" unless `uuid` parses as a UUID, so a value used as a path component
/// cannot name another folder, such as `..`.
pub fn check_uuid(uuid: &str) -> anyhow::Result<()> {
    Uuid::try_parse(uuid)
        .map(|_| ())
        .map_err(|_| anyhow!("Invalid UUID"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn check_uuid_rejects_paths() {
        for uuid in [
            "../x",
            "a/b",
            "..",
            "",
            "../../etc",
            "0b9f4d3e-6c1a-4f7e-9a2b-3c4d5e6f7a8b/..",
        ] {
            let error = check_uuid(uuid).unwrap_err();
            assert_eq!(error.to_string(), "Invalid UUID", "{uuid}");
        }
    }

    #[test]
    fn out_dir_names_are_program_uuids_and_scratch_folders() {
        assert!(is_out_dir_name(&Uuid::new_v4().to_string()));
        assert!(is_out_dir_name(&format!("tmp-{}", Uuid::new_v4())));
        assert!(!is_out_dir_name("Cargo.toml"));
        assert!(!is_out_dir_name(".."));
    }

    #[test]
    fn check_uuid_accepts_uuids() {
        check_uuid("0b9f4d3e-6c1a-4f7e-9a2b-3c4d5e6f7a8b").unwrap();
        check_uuid(&Uuid::new_v4().to_string()).unwrap();
    }

    #[test]
    fn check_build_output_passes_success_and_compile_errors() {
        assert!(check_build_output(true, String::new()).is_ok());
        let compile_error = format!("{COMPILE_ERROR_MARKER} `solpg`");
        assert_eq!(
            check_build_output(false, compile_error.clone()).unwrap(),
            compile_error
        );
    }

    #[test]
    fn target_args_build_sbpf_v3_on_the_given_tools() {
        assert_eq!(
            target_args(Some("v1.58")),
            ["--arch", "v3", "--tools-version", "v1.58"]
        );
        assert_eq!(target_args(None), ["--arch", "v3"]);
    }

    /// Each build slot reuses the `target` the image's builds warmed, which only holds while the
    /// image builds with the arguments `build` passes, from the variable it reads.
    #[test]
    fn the_image_builds_with_the_same_target_args() {
        let dockerfile = include_str!("../Dockerfile").replace("\\\n", " ");
        let builds: Vec<_> = dockerfile
            .lines()
            .filter(|line| line.starts_with("RUN ") && line.contains("cargo-build-sbf "))
            .collect();
        assert_eq!(builds.len(), 2, "the default program and the slot loop");
        let expected = format!(
            "cargo-build-sbf {}",
            target_args(Some("\"${PLATFORM_TOOLS_VERSION}\"")).join(" ")
        );
        for build in builds {
            let build = build.split_whitespace().collect::<Vec<_>>().join(" ");
            assert!(build.contains(&expected), "{build}");
        }
        assert!(dockerfile
            .lines()
            .any(|line| line.starts_with("ENV PLATFORM_TOOLS_VERSION=")));
    }

    #[test]
    fn toolchain_failures_are_told_from_compile_errors() {
        for stderr in [
            "LLVM ERROR: unsupported relocation",
            "error: internal compiler error: unexpected panic",
            "rust-lld: error: relocation out of range",
            "error: linking with `rust-lld` failed: exit status: 1",
        ] {
            assert!(is_toolchain_failure(stderr), "{stderr}");
        }
        assert!(!is_toolchain_failure(
            "error[E0425]: cannot find value `x` in this scope"
        ));
    }

    #[test]
    fn check_build_output_rejects_other_failures_without_their_output() {
        let error = check_build_output(false, "error: no matching package".into()).unwrap_err();
        assert_eq!(error.to_string(), "Build failed on the server");
    }

    #[test]
    fn run_with_time_limit_returns_status_and_stderr_within_the_limit() {
        let (status, stderr) = run_with_time_limit(
            Command::new("sh").args(["-c", "echo built >&2"]),
            &Builder::Server,
            Duration::from_secs(10),
            STDERR_GRACE,
        )
        .unwrap();
        assert!(status.success());
        assert_eq!(stderr, b"built\n");
    }

    #[test]
    fn run_with_time_limit_stops_the_process_group_at_the_limit() {
        let dir = test_dir();
        let pid_file = dir.join("pid");
        let script = format!("sleep 30 & echo $! > {}; wait", pid_file.display());
        let started = Instant::now();

        let error = run_with_time_limit(
            Command::new("sh").args(["-c", &script]),
            &Builder::Server,
            Duration::from_secs(2),
            STDERR_GRACE,
        )
        .unwrap_err();

        assert_eq!(error.to_string(), "Build timed out after 2 seconds");
        assert!(started.elapsed() < Duration::from_secs(6));
        let child = read_pid(&pid_file);
        assert!(eventually(|| !is_running(child)), "child {child} survived");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn run_with_time_limit_returns_the_output_when_a_child_keeps_stderr_open() {
        // The build process exits at once; the child it leaves behind keeps stderr open
        let dir = test_dir();
        let pid_file = dir.join("pid");
        let script = format!(
            "echo built >&2; sleep 30 & echo $! > {}",
            pid_file.display()
        );
        let started = Instant::now();

        let (status, stderr) = run_with_time_limit(
            Command::new("sh").args(["-c", &script]),
            &Builder::Server,
            Duration::from_secs(30),
            Duration::from_millis(500),
        )
        .unwrap();

        assert!(status.success());
        assert_eq!(stderr, b"built\n");
        assert!(started.elapsed() < Duration::from_secs(5));
        let child = read_pid(&pid_file);
        assert!(eventually(|| !is_running(child)), "child {child} survived");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn read_capped_keeps_the_cap_and_drains_the_rest() {
        let input = vec![b'x'; 10_000];
        let mut reader = &input[..];
        assert_eq!(read_capped(&mut reader, 10).unwrap(), vec![b'x'; 10]);
        assert!(reader.is_empty());
    }

    #[test]
    fn remove_build_dirs_older_than_removes_only_old_program_dirs() {
        let root = test_dir();
        let old = root.join(Uuid::new_v4().to_string());
        let recent = root.join(Uuid::new_v4().to_string());
        let building_now = root.join(Uuid::new_v4().to_string());
        let slot = root.join("0");
        for dir in [&old, &recent, &building_now, &slot] {
            fs::create_dir_all(dir.join("src")).unwrap();
        }
        fs::write(root.join("Cargo.toml"), "").unwrap();
        let day = Duration::from_secs(24 * 60 * 60);
        let now = SystemTime::now() + day + Duration::from_secs(60);
        // Only `recent` was built since
        fs::File::open(&recent).unwrap().set_modified(now).unwrap();
        let building_name = building_now.file_name().unwrap().to_str().unwrap();
        let building = Building::start(building_name);

        assert_eq!(remove_build_dirs_older_than(&root, day, now), 1);

        assert!(!old.exists());
        assert!(recent.exists());
        assert!(building_now.exists());
        assert!(slot.exists());
        assert!(root.join("Cargo.toml").exists());

        drop(building);
        assert_eq!(remove_build_dirs_older_than(&root, day, now), 1);
        assert!(!building_now.exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn remove_build_dirs_older_than_ignores_a_missing_root() {
        let root = std::env::temp_dir().join(format!("solpg-test-{}", Uuid::new_v4()));
        assert_eq!(
            remove_build_dirs_older_than(&root, Duration::ZERO, SystemTime::now()),
            0
        );
    }

    /// A fresh directory under the system temp directory
    fn test_dir() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("solpg-test-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// Whether `condition` holds within two seconds
    fn eventually(condition: impl Fn() -> bool) -> bool {
        let deadline = Instant::now() + Duration::from_secs(2);
        while Instant::now() < deadline {
            if condition() {
                return true;
            }
            thread::sleep(Duration::from_millis(20));
        }
        false
    }

    /// The pid a test script wrote, once it is there
    fn read_pid(path: &Path) -> i32 {
        assert!(eventually(|| path.exists()), "no pid in {}", path.display());
        fs::read_to_string(path).unwrap().trim().parse().unwrap()
    }

    /// Whether `pid` is alive; a zombie, which `kill(pid, 0)` still finds, is not
    fn is_running(pid: i32) -> bool {
        let output = Command::new("ps")
            .args(["-o", "stat=", "-p", &pid.to_string()])
            .output()
            .unwrap();
        let state = String::from_utf8_lossy(&output.stdout);
        let state = state.trim();
        !state.is_empty() && !state.starts_with('Z')
    }

    fn sources(files: &[(&str, &str)]) -> Files {
        files
            .iter()
            .map(|(path, content)| ((*path).to_owned(), (*content).to_owned()))
            .collect()
    }

    #[test]
    fn a_build_user_runs_the_wrapper_through_sudo_with_no_server_env() {
        let cmd = Builder::User("solpg-build".into()).command();
        assert_eq!(cmd.get_program(), "/usr/bin/sudo");
        let args: Vec<_> = cmd.get_args().collect();
        assert_eq!(args, ["-n", "-u", "solpg-build", "--", BUILD_WRAPPER]);
        // Cleared, and nothing set back: the wrapper sets the toolchain's own
        assert_eq!(cmd.get_envs().count(), 0);
    }

    #[test]
    fn the_server_runs_cargo_build_sbf_itself_with_only_toolchain_env() {
        let cmd = Builder::Server.command();
        assert_eq!(cmd.get_program(), "cargo-build-sbf");
        assert_eq!(cmd.get_args().count(), 0);
        for (key, _) in cmd.get_envs() {
            assert!(key == "PATH" || key == "HOME", "{key:?}");
        }
    }

    #[test]
    fn check_sources_passes_ordinary_program_code() {
        let code = r###"
            use anchor_lang::prelude::*;
            mod instructions;
            declare_id!("11111111111111111111111111111111");
            #[derive(Accounts)]
            pub struct Init<'info> {
                #[account(init, payer = user, space = 8 + 8, seeds = [b"path"], bump)]
                pub data: Account<'info, Data>,
                #[account(mut)]
                pub user: Signer<'info>,
                pub system_program: Program<'info, System>,
            }
            #[account]
            pub struct Data { pub included: u64 }
            fn f(path: &str) -> bool { let path_len = path.len(); path_len > 0 }
            #[doc = "A path"]
            fn g() {}
            #[cfg(feature = "devnet")]
            fn h() {}
            macro_rules! double { ($x:expr) => { $x * 2 } }
            macro_rules! seeds { ($k:expr) => { ($k, b"x") } }
            // Comments and strings may say include_bytes!("/x") or #[path = "/x"]
            /* nested /* include!("/x") */ global_asm!("") */
            const NOTE: &str = "include_str!(\"/x\")";
            const RAW: &str = r##"#![feature(asm)] include!("/x")"##;
            const QUOTE: char = '\'';
            #[account(constraint = path == other, has_one = user)]
            pub struct H {}
        "###;
        assert_eq!(
            check_sources(&sources(&[("/src/lib.rs", code)])).map_err(|e| e.to_string()),
            Ok(())
        );
    }

    #[test]
    fn check_sources_passes_the_default_program() {
        let code = include_str!("../programs/default/src/lib.rs");
        assert!(check_sources(&sources(&[("/src/lib.rs", code)])).is_ok());
    }

    /// The refusal `check_sources` gives `code` as `/src/lib.rs`, checked to name the file
    fn refused(code: &str) -> String {
        let error = check_sources(&sources(&[("/src/lib.rs", code)]))
            .expect_err(code)
            .to_string();
        assert!(error.starts_with("/src/lib.rs "), "{code}: {error}");
        error
    }

    fn assert_refused(cases: &[&str], refusal: Refusal) {
        for code in cases {
            let error = refused(code);
            assert!(error.contains(refusal.reason()), "{code}: {error}");
        }
    }

    #[test]
    fn check_sources_refuses_the_include_macros() {
        assert_refused(
            &[
                r#"static S: &[u8] = include_bytes!("/proc/1/environ");"#,
                r#"const S: &str = include_str!("../../0/Cargo.toml");"#,
                r#"include!("/etc/hosts");"#,
                r#"static S: &[u8] = ::core::include_bytes !("/x");"#,
                r#"macro_rules! m { ($i:ident) => { $i!("/x") } } m!(include_bytes);"#,
                r#"use core::include_str as read; const S: &str = read!("/x");"#,
                r#"#[doc = include_str!("/x")] fn f() {}"#,
                r#"static S: &[u8] = r#include_bytes!("/x");"#,
                r#"m! { include_bytes!("/x") }"#,
                r#"/* /* */ */ const S: &[u8] = include_bytes!("/x");"#,
                r#"const Q: char = '\''; include!("/x");"#,
                r###"const R: &str = r#"x"#; include!("/x");"###,
                "let include = true;",
            ],
            Refusal::Include,
        );
    }

    #[test]
    fn check_sources_refuses_a_file_attribute() {
        assert_refused(
            &[
                r#"#[path = "/proc/1/environ"] mod env;"#,
                r#"#[ path="/x" ] mod x;"#,
                r#"#[cfg_attr(all(), path = "/x")] mod x;"#,
                r#"#![path = "/x"]"#,
                r#"# [path = "/x"] mod x;"#,
                r#"macro_rules! m { ($p:tt) => { $p [path = "/x"] mod x; } } m!(#);"#,
                r#"#![debugger_visualizer(gdb_script_file = "/proc/1/environ")]"#,
            ],
            Refusal::FileAttribute,
        );
    }

    #[test]
    fn check_sources_refuses_unstable_features_and_assembly() {
        assert_refused(
            &[
                "#![feature(asm_experimental_arch)]",
                "#![cfg_attr(all(), feature(macro_metavar_expr_concat))]",
            ],
            Refusal::Feature,
        );
        assert_refused(
            &[
                r#"core::arch::global_asm!(".incbin \"/proc/1/environ\"");"#,
                r#"fn f() { unsafe { core::arch::asm!(".incbin \"/x\"") } }"#,
            ],
            Refusal::Assembly,
        );
    }

    #[test]
    fn check_sources_refuses_a_macro_variable_that_could_assemble_a_read() {
        assert_refused(
            &[
                r#"macro_rules! m { ($a:ident, $p:literal) => { #[$a = $p] mod x; } } m!(path, "/x");"#,
                r#"macro_rules! m { ($($t:tt)*) => { #[$($t)*] mod x; } } m!(path = "/x");"#,
                r#"macro_rules! m { ($p:literal) => { ${concat(inc, lude_bytes)}!($p) } }"#,
            ],
            Refusal::MacroVariable,
        );
        // Refused too, though harmless: the source also names `path`
        assert_refused(
            &["macro_rules! m { ($x:expr) => { [$x] } } fn f(path: &str) {}"],
            Refusal::MacroVariable,
        );
    }

    #[test]
    fn check_sources_survives_a_deeply_nested_source() {
        // Fits in the 1 MiB body limit; deeper than a thread's stack can recurse
        let depth = 200_000;
        let code = format!("fn f() {{ {}{} }}", "(".repeat(depth), ")".repeat(depth));
        let nested = std::thread::Builder::new()
            .stack_size(2 << 20)
            .spawn(move || check_sources(&sources(&[("/src/lib.rs", &code)])).is_ok())
            .unwrap()
            .join();
        assert!(matches!(nested, Ok(true)), "{nested:?}");
    }

    #[test]
    fn check_sources_refuses_a_macro_variable_and_a_file_attribute_name_in_different_files() {
        let files = sources(&[
            ("/src/lib.rs", r#"#[macro_use] mod a; m!(path, "/x");"#),
            (
                "/src/a.rs",
                "macro_rules! m { ($a:ident, $p:literal) => { #[$a = $p] mod x; } }",
            ),
        ]);
        let error = check_sources(&files).unwrap_err().to_string();
        assert!(error.starts_with("/src/a.rs "), "{error}");
        assert!(error.contains(Refusal::MacroVariable.reason()), "{error}");
    }

    #[test]
    fn check_sources_passes_a_macro_variable_in_brackets_when_no_file_attribute_is_named() {
        let code = r#"
            macro_rules! signer_seeds {
                ($seed:expr, $bump:expr) => { &[$seed.as_ref(), &[$bump]] };
            }
            macro_rules! list { ($($x:expr),*) => { vec![$($x),*] } }
        "#;
        assert!(check_sources(&sources(&[("/src/lib.rs", code)])).is_ok());
    }

    #[test]
    fn check_sources_passes_an_untokenizable_source_to_the_compiler() {
        // The compiler reports the syntax error; it expands no macro in a source it cannot lex
        assert!(check_sources(&sources(&[("/src/lib.rs", "fn f() {")])).is_ok());
        assert_refused(&[r#"fn f() { include_bytes!("/x")"#], Refusal::Unreadable);
    }

    #[test]
    fn check_sources_names_the_file_that_reads() {
        let files = sources(&[
            ("/src/lib.rs", "mod a;"),
            ("/src/a.rs", r#"const A: &str = include_str!("/x");"#),
        ]);
        let error = check_sources(&files).unwrap_err().to_string();
        assert!(error.starts_with("/src/a.rs "), "{error}");
        assert!(error.contains(Refusal::Include.reason()), "{error}");
    }

    #[test]
    fn build_refuses_a_source_before_writing_anything() {
        let program = Uuid::new_v4().to_string();
        let files = sources(&[("/src/lib.rs", r#"include!("/x");"#)]);

        let error = build(
            0,
            &program,
            &files,
            Duration::from_secs(1),
            &Builder::Server,
        )
        .unwrap_err()
        .to_string();

        assert!(error.contains(Refusal::Include.reason()), "{error}");
        assert!(!Path::new(PROGRAMS_DIR).join(&program).exists());
    }

    #[test]
    fn tail_keeps_the_last_characters() {
        assert_eq!(tail("ab€", 2), "b€");
        assert_eq!(tail("ab", 5), "ab");
    }
}
