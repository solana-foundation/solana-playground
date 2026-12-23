//! What keeps the programs the server builds away from the server: its process and its files.
//!
//! The stable `/build` runs none of the caller's code, but a source can read a file at compile time
//! (`include_bytes!`, `#[path]`, `.incbin`, ...) and carry it back in the binary or the compiler's
//! output. The image runs the builds of each slot as a user of their own, and file permissions decide
//! what that user reads.

use std::{
    fs::{self, DirBuilder, Permissions},
    io,
    os::unix::fs::{DirBuilderExt, PermissionsExt},
    path::{Path, PathBuf},
};

use crate::log::warn;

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

/// Keep the files this process creates from other users, whatever the code that creates them asks for.
/// The group keeps its access: a build slot's folder hands its group to what is created in it.
///
/// Not in the unstable server, whose sandboxes read files it made as users of their own. The home is
/// open to the build users alone there too.
pub fn close_new_files() {
    if !cfg!(feature = "unstable") {
        // SAFETY: `umask` takes an integer and cannot fail
        unsafe { libc::umask(0o027) };
    }
}

/// What every build may read in the server's home: the toolchains, and the manifest and lock the
/// build slots start from, since cargo looks for a workspace in a slot's parent. [`close_home`]
/// closes everything else but the slots.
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

/// Whether `relative`, a path in the server's home, is a build slot. The image gives each to the group
/// of that slot's user, which holds that user and the server alone.
fn is_slot(relative: &Path) -> bool {
    relative
        .strip_prefix("programs")
        .ok()
        .and_then(Path::to_str)
        .is_some_and(|name| !name.is_empty() && name.bytes().all(|b| b.is_ascii_digit()))
}

/// What the startup check tries as each build user
#[derive(Debug, Default)]
pub struct Home {
    /// Paths no build user may read
    pub closed: Vec<PathBuf>,
    /// The build slots, each of which only its own user may read
    pub slots: Vec<PathBuf>,
}

/// Close everything in the server's `home` outside [`READABLE`], [`UNSTABLE_READABLE`] and the build
/// slots to other users, and return what was found there.
///
/// A path the server cannot close is logged, and left for the startup check to refuse.
pub fn close_home(home: &Path) -> io::Result<Home> {
    let readable = || READABLE.iter().chain(UNSTABLE_READABLE).map(Path::new);
    let mut found = Home::default();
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
            if is_slot(relative) {
                found.slots.push(path);
                continue;
            }
            if let Err(e) = close(&path) {
                warn!("Failed to close {} to builds: {e}", path.display());
            }
            found.closed.push(path);
        }
    }
    Ok(found)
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

/// Create a directory, and its missing parents, that no build can read. One that exists keeps
/// its mode.
pub fn create_closed_dir(path: &Path) -> io::Result<()> {
    DirBuilder::new().recursive(true).mode(0o700).create(path)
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
    fn close_home_closes_all_but_the_toolchain_the_manifest_and_the_slots() {
        let home = test_dir();
        let slot = home.join("programs/0");
        for dir in [
            ".cargo/bin",
            ".local/share/solana",
            ".local/share/other",
            "programs/0",
            "programs/0b9f4d3e-6c1a-4f7e-9a2b-3c4d5e6f7a8b",
        ] {
            fs::create_dir_all(home.join(dir)).unwrap();
        }
        fs::set_permissions(&slot, Permissions::from_mode(0o750)).unwrap();
        for file in ["programs/Cargo.toml", ".profile", "solpg-server"] {
            fs::write(home.join(file), "").unwrap();
            fs::set_permissions(home.join(file), Permissions::from_mode(0o755)).unwrap();
        }
        let toolchain_mode = mode(&home.join(".cargo"));

        let Home { mut closed, slots } = close_home(&home).unwrap();

        closed.sort();
        assert_eq!(
            closed,
            [
                ".local/share/other",
                ".profile",
                "programs/0b9f4d3e-6c1a-4f7e-9a2b-3c4d5e6f7a8b",
                "solpg-server"
            ]
            .map(|path| home.join(path))
        );
        assert_eq!(slots, std::slice::from_ref(&slot));
        assert_eq!(mode(&slot), 0o750);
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
        assert_eq!(close_home(&home).unwrap().closed, [home.join("link")]);

        assert_eq!(mode(&target), 0o755);
        fs::remove_dir_all(home).unwrap();
        fs::remove_dir_all(target).unwrap();
    }

    #[test]
    fn a_closed_dir_is_the_servers_alone() {
        let parent = test_dir();
        let dir = parent.join("program");
        create_closed_dir(&dir).unwrap();
        assert_eq!(mode(&dir), 0o700);
        fs::remove_dir_all(parent).unwrap();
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
