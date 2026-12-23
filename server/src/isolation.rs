//! What keeps the programs the server builds away from the server: its process and its files.
//!
//! The stable `/build` runs none of the caller's code, but a source can read a file at compile time
//! (`include_bytes!`, `#[path]`, `.incbin`, ...) and carry it back in the binary or the compiler's
//! output. The image runs builds as a user of their own, and file permissions decide what that
//! user reads.

use std::{
    collections::HashMap,
    fs::{self, DirBuilder, Permissions},
    io,
    os::unix::fs::{DirBuilderExt, PermissionsExt},
    path::{Path, PathBuf},
    process,
    sync::{LazyLock, Mutex, MutexGuard, PoisonError},
};

use crate::log::{error, warn};

/// Mark this process as not dumpable, which on Linux closes its `/proc/<pid>` files (`environ`,
/// `mem`, `maps`) to every other process without `CAP_SYS_PTRACE`, its own user's included. Root
/// with that capability can still read them; builds never run as root.
///
/// The server's environment holds `PG_API_KEYS`, and the programs it builds are compiled by
/// processes it starts: a source that read `/proc/1/environ` at compile time would carry the keys
/// in its binary. The flag holds for the server's lifetime: it is reset only by an `exec`, which
/// the server never does, and the processes it starts get their own.
///
/// Other systems have no such file, so it does nothing there.
pub fn hide_from_builds() -> io::Result<()> {
    #[cfg(target_os = "linux")]
    {
        // SAFETY: `PR_SET_DUMPABLE` takes an integer and no pointers
        if unsafe { libc::prctl(libc::PR_SET_DUMPABLE, 0) } != 0 {
            return Err(io::Error::last_os_error());
        }
    }
    Ok(())
}

/// What a build may read in the server's home: the toolchains, and the manifest and lock every
/// build slot starts from. [`close_home`] closes everything else.
const READABLE: &[&str] = &[
    ".cargo",
    ".rustup",
    ".local/share/solana",
    ".cache/solana",
    "programs/Cargo.toml",
    "programs/Cargo.lock",
];

/// The repository's files in the unstable server's image, which hold nothing private. `setup` builds
/// the sandbox images from them at every start, some as another user, so they keep their modes;
/// `templates` is mounted read-only besides.
const UNSTABLE_READABLE: &[&str] = if cfg!(feature = "unstable") {
    &[
        ".dockerignore",
        "Cargo.lock",
        "Cargo.toml",
        "images",
        "packages/plugins",
        "packages/polyfills",
        "packages/webpack.config.js",
        "rust-toolchain.toml",
        "src",
        "templates",
    ]
} else {
    &[]
};

/// Mode of a directory while a build uses it: the build user shares the server's group
const OPEN: u32 = 0o770;

/// Mode of a directory no build uses
const CLOSED: u32 = 0o700;

/// Close everything in the server's `home` outside [`READABLE`] and [`UNSTABLE_READABLE`] to other
/// users, and return what was found there, for the startup check to try as the build user.
///
/// It also closes the directories a build left open when the server stopped in the middle of it. A
/// path the server cannot close is logged, and left for that check to refuse.
pub fn close_home(home: &Path) -> io::Result<Vec<PathBuf>> {
    let readable = || READABLE.iter().chain(UNSTABLE_READABLE).map(Path::new);
    let mut closed = Vec::new();
    let mut dirs = vec![home.to_path_buf()];
    while let Some(dir) = dirs.pop() {
        for entry in fs::read_dir(&dir)? {
            let path = entry?.path();
            let relative = path.strip_prefix(home).expect("is beneath the home");
            if readable().any(|path| path == relative) {
                continue;
            }
            if readable().any(|path| path.starts_with(relative)) {
                dirs.push(path);
                continue;
            }
            if let Err(e) = close(&path) {
                warn!("Failed to close {} to builds: {e}", path.display());
            }
            closed.push(path);
        }
    }
    Ok(closed)
}

/// Remove every permission of other users on `path`. A symlink is left alone: its mode means
/// nothing, and its target may not be the server's.
fn close(path: &Path) -> io::Result<()> {
    let metadata = fs::symlink_metadata(path)?;
    if metadata.is_symlink() {
        return Ok(());
    }
    let mode = metadata.permissions().mode() & 0o700;
    fs::set_permissions(path, Permissions::from_mode(mode))
}

/// Create a directory, and its missing parents, that no build can read until [`OpenDir`] opens it.
/// One that exists keeps its mode.
pub fn create_closed_dir(path: &Path) -> io::Result<()> {
    DirBuilder::new().recursive(true).mode(CLOSED).create(path)
}

/// How many builds use each open directory: requests for one program may build at the same time
static OPEN_DIRS: LazyLock<Mutex<HashMap<PathBuf, usize>>> = LazyLock::new(Default::default);

/// Lock [`OPEN_DIRS`], whose counts stay valid even if a holder panicked.
fn open_dirs() -> MutexGuard<'static, HashMap<PathBuf, usize>> {
    OPEN_DIRS.lock().unwrap_or_else(PoisonError::into_inner)
}

/// A directory the build user may read and write until this is dropped; the last holder's drop
/// closes it, so no build reads it until one opens it again. The server exits if it cannot: every
/// later build could read the directory, and the next start closes it or refuses to serve.
///
/// All builds run as one user: while this is held, another running build can read the directory.
pub struct OpenDir(PathBuf);

impl OpenDir {
    pub fn open(path: &Path) -> io::Result<Self> {
        // Held through the mode change, so another holder's drop cannot close it afterwards
        let mut dirs = open_dirs();
        fs::set_permissions(path, Permissions::from_mode(OPEN))?;
        *dirs.entry(path.to_path_buf()).or_default() += 1;
        Ok(Self(path.to_path_buf()))
    }
}

impl Drop for OpenDir {
    fn drop(&mut self) {
        let mut dirs = open_dirs();
        if let Some(holders) = dirs.get_mut(&self.0) {
            *holders -= 1;
            if *holders > 0 {
                return;
            }
            dirs.remove(&self.0);
        }
        match fs::set_permissions(&self.0, Permissions::from_mode(CLOSED)) {
            Ok(()) => {}
            // Nothing left to read
            Err(e) if e.kind() == io::ErrorKind::NotFound => {}
            Err(e) => {
                error!(
                    "Failed to close {} after its build, so the server exits: {e}",
                    self.0.display()
                );
                process::exit(1);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use uuid::Uuid;

    use super::*;

    fn test_dir() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("solpg-isolation-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn mode(path: &Path) -> u32 {
        fs::symlink_metadata(path).unwrap().permissions().mode() & 0o777
    }

    #[test]
    fn close_home_closes_all_but_the_toolchain_and_the_manifest() {
        let home = test_dir();
        let slot = home.join("programs/0");
        for dir in [
            ".cargo/bin",
            ".local/share/solana",
            ".local/share/other",
            "programs/0",
        ] {
            fs::create_dir_all(home.join(dir)).unwrap();
        }
        // As a build leaves it when the server stops in the middle
        fs::set_permissions(&slot, Permissions::from_mode(OPEN)).unwrap();
        for file in ["programs/Cargo.toml", ".profile", "solpg-server"] {
            fs::write(home.join(file), "").unwrap();
            fs::set_permissions(home.join(file), Permissions::from_mode(0o755)).unwrap();
        }
        let toolchain_mode = mode(&home.join(".cargo"));

        let mut closed = close_home(&home).unwrap();

        closed.sort();
        assert_eq!(
            closed,
            [
                ".local/share/other",
                ".profile",
                "programs/0",
                "solpg-server"
            ]
            .map(|path| home.join(path))
        );
        for path in &closed {
            assert_eq!(mode(path), 0o700, "{}", path.display());
        }
        assert_eq!(mode(&home.join(".cargo")), toolchain_mode);
        assert_eq!(mode(&home.join("programs/Cargo.toml")), 0o755);
        fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn close_home_leaves_the_target_of_a_symlink_alone() {
        let home = test_dir();
        let target = test_dir();
        fs::set_permissions(&target, Permissions::from_mode(0o755)).unwrap();
        std::os::unix::fs::symlink(&target, home.join("link")).unwrap();

        // Still returned, so the startup check follows it
        assert_eq!(close_home(&home).unwrap(), [home.join("link")]);

        assert_eq!(mode(&target), 0o755);
        fs::remove_dir_all(home).unwrap();
        fs::remove_dir_all(target).unwrap();
    }

    #[test]
    fn a_dir_is_open_until_its_last_build_ends() {
        let dir = test_dir().join("program");
        create_closed_dir(&dir).unwrap();
        assert_eq!(mode(&dir), CLOSED);

        let first = OpenDir::open(&dir).unwrap();
        let second = OpenDir::open(&dir).unwrap();
        assert_eq!(mode(&dir), OPEN);
        drop(first);
        assert_eq!(mode(&dir), OPEN);
        drop(second);
        assert_eq!(mode(&dir), CLOSED);

        fs::remove_dir_all(dir.parent().unwrap()).unwrap();
    }

    #[test]
    fn the_server_exits_when_a_dir_cannot_be_closed() {
        const IN_CHILD: &str = "SOLPG_TEST_CLOSE_FAILS";
        if std::env::var_os(IN_CHILD).is_some() {
            // Beneath a file, so the mode change fails for every user, root included
            drop(OpenDir(PathBuf::from("/dev/null/slot")));
            return;
        }

        // The exit would end this test binary, so it happens in another run of it
        let output = process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "isolation::tests::the_server_exits_when_a_dir_cannot_be_closed",
            ])
            .env(IN_CHILD, "1")
            .output()
            .unwrap();

        // A test that returned would be 0, and one that panicked 101
        assert_eq!(output.status.code(), Some(1), "{output:?}");
    }

    #[test]
    fn a_dir_removed_during_its_build_does_not_stop_the_server() {
        let dir = test_dir();
        let open = OpenDir::open(&dir).unwrap();
        fs::remove_dir_all(&dir).unwrap();
        drop(open);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn another_process_of_the_same_user_cannot_read_the_environment() {
        // Root reads it anyway; the flag also stays on for the rest of this test binary
        // SAFETY: `geteuid` takes no arguments and cannot fail
        if unsafe { libc::geteuid() } == 0 {
            eprintln!("skipped: root can read a non-dumpable process's environment");
            return;
        }
        let environ = format!("/proc/{}/environ", std::process::id());
        let can_read = || {
            std::process::Command::new("cat")
                .arg(&environ)
                .output()
                .unwrap()
                .status
                .success()
        };
        assert!(can_read(), "readable before, or the test proves nothing");

        hide_from_builds().unwrap();

        assert!(!can_read(), "{environ} is still readable");
    }
}
