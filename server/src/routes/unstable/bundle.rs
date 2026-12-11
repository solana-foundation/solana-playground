use std::{collections::HashMap, sync::Arc};

use anyhow::anyhow;
use axum::{extract::State, response::IntoResponse, Json};
use blake3::{Hash, Hasher};
use serde::{Deserialize, Serialize};
use solpg_server::{
    host_fs::{read_regular, write_new, InUse, ScratchDir},
    package::{
        check_bundle_request, get_out_path, BUNDLE_FILE, LOCK_FILE, MANIFEST_FILE, PACKAGES_DIR,
        REGISTRY_DOMAINS, TYPES_FILE,
    },
    utils::Files,
    Result, Sandbox,
};
use tokio::{
    fs,
    process::Command,
    sync::{Mutex, OwnedSemaphorePermit, Semaphore},
};

use crate::config::BundleConfig;

#[derive(Deserialize)]
pub struct BundleRequest {
    /// Package manifest (`package.json`)
    manifest: String,
    /// Lock file
    lock: Option<String>,
    /// Package manager command to execute.
    ///
    /// The first item is assumed to be the package manager name.
    ///
    /// If `None`, defaults to installation-only.
    command: Option<Vec<String>>,
}

#[derive(Serialize)]
struct BundleResponse {
    /// Package manifest (`package.json`)
    manifest: String,
    /// Lock file
    lock: String,
    /// Bundle files
    bundle: Files,
    /// Type declaration files
    types: Files,
}

/// Bundle state
#[derive(Clone)]
pub struct BundleState {
    /// Bundle configuration
    config: Arc<BundleConfig>,
    /// Permits for sequential processing based on hash
    permits: Arc<Mutex<HashMap<Hash, Arc<Semaphore>>>>,
}

impl BundleState {
    /// Create bundle state.
    pub fn new(config: BundleConfig) -> Self {
        Self {
            config: Arc::new(config),
            permits: Default::default(),
        }
    }

    /// Acquire a sequential processing permit for the given hash.
    async fn acquire_sequential(&self, hash: Hash) -> Result<OwnedSemaphorePermit> {
        let mut permits = self.permits.lock().await;
        let semaphore = permits
            .entry(hash)
            .or_insert_with(|| Arc::new(Semaphore::new(1)))
            .clone();

        // Requests are capped by route's concurrency limit by definition. Clear the permits if
        // above so that the map doesn't allocate indefinitely.
        if permits.len() >= self.config.limits.route.concurrency {
            permits.clear();
        }

        // Release the lock by dropping the guard
        drop(permits);

        let permit = semaphore
            .acquire_owned()
            .await
            .map_err(|e| anyhow!("Semaphore is closed: {e}"))?;
        Ok(permit)
    }
}

/// Files a bundle keeps in its cache entry and returns
const OUTPUT_FILES: [&str; 4] = [BUNDLE_FILE, TYPES_FILE, MANIFEST_FILE, LOCK_FILE];

/// Bundle ESM packages.
pub async fn bundle(
    State(state): State<BundleState>,
    Json(payload): Json<BundleRequest>,
) -> Result<impl IntoResponse> {
    let command = payload.command.unwrap_or_default();

    // Before anything starts: only registry packages, so no install runs a package's own scripts
    check_bundle_request(&payload.manifest, payload.lock.as_deref(), &command)?;

    let hash = {
        let mut hasher = Hasher::new();
        hasher.update(payload.manifest.as_bytes());
        if let Some(lock) = &payload.lock {
            hasher.update(lock.as_bytes());
        }
        for token in &command {
            hasher.update(token.as_bytes());
        }
        hasher.finalize()
    };

    // No concurrent builds for the same hash to avoid potential conflicts
    let _permit = state.acquire_sequential(hash).await?;

    let out_path = get_out_path();
    let host_path = out_path.join(hash.to_string());
    // Until the response is read: a cache hit is a use, and the sweep cannot remove the entry
    let _in_use = InUse::hold(&host_path);
    let response_size = state.config.limits.route.response_size;
    let is_cached = fs::try_exists(&host_path)
        .await
        .map_err(|e| anyhow!("Failed to read host dir: {host_path:?}: {e}"))?;
    if !is_cached {
        // Inputs go to a folder of this request alone, removed on every exit path
        let input = ScratchDir::new(&out_path)
            .await
            .map_err(|e| anyhow!("Failed to create input dir: {e}"))?;
        write_new(
            &input.path().join(MANIFEST_FILE),
            payload.manifest.as_bytes(),
        )
        .await
        .map_err(|e| anyhow!("Failed to write manifest file: {e}"))?;
        if let Some(lock) = &payload.lock {
            write_new(&input.path().join(LOCK_FILE), lock.as_bytes())
                .await
                .map_err(|e| anyhow!("Failed to write lock file: {e}"))?;
        }

        let mut install = Command::new("bundle");
        install.arg("install").args(&command);
        let mut build = Command::new("bundle");
        build.arg("build");
        let mut sandbox = Sandbox::new()
            .image(Sandbox::get_image_name("bundle"))
            .user("solpg")
            .limits(state.config.limits.sandbox)
            .proxy(REGISTRY_DOMAINS)
            .copy_in(input.path(), PACKAGES_DIR)
            .command(&install)
            .disable_proxy()
            .command(&build);
        // Read by name inside the container, so a link there resolves there
        for name in OUTPUT_FILES {
            sandbox = sandbox.fetch(out_path.join(name), response_size);
        }
        let output = sandbox.run().await?;
        drop(input);

        if !output.status.success() {
            Err(anyhow!(
                "Failed to generate bundle: {}\n{}",
                str::from_utf8(&output.stdout)
                    .map_err(|e| anyhow!("Invalid bundle stdout: {e}"))?,
                str::from_utf8(&output.stderr)
                    .map_err(|e| anyhow!("Invalid bundle stderr: {e}"))?
            ))?;
        }

        // Stage the cache entry in a fresh folder and move it into place whole
        let staged = ScratchDir::new(&out_path)
            .await
            .map_err(|e| anyhow!("Failed to create cache dir: {e}"))?;
        for name in OUTPUT_FILES {
            let bytes = output
                .files
                .get(&out_path.join(name))
                .ok_or_else(|| anyhow!("The bundle did not produce {name}"))?;
            write_new(&staged.path().join(name), bytes)
                .await
                .map_err(|e| anyhow!("Failed to write {name}: {e}"))?;
        }
        if let Err(e) = staged.persist(&host_path).await {
            // Another request cached the same hash first: serve its entry
            let exists = fs::try_exists(&host_path).await.unwrap_or(false);
            if !exists {
                Err(anyhow!("Failed to save the bundle: {e}"))?;
            }
        }
    }

    let read = async |name: &str| {
        read_regular(&host_path.join(name), response_size)
            .await
            .map_err(|e| anyhow!("Could not get {name}: {e}"))
    };

    let bundle = serde_json::from_slice::<Files>(&read(BUNDLE_FILE).await?)
        .map_err(|e| anyhow!("Unexpected files for bundle: {e}"))?;
    let types = serde_json::from_slice::<Files>(&read(TYPES_FILE).await?)
        .map_err(|e| anyhow!("Unexpected files for types: {e}"))?;
    let manifest = String::from_utf8(read(MANIFEST_FILE).await?)
        .map_err(|e| anyhow!("Invalid manifest: {e}"))?;
    let lock =
        String::from_utf8(read(LOCK_FILE).await?).map_err(|e| anyhow!("Invalid lock file: {e}"))?;

    Ok(Json(BundleResponse {
        bundle,
        types,
        manifest,
        lock,
    }))
}
