//! Runs `cargo-build-sbf` for the stable build server under Landlock.
//!
//! Unrelated to `src/sandbox.rs`, the Docker sandboxes of the unstable routes: this confines the
//! stable `/build` route's compiler, and goes when that route does.
//!
//! The build user runs this through `server/build-user/build-sbf`, after `sudo`: Landlock sets
//! `no_new_privs`, which would stop `sudo` itself if Landlock came first. The ruleset lets the
//! compiler read the toolchain and write only the directories the server names, so a source
//! that reads a file at compile time (`include_bytes!`, `#[path]`, `.incbin`, ...) gets a
//! permission error for anything else: the server's files, its `/proc` entries, and other
//! programs' sources under `programs/`.
//!
//! A kernel without Landlock fails every mode but `--help`: builds never run unconfined here.
//!
//! Usage:
//! - `landlock-build --write <dir>... [--tmp <dir>] -- <cargo-build-sbf args>`: build, with read and
//!   write access to each `<dir>`, which must lie under `$HOME/programs`, and `TMPDIR` at `<dir>`
//!   given by `--tmp`, created if missing.
//! - `landlock-build --check`: apply the ruleset and check that it holds, for the server's startup.
//! - `landlock-build --help`: print this usage without applying anything, for the image build,
//!   which may run where Landlock is missing.

use std::process::ExitCode;

const USAGE: &str = "usage: landlock-build --write <dir>... [--tmp <dir>] -- <cargo-build-sbf args>
       landlock-build --check
       landlock-build --help";

fn main() -> ExitCode {
    match run() {
        Ok(code) => code,
        Err(e) => {
            eprintln!("landlock-build: {e:#}");
            ExitCode::from(2)
        }
    }
}

#[cfg(not(target_os = "linux"))]
fn run() -> anyhow::Result<ExitCode> {
    anyhow::bail!("Landlock exists only on Linux")
}

#[cfg(target_os = "linux")]
fn run() -> anyhow::Result<ExitCode> {
    linux::run()
}

#[cfg(target_os = "linux")]
mod linux {
    use std::{
        env,
        ffi::OsString,
        fs, io,
        os::unix::process::CommandExt,
        path::{Path, PathBuf},
        process::{Command, ExitCode},
    };

    use anyhow::{anyhow, bail, ensure, Context};
    use landlock::{
        path_beneath_rules, Access, AccessFs, AccessNet, CompatLevel, Compatible, Ruleset,
        RulesetAttr, RulesetCreatedAttr, RulesetStatus, ABI,
    };

    use super::USAGE;

    /// Read and run anywhere beneath these: the system, and harmless facts about the machine
    /// that the toolchain asks for (CPU count, memory). Paths that do not exist are skipped.
    const READ_ONLY: &[&str] = &[
        "/usr",
        "/bin",
        "/sbin",
        "/lib",
        "/lib32",
        "/lib64",
        "/etc",
        "/dev/random",
        "/dev/urandom",
        "/proc/cpuinfo",
        "/proc/meminfo",
        "/sys/devices/system/cpu",
        "/sys/fs/cgroup",
    ];

    /// Read and run beneath these, relative to `$HOME`: the Rust and Solana toolchains, and the
    /// manifest above the build slots, which cargo reads while it looks for a workspace
    const HOME_READ_ONLY: &[&str] = &[
        ".rustup",
        ".local/share/solana",
        ".cache/solana",
        "programs/Cargo.toml",
    ];

    /// Read and write beneath these: `/dev/null`, and cargo's home, where it takes its locks and
    /// keeps its registry caches. File permissions still keep the build user from changing
    /// anything there but those
    const READ_WRITE: &[&str] = &["/dev/null"];
    const HOME_READ_WRITE: &[&str] = &[".cargo"];

    /// Where the directories a build writes must lie, relative to `$HOME`
    const PROGRAMS_DIR: &str = "programs";

    enum Mode {
        Build {
            write: Vec<PathBuf>,
            tmp: Option<PathBuf>,
            args: Vec<OsString>,
        },
        Check,
        Help,
    }

    pub fn run() -> anyhow::Result<ExitCode> {
        let home = PathBuf::from(env::var_os("HOME").context("HOME is not set")?);
        match parse(env::args_os().skip(1))? {
            Mode::Help => {
                println!("{USAGE}");
                Ok(ExitCode::SUCCESS)
            }
            Mode::Check => {
                check(&home)?;
                println!("Landlock holds");
                Ok(ExitCode::SUCCESS)
            }
            Mode::Build { write, tmp, args } => {
                let programs = home.join(PROGRAMS_DIR).canonicalize()?;
                let mut writable = write
                    .iter()
                    .map(|dir| writable_dir(dir, &programs))
                    .collect::<anyhow::Result<Vec<_>>>()?;
                let tmp = match tmp {
                    Some(tmp) => {
                        fs::create_dir_all(&tmp)
                            .with_context(|| format!("cannot create {}", tmp.display()))?;
                        let tmp = writable_dir(&tmp, &programs)?;
                        writable.push(tmp.clone());
                        Some(tmp)
                    }
                    None => None,
                };
                restrict(&home, &writable)?;

                let mut cmd = Command::new("cargo-build-sbf");
                cmd.args(args);
                if let Some(tmp) = tmp {
                    cmd.env("TMPDIR", tmp);
                }
                // Returns only if the command could not start
                Err(anyhow!(cmd.exec()).context("cannot run cargo-build-sbf"))
            }
        }
    }

    fn parse(args: impl Iterator<Item = OsString>) -> anyhow::Result<Mode> {
        let mut args = args.peekable();
        match args.peek().and_then(|arg| arg.to_str()) {
            Some("--help") => return Ok(Mode::Help),
            Some("--check") => {
                args.next();
                ensure!(args.next().is_none(), "--check takes no arguments\n{USAGE}");
                return Ok(Mode::Check);
            }
            _ => {}
        }
        let mut write = Vec::new();
        let mut tmp = None;
        while let Some(arg) = args.next() {
            let mut value = || {
                args.next()
                    .map(PathBuf::from)
                    .ok_or_else(|| anyhow!("{} needs a directory\n{USAGE}", arg.to_string_lossy()))
            };
            match arg.to_str() {
                Some("--write") => write.push(value()?),
                Some("--tmp") => tmp = Some(value()?),
                Some("--") => {
                    return Ok(Mode::Build {
                        write,
                        tmp,
                        args: args.collect(),
                    });
                }
                _ => bail!("unexpected argument {}\n{USAGE}", arg.to_string_lossy()),
            }
        }
        bail!("missing `--` before the cargo-build-sbf arguments\n{USAGE}")
    }

    /// `dir`, resolved, if it lies beneath `programs` (itself excluded): a wrong argument must not
    /// open the server's home to a build
    fn writable_dir(dir: &Path, programs: &Path) -> anyhow::Result<PathBuf> {
        let resolved = dir
            .canonicalize()
            .with_context(|| format!("cannot resolve {}", dir.display()))?;
        ensure!(
            resolved.starts_with(programs) && resolved != programs,
            "{} is not a directory beneath {}",
            resolved.display(),
            programs.display()
        );
        Ok(resolved)
    }

    /// Restrict this process, and every process it starts, to the paths above and `writable`.
    ///
    /// Reads and writes need ABI 1 (Linux 5.13), and fail here without it. Later ABIs add more
    /// (renames across directories, truncation, device ioctls, TCP), applied where the kernel has
    /// them.
    fn restrict(home: &Path, writable: &[PathBuf]) -> anyhow::Result<()> {
        let abi = ABI::V5;
        let read_only = AccessFs::from_read(abi);
        let read_write = AccessFs::from_all(abi);
        let in_home = |paths: &'static [&'static str]| paths.iter().map(|path| home.join(path));

        let status = Ruleset::default()
            .set_compatibility(CompatLevel::HardRequirement)
            .handle_access(AccessFs::from_all(ABI::V1))?
            .set_compatibility(CompatLevel::BestEffort)
            .handle_access(read_write)?
            // No rule allows any port: a build reaches no TCP address, the metadata server included
            .handle_access(AccessNet::from_all(abi))?
            .create()?
            .add_rules(path_beneath_rules(READ_ONLY, read_only))?
            .add_rules(path_beneath_rules(in_home(HOME_READ_ONLY), read_only))?
            .add_rules(path_beneath_rules(READ_WRITE, read_write))?
            .add_rules(path_beneath_rules(in_home(HOME_READ_WRITE), read_write))?
            .add_rules(path_beneath_rules(writable, read_write))?
            .restrict_self()?;
        ensure!(
            status.ruleset != RulesetStatus::NotEnforced,
            "this kernel does not enforce Landlock ({:?})",
            status.landlock
        );
        Ok(())
    }

    /// Apply the ruleset, then check that the toolchain stays readable and the server's home
    /// does not, though file permissions let the build user list it
    fn check(home: &Path) -> anyhow::Result<()> {
        restrict(home, &[])?;
        fs::read_dir("/usr").context("Landlock hides the system")?;
        fs::read_dir(home.join(".cargo")).context("Landlock hides cargo's home")?;
        match fs::read_dir(home) {
            Err(e) if e.kind() == io::ErrorKind::PermissionDenied => Ok(()),
            Err(e) => bail!("{} failed for another reason: {e}", home.display()),
            Ok(_) => bail!("{} is still readable under Landlock", home.display()),
        }
    }
}
