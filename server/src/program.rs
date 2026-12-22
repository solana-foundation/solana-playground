use std::{
    collections::HashSet,
    fs,
    io::{self, Read},
    os::unix::process::CommandExt,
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
use regex::Regex;
use uuid::Uuid;

use crate::{
    isolation::{self, OpenDir},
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
/// The compiler runs as `builder`. For [`Builder::User`] this program's directory and its build slot
/// are open only while it runs, and the slot is cleared of the last program's output first.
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

    // Keep the cleanup away from this program's directory while it builds
    let _building = Building::start(program_name);

    // Copy `Cargo.toml` into a separate directory (only once)
    let concurrency_path = Path::new(PROGRAMS_DIR).join(concurrency_id.to_string());
    let concurrency_ready_path = concurrency_path.join("ready");
    if !fs::exists(&concurrency_ready_path)? {
        info!("Initializing concurrency id {concurrency_id}");
        isolation::create_closed_dir(&concurrency_path)?;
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
    isolation::create_closed_dir(&program_path)?;
    for (path, content) in files {
        let relative_path = path.trim_start_matches('/');
        let item_path = program_path.join(relative_path);

        // Create directories when necessary
        let parent_path = item_path.parent().expect("Must have parent");
        fs::create_dir_all(parent_path)?;

        // Write file
        fs::write(item_path, content)?;
    }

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

    // Its files hold the last program's code and UUID, at paths a source could name
    remove_program_output(&concurrency_path.join("target"))?;

    // The build user writes its `target` into the slot, and the binary and its keypair beside the
    // sources. Closed again when `build` returns, after the build's processes ended
    let _open_slot = OpenDir::open(&concurrency_path)?;
    let _open_program = OpenDir::open(&program_path)?;

    let mut cmd = builder.command(Some(&concurrency_path.join("tmp")));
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

/// Package name in `programs/Cargo.toml`, which cargo names a program's output by
const PACKAGE: &str = "solpg";

/// Remove what the last build in a slot left of its program under `target`, and keep the
/// dependencies the image warmed.
///
/// Cargo puts a package's output in `<target>/<triple>/<profile>` and the folders below, in entries
/// named `[lib]<package>`, alone or before a `.` or a `-`.
fn remove_program_output(target: &Path) -> io::Result<()> {
    for triple in dirs_in(target)? {
        for profile in dirs_in(&triple)? {
            for dir in ["", "deps", ".fingerprint", "incremental"] {
                remove_package_entries(&profile.join(dir))?;
            }
        }
    }
    Ok(())
}

/// The directories in `dir`; none when it does not exist
fn dirs_in(dir: &Path) -> io::Result<Vec<PathBuf>> {
    let mut dirs = Vec::new();
    for entry in read_dir_if_exists(dir)?.into_iter().flatten() {
        let entry = entry?;
        if entry.file_type()?.is_dir() {
            dirs.push(entry.path());
        }
    }
    Ok(dirs)
}

/// Remove the entries of `dir` cargo named by [`PACKAGE`]
fn remove_package_entries(dir: &Path) -> io::Result<()> {
    for entry in read_dir_if_exists(dir)?.into_iter().flatten() {
        let entry = entry?;
        let name = entry.file_name();
        let name = name.to_string_lossy();
        let is_program = name
            .strip_prefix("lib")
            .unwrap_or(&name)
            .strip_prefix(PACKAGE)
            .is_some_and(|rest| rest.is_empty() || rest.starts_with(['.', '-']));
        if !is_program {
            continue;
        }
        if entry.file_type()?.is_dir() {
            fs::remove_dir_all(entry.path())?;
        } else {
            fs::remove_file(entry.path())?;
        }
    }
    Ok(())
}

fn read_dir_if_exists(dir: &Path) -> io::Result<Option<fs::ReadDir>> {
    match fs::read_dir(dir) {
        Ok(entries) => Ok(Some(entries)),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

/// The wrapper that runs `cargo-build-sbf` as the build user; the image installs it with the
/// sudoers rule that lets the server run it
const BUILD_WRAPPER: &str = "/usr/local/libexec/solpg/build-sbf";

/// The wrapper that checks what the build user can read; installed with [`BUILD_WRAPPER`]
const CHECK_WRAPPER: &str = "/usr/local/libexec/solpg/check-access";

/// The wrapper that kills a build's processes as the build user; installed with [`BUILD_WRAPPER`]
const KILL_WRAPPER: &str = "/usr/local/libexec/solpg/kill-build";

/// How long a killed build run by another user gets to end before the server stops waiting for it
const KILLED_BUILD_GRACE: Duration = Duration::from_secs(10);

/// Who runs the compiler for a build.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Builder {
    /// The server's own user: the compiler reads whatever the server can, its files included. Only
    /// tests build with it; the server refuses to start on it.
    Server,
    /// Another user, through `sudo` and the wrappers the image installs (`server/build-user/`).
    ///
    /// File permissions keep it from the server binary and the rest of the server's home but the
    /// toolchain ([`isolation::close_home`]), and from every program no build is using
    /// ([`OpenDir`]). It cannot signal the server, whose environment is closed to every user by
    /// [`isolation::hide_from_builds`].
    User(String),
}

impl Builder {
    /// The command that runs `cargo-build-sbf`, before its arguments.
    ///
    /// [`Builder::Server`]: the environment is cleared, then only the toolchain locators `PATH`
    /// and `HOME` are set back. [`Builder::User`]: cleared, then `sudo` resets it to its own
    /// minimal set and the wrapper sets the toolchain's `PATH` and `HOME`, and `tmp` as `TMPDIR`,
    /// which keeps temporary files in the build slot, closed with it.
    fn command(&self, tmp: Option<&Path>) -> Command {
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
                if let Some(tmp) = tmp {
                    cmd.arg("--tmp").arg(tmp);
                }
                cmd
            }
        }
    }

    /// Check at startup, before the first build, that builds can run as configured: for
    /// [`Builder::User`], that the build user can read none of the `closed` paths, this process's
    /// environment, nor a listing of the server's home; then that the toolchain runs.
    pub fn check(&self, closed: &[PathBuf]) -> anyhow::Result<()> {
        if let Self::User(user) = self {
            let mut cmd = Command::new("/usr/bin/sudo");
            cmd.env_clear()
                .args(["-n", "-u", user, "--", CHECK_WRAPPER])
                .arg(format!("/proc/{}/environ", std::process::id()))
                // Closed with the home already; named so that a server run from elsewhere is too
                .arg(std::env::current_exe()?)
                .args(closed);
            run_check(cmd, "the file access check")?;
        }
        let mut cmd = self.command(None);
        cmd.arg("--version");
        run_check(cmd, "`cargo-build-sbf --version`")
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

/// Run `cmd` to its end, failing with its stderr unless it succeeds
fn run_check(mut cmd: Command, what: &str) -> anyhow::Result<()> {
    let output = cmd.stdin(Stdio::null()).output()?;
    if !output.status.success() {
        return Err(anyhow!(
            "{what} failed ({}): {}",
            output.status,
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    Ok(())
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

    #[test]
    fn remove_program_output_keeps_the_dependencies() {
        let target = test_dir();
        let release = target.join("sbpfv3-solana-solana/release");
        let program = [
            "libsolpg.d",
            "solpg.so",
            "deps/solpg.d",
            "deps/libsolpg.rlib",
            ".fingerprint/solpg-bc42/dep-lib-solpg",
            "incremental/solpg-04b9/s-1/metadata.rmeta",
        ];
        let dependencies = [
            "deps/libsolpgother-1.rlib",
            "deps/libanchor_lang-1.rlib",
            ".fingerprint/anchor-lang-1/lib",
        ];
        for file in program.iter().chain(&dependencies) {
            let file = release.join(file);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(file, "").unwrap();
        }

        remove_program_output(&target).unwrap();

        for file in program {
            assert!(!release.join(file).exists(), "{file}");
        }
        for file in dependencies {
            assert!(release.join(file).exists(), "{file}");
        }
        assert!(!release.join("incremental/solpg-04b9").exists());
        fs::remove_dir_all(&target).unwrap();
        // A slot past the ones the image warmed has none yet
        remove_program_output(&target).unwrap();
    }

    #[test]
    fn the_program_output_is_named_by_the_manifest() {
        let manifest = include_str!("../programs/Cargo.toml");
        assert!(manifest.contains(&format!("name = \"{PACKAGE}\"")));
    }

    #[test]
    fn a_build_user_builds_through_sudo_with_no_server_env() {
        let cmd = Builder::User("solpg-build".into()).command(Some(Path::new("programs/0/tmp")));
        assert_eq!(cmd.get_program(), "/usr/bin/sudo");
        let args: Vec<_> = cmd.get_args().collect();
        assert_eq!(
            args,
            [
                "-n",
                "-u",
                "solpg-build",
                "--",
                BUILD_WRAPPER,
                "--tmp",
                "programs/0/tmp",
            ]
        );
        // Cleared, and nothing set back: the wrapper sets the toolchain's own
        assert_eq!(cmd.get_envs().count(), 0);
    }

    #[test]
    fn the_server_runs_cargo_build_sbf_itself_with_only_toolchain_env() {
        let cmd = Builder::Server.command(None);
        assert_eq!(cmd.get_program(), "cargo-build-sbf");
        assert_eq!(cmd.get_args().count(), 0);
        for (key, _) in cmd.get_envs() {
            assert!(key == "PATH" || key == "HOME", "{key:?}");
        }
    }

    #[test]
    fn tail_keeps_the_last_characters() {
        assert_eq!(tail("ab€", 2), "b€");
        assert_eq!(tail("ab", 5), "ab");
    }
}
