//! What keeps the programs the server builds away from the server process itself.

use std::io;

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

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use std::process::Command;

    use super::*;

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
            Command::new("cat")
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
