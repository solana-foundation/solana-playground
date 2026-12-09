use std::time::{Duration, SystemTime};

use anyhow::{anyhow, Result};
use solpg_server::{
    command::AsyncCommand,
    host_fs::remove_unused_older_than,
    log::{debug, error, info, warn},
    package, program,
    templates::get_all_templates,
    Sandbox,
};
use tokio::{fs, process::Command, task, time::interval};

/// Images directory path
const IMAGES_DIR: &str = "images";

/// How long a kept output no request uses stays on the server, as the stable route's build
/// directories do
const OUTPUT_RETENTION: Duration = Duration::from_secs(24 * 60 * 60);

/// How often unused outputs are looked for
const OUTPUT_SWEEP_INTERVAL: Duration = Duration::from_secs(60 * 60);

/// Setup the server, and return whether Docker enforces a sandbox's storage limit here.
///
/// Must be called inside a Tokio runtime: it starts removing unused outputs in the background.
pub async fn setup() -> Result<bool> {
    info!("Setting up the server");
    check_requirements().await?;
    remove_previous_artifacts().await?;
    build_images().await?;
    let supports_storage_limit = supports_storage_limit().await?;
    start_output_sweep();
    info!("Setup completed");
    Ok(supports_storage_limit)
}

/// Whether Docker accepts `--storage-opt size=`, which needs the `overlay2` driver on `xfs`
/// mounted with `pquota` (see `Sandbox::storage_limit`). Docker Desktop does not.
///
/// The probe creates a container from an image setup has built and removes it, never running it:
/// the size is refused when the container's layer is created.
async fn supports_storage_limit() -> Result<bool> {
    debug!("Checking the storage limit support");
    let output = Command::new("docker")
        .arg("create")
        .arg("--storage-opt")
        .arg("size=1g")
        .arg(Sandbox::get_image_name("bundle"))
        // Never run; an image without a command of its own is refused without one
        .arg("true")
        .output()
        .await?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        info!("Docker refuses a storage limit here: {}", stderr.trim());
        return Ok(false);
    }

    let id = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    let removed = Command::new("docker").arg("rm").arg(&id).output().await?;
    if !removed.status.success() {
        warn!("Failed to remove the probe container {id}");
    }
    Ok(true)
}

/// Remove, every [`OUTPUT_SWEEP_INTERVAL`], the outputs under the program and package output
/// directories that no request has used for longer than [`OUTPUT_RETENTION`].
fn start_output_sweep() {
    tokio::spawn(async {
        let mut ticks = interval(OUTPUT_SWEEP_INTERVAL);
        loop {
            ticks.tick().await;
            let sweep = task::spawn_blocking(|| {
                let now = SystemTime::now();
                remove_unused_older_than(
                    &program::get_out_path(),
                    program::is_out_dir_name,
                    OUTPUT_RETENTION,
                    now,
                );
                remove_unused_older_than(
                    &package::get_out_path(),
                    package::is_out_dir_name,
                    OUTPUT_RETENTION,
                    now,
                );
            });
            if let Err(e) = sweep.await {
                error!("Failed to remove unused outputs: {e}");
            }
        }
    });
}

/// Check server requirements.
async fn check_requirements() -> Result<()> {
    info!("Checking requirements");

    debug!("Checking Rootless Docker");
    let is_rootless = Command::new("docker")
        .arg("info")
        .arg("--format")
        .arg("{{json .SecurityOptions}}")
        .output_stdout()
        .await?
        .contains("rootless");
    if !is_rootless {
        warn!("Rootless Docker is not enabled but recommended");
    }

    Ok(())
}

/// Remove all artifacts leftover from previous runs.
async fn remove_previous_artifacts() -> Result<()> {
    info!("Removing previous artifacts");

    debug!("Removing program artifacts");
    let out_path = program::get_out_path();
    let exists = fs::try_exists(&out_path).await?;
    if exists {
        fs::remove_dir_all(out_path)
            .await
            .map_err(|e| anyhow!("Failed to remove program out directory: {e}"))?;
    }

    debug!("Removing package artifacts");
    let out_path = package::get_out_path();
    let exists = fs::try_exists(&out_path).await?;
    if exists {
        fs::remove_dir_all(out_path)
            .await
            .map_err(|e| anyhow!("Failed to remove package out directory: {e}"))?;
    }

    debug!("Removing sandbox artifacts");
    Sandbox::cleanup().await?;

    Ok(())
}

/// Build Docker images.
async fn build_images() -> Result<()> {
    info!("Building images");
    let images = {
        let mut dir = fs::read_dir(IMAGES_DIR).await?;
        let mut images = vec![];
        while let Some(entry) = dir.next_entry().await? {
            let path = entry.path();
            let name = entry
                .file_name()
                .to_str()
                .ok_or_else(|| anyhow!("Invalid file name: {path:?}"))
                .map(|name| name.trim_start_matches("Dockerfile.").to_owned())?;
            match name.as_str() {
                "program" => {
                    for template in get_all_templates() {
                        let name = format!("{name}-{}", template.name());
                        let args = template.image_build_args();
                        images.push((name, path.clone(), args));
                    }
                }
                _ => images.push((name, path, vec![])),
            }
        }
        images
    };

    for (name, path, args) in images {
        let name = Sandbox::get_image_name(&name);
        let mut cmd = Command::new("docker");
        cmd.arg("build")
            .arg("--file")
            .arg(path)
            .arg("--tag")
            .arg(&name);
        for arg in args {
            cmd.arg("--build-arg").arg(arg);
        }

        // Inherited output, so a refused build shows Docker's message, such as a missing checksum pin
        info!("Building image: {name}");
        let status = cmd.arg(".").status().await?;
        if !status.success() {
            return Err(anyhow!("Failed to build image {name}: {status}"));
        }
    }

    Ok(())
}
