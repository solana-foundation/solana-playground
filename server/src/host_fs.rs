//! The only way the routes touch files they keep on the server between requests.
//!
//! Nothing a sandbox container writes reaches the server's filesystem as a file or a folder: the
//! routes fetch output bytes by name (`Sandbox::fetch`) and store them through these functions.
//! Each function holds on its own, so a link left by an older server version, or by any other
//! writer, is never followed:
//!
//! - [`ScratchDir`] is a fresh, randomly named folder per request, removed on every exit path.
//! - [`write_new`] creates a file and fails if anything, a link included, already has its name.
//! - [`replace`] writes a new file beside the old one and renames it over the old name.
//! - [`read_regular`] refuses a link, refuses anything but a regular file, and caps the bytes.

use std::{
    io,
    path::{Path, PathBuf},
};

use tokio::{
    fs::{self, OpenOptions},
    io::{AsyncReadExt, AsyncWriteExt},
};
use uuid::Uuid;

use crate::log::warn;

/// A fresh folder for one request, removed when dropped unless [`ScratchDir::persist`] moved it.
///
/// Inside a Tokio runtime the removal runs on the blocking pool, as `tokio::fs` work does, so the
/// async worker that drops the folder does not wait for it. A removal still queued when the runtime
/// shuts down is dropped; start-up clears the folders that hold scratch folders.
#[derive(Debug)]
pub struct ScratchDir {
    /// `None` once persisted
    path: Option<PathBuf>,
}

impl ScratchDir {
    /// Create `parent/tmp-<random uuid>`, creating `parent` first if it is missing.
    ///
    /// Fails if the folder already exists rather than reusing it.
    pub async fn new(parent: &Path) -> io::Result<ScratchDir> {
        fs::create_dir_all(parent).await?;
        let path = parent.join(format!("tmp-{}", Uuid::new_v4()));
        fs::create_dir(&path).await?;
        Ok(ScratchDir { path: Some(path) })
    }

    /// The folder's path.
    pub fn path(&self) -> &Path {
        self.path
            .as_deref()
            .expect("A scratch dir has a path until it is persisted")
    }

    /// Move the folder to `dest` and keep it.
    ///
    /// Fails if `dest` is a folder that holds anything, or is not a folder; the scratch folder is
    /// then removed.
    pub async fn persist(mut self, dest: &Path) -> io::Result<()> {
        fs::rename(self.path(), dest).await?;
        self.path = None;
        Ok(())
    }
}

impl Drop for ScratchDir {
    fn drop(&mut self) {
        if let Some(path) = self.path.take() {
            match tokio::runtime::Handle::try_current() {
                Ok(runtime) => {
                    runtime.spawn_blocking(move || remove_scratch(&path));
                }
                Err(_) => remove_scratch(&path),
            }
        }
    }
}

/// Remove a scratch folder, logging any failure but a missing folder.
fn remove_scratch(path: &Path) {
    match std::fs::remove_dir_all(path) {
        Ok(()) => {}
        Err(e) if e.kind() == io::ErrorKind::NotFound => {}
        Err(e) => warn!("Failed to remove scratch dir {path:?}: {e}"),
    }
}

/// Create the file at `path` with `bytes`.
///
/// Fails with [`io::ErrorKind::AlreadyExists`] if anything already has the name, a link included,
/// so a link is never written through.
pub async fn write_new(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
        .await?;
    file.write_all(bytes).await?;
    file.flush().await
}

/// Put a regular file with `bytes` at `path`, replacing whatever has the name.
///
/// The bytes go to a new file beside `path`, which is then renamed over it, so a link at `path`
/// is replaced, never written through.
pub async fn replace(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let name = path
        .file_name()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "Path has no file name"))?;
    let temp = path.with_file_name(format!(
        ".{}.tmp-{}",
        name.to_string_lossy(),
        Uuid::new_v4()
    ));
    let result = async {
        write_new(&temp, bytes).await?;
        fs::rename(&temp, path).await
    }
    .await;
    if result.is_err() {
        let _ = fs::remove_file(&temp).await;
    }
    result
}

/// Read the regular file at `path`, at most `limit` bytes.
///
/// Fails if `path` is a link (`O_NOFOLLOW`), is not a regular file, such as a FIFO or a device
/// (`O_NONBLOCK` keeps opening a FIFO from waiting for a writer), or holds more than `limit` bytes.
pub async fn read_regular(path: &Path, limit: usize) -> io::Result<Vec<u8>> {
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
        .await?;
    if !file.metadata().await?.is_file() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("Not a regular file: {path:?}"),
        ));
    }

    let mut bytes = Vec::new();
    file.take(limit as u64 + 1).read_to_end(&mut bytes).await?;
    if bytes.len() > limit {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("File is larger than {limit} bytes: {path:?}"),
        ));
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use std::{ffi::CString, os::unix::ffi::OsStrExt};

    use tokio::time::{timeout, Duration};

    use super::*;

    /// A fresh directory for one test, under the system temp folder, removed when dropped.
    struct TestDir(PathBuf);

    impl std::ops::Deref for TestDir {
        type Target = Path;

        fn deref(&self) -> &Path {
            &self.0
        }
    }

    impl AsRef<Path> for TestDir {
        fn as_ref(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TestDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn test_dir() -> TestDir {
        let dir = std::env::temp_dir().join(format!("solpg-host-fs-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        TestDir(dir)
    }

    /// Wait until `path` is gone, failing the test after two seconds.
    async fn wait_until_gone(path: &Path) {
        timeout(Duration::from_secs(2), async {
            while path.exists() {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap_or_else(|_| panic!("{path:?} is still there"));
    }

    #[test]
    fn test_dir_is_removed_when_dropped() {
        let dir = test_dir();
        let path = dir.to_path_buf();
        std::fs::write(path.join("file"), b"x").unwrap();
        drop(dir);
        assert!(!path.exists());
    }

    #[test]
    fn scratch_dir_dropped_in_a_runtime_is_removed_off_the_async_worker() {
        let dir = test_dir();
        let runtime = tokio::runtime::Builder::new_current_thread()
            .max_blocking_threads(1)
            .enable_all()
            .build()
            .unwrap();
        runtime.block_on(async {
            let scratch = ScratchDir::new(&dir).await.unwrap();
            let path = scratch.path().to_owned();
            // Hold the only blocking thread, so a removal handed to the blocking pool waits
            let (release, held) = std::sync::mpsc::channel::<()>();
            let busy = tokio::task::spawn_blocking(move || held.recv().unwrap());
            drop(scratch);
            assert!(
                path.exists(),
                "the async worker removed the scratch dir itself"
            );
            release.send(()).unwrap();
            busy.await.unwrap();
            wait_until_gone(&path).await;
        });
    }

    #[test]
    fn scratch_dir_dropped_outside_a_runtime_is_removed_at_once() {
        let dir = test_dir();
        let scratch = tokio::runtime::Runtime::new()
            .unwrap()
            .block_on(ScratchDir::new(&dir))
            .unwrap();
        let path = scratch.path().to_owned();
        drop(scratch);
        assert!(!path.exists());
    }

    /// A file outside the folder the server writes, standing for a secret a planted link
    /// points at.
    fn canary(dir: &Path) -> PathBuf {
        let canary = dir.join("canary");
        std::fs::write(&canary, b"secret").unwrap();
        canary
    }

    #[tokio::test]
    async fn read_regular_returns_a_regular_file() {
        let dir = test_dir();
        let path = dir.join("file");
        std::fs::write(&path, b"abc").unwrap();
        assert_eq!(read_regular(&path, 3).await.unwrap(), b"abc");
    }

    #[tokio::test]
    async fn read_regular_refuses_a_symlink_and_leaves_its_target_unread() {
        let dir = test_dir();
        let link = dir.join("link");
        std::os::unix::fs::symlink(canary(&dir), &link).unwrap();
        assert!(read_regular(&link, 1024).await.is_err());
    }

    #[tokio::test]
    async fn read_regular_refuses_a_fifo_without_blocking() {
        let dir = test_dir();
        let fifo = dir.join("fifo");
        let c_path = CString::new(fifo.as_os_str().as_bytes()).unwrap();
        // SAFETY: `c_path` is a valid NUL-terminated path
        assert_eq!(unsafe { libc::mkfifo(c_path.as_ptr(), 0o600) }, 0);
        let result = timeout(Duration::from_secs(2), read_regular(&fifo, 1024))
            .await
            .expect("read_regular blocked on a FIFO");
        assert!(result.is_err());
    }

    #[tokio::test]
    async fn read_regular_refuses_a_file_over_the_limit() {
        let dir = test_dir();
        let path = dir.join("file");
        std::fs::write(&path, b"abcd").unwrap();
        assert!(read_regular(&path, 3).await.is_err());
    }

    #[tokio::test]
    async fn write_new_refuses_an_existing_symlink_and_leaves_its_target_unchanged() {
        let dir = test_dir();
        let canary = canary(&dir);
        let link = dir.join("link");
        std::os::unix::fs::symlink(&canary, &link).unwrap();
        assert!(write_new(&link, b"overwritten").await.is_err());
        assert_eq!(std::fs::read(&canary).unwrap(), b"secret");
    }

    #[tokio::test]
    async fn replace_swaps_a_symlink_for_a_regular_file_and_leaves_its_target_unchanged() {
        let dir = test_dir();
        let canary = canary(&dir);
        let path = dir.join("binary.so");
        std::os::unix::fs::symlink(&canary, &path).unwrap();
        replace(&path, b"new").await.unwrap();
        assert!(std::fs::symlink_metadata(&path).unwrap().is_file());
        assert_eq!(std::fs::read(&path).unwrap(), b"new");
        assert_eq!(std::fs::read(&canary).unwrap(), b"secret");
        // No temp file is left beside it
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 2);
    }

    #[tokio::test]
    async fn scratch_dir_is_fresh_and_removed_on_drop() {
        let dir = test_dir();
        let parent = dir.join("out");
        let first = ScratchDir::new(&parent).await.unwrap();
        let second = ScratchDir::new(&parent).await.unwrap();
        let (first_path, second_path) = (first.path().to_owned(), second.path().to_owned());
        assert_ne!(first_path, second_path);
        assert_eq!(first_path.parent(), Some(parent.as_path()));
        assert!(first_path.is_dir() && second_path.is_dir());
        std::fs::write(first_path.join("file"), b"x").unwrap();
        drop(first);
        drop(second);
        wait_until_gone(&first_path).await;
        wait_until_gone(&second_path).await;
    }

    #[tokio::test]
    async fn persist_moves_the_scratch_and_keeps_it() {
        let parent = test_dir();
        let scratch = ScratchDir::new(&parent).await.unwrap();
        let scratch_path = scratch.path().to_owned();
        std::fs::write(scratch_path.join("file"), b"kept").unwrap();
        let dest = parent.join("dest");
        scratch.persist(&dest).await.unwrap();
        assert_eq!(std::fs::read(dest.join("file")).unwrap(), b"kept");
        assert!(!scratch_path.exists());
    }

    #[tokio::test]
    async fn persist_onto_an_existing_directory_fails_and_removes_the_scratch() {
        let parent = test_dir();
        let dest = parent.join("dest");
        std::fs::create_dir(&dest).unwrap();
        std::fs::write(dest.join("file"), b"existing").unwrap();
        let scratch = ScratchDir::new(&parent).await.unwrap();
        let scratch_path = scratch.path().to_owned();
        std::fs::write(scratch_path.join("file"), b"new").unwrap();
        assert!(scratch.persist(&dest).await.is_err());
        wait_until_gone(&scratch_path).await;
        assert_eq!(std::fs::read(dest.join("file")).unwrap(), b"existing");
    }
}
