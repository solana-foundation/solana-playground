use std::{
    path::Path,
    sync::{Arc, LazyLock},
};

use anyhow::anyhow;
use axum::{
    extract::{Json, State},
    response::IntoResponse,
};
use regex::Regex;
use serde::{Deserialize, Serialize};
use solpg_server::{
    host_fs::{replace, write_new, InUse, ScratchDir},
    program::{
        check_uuid, get_out_path, get_program_out_path, BINARY_FILE, MAX_BINARY_LEN,
        MAX_FILE_AMOUNT, MAX_PATH_LEN,
    },
    templates::get_all_templates,
    utils::Files,
    Result, Sandbox,
};
use tokio::{fs, process::Command};
use uuid::Uuid;

use crate::config::BuildConfig;

/// Input directory name
const INPUT_DIR: &str = "in";

/// Output directory name
const OUTPUT_DIR: &str = "out";

/// Build files name
const FILES_FILE: &str = "files.json";

/// IDL file name
const IDL_FILE: &str = "idl.json";

/// Maximum program build output length, for `stdout` and for `stderr` each
const MAX_STDOUT_LEN: usize = 1024 * 1024; // 1 MiB

/// Maximum IDL length the build reads back from the sandbox
const MAX_IDL_LEN: usize = 1024 * 1024; // 1 MiB

/// The largest response the route can give, the default of its response limit: JSON escapes a
/// control byte, such as the escape that starts each colour code of the compiler's output, as the
/// six bytes `\u001b`, so `stdout`, `stderr` and the IDL may each grow sixfold; 1 KiB covers the
/// field names and the UUID. A smaller limit answers a build with long coloured output `500`.
pub const MAX_RESPONSE_LEN: usize = 6 * (2 * MAX_STDOUT_LEN + MAX_IDL_LEN) + 1024;

/// Build request
#[derive(Deserialize)]
pub struct BuildRequest {
    /// Program files to build
    files: Files,
    /// UUID of the program.
    ///
    /// In the first ever request from a client, this will not exist and [`BuildResponse`] will
    /// return a `uuid`. Client is responsible for saving the `uuid` and using it with every
    /// subseqent requests in order to save resources and be able to get the program binary.
    uuid: Option<String>,
    /// Arguments to pass to the build command
    args: Option<Vec<String>>,
}

/// Build response
#[derive(Serialize)]
struct BuildResponse {
    /// Whether the build was successful
    success: bool,
    /// Build output to `stdout` regardless of the compilation status
    stdout: String,
    /// Build output to `stderr` regardless of the compilation status (main output)
    stderr: String,
    /// UUID of the program, `None` if the [`BuildRequest`] includes `uuid`
    uuid: Option<String>,
    /// IDL of the program
    idl: Option<serde_json::Value>,
}

/// Build state
#[derive(Clone)]
pub struct BuildState {
    /// Build configuration
    config: Arc<BuildConfig>,
}

impl BuildState {
    /// Create build state.
    pub fn new(config: BuildConfig) -> Self {
        Self {
            config: Arc::new(config),
        }
    }
}

/// Build the program.
pub async fn build(
    State(state): State<BuildState>,
    Json(payload): Json<BuildRequest>,
) -> Result<impl IntoResponse> {
    let (uuid, respond_with_uuid) = match payload.uuid {
        Some(uuid) => {
            check_uuid(&uuid)?;
            (uuid, false)
        }
        None => (Uuid::new_v4().to_string(), true),
    };

    // Check file count
    let files = payload.files;
    if files.len() > MAX_FILE_AMOUNT {
        Err(anyhow!(
            "Exceeded maximum file amount: {} > {MAX_FILE_AMOUNT}",
            files.len()
        ))?;
    }

    // Check file paths.
    //
    // `/` prefix is no longer necessary and solely exists for backwards-compatibility
    static SRC_REGEX: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^/?src/[\w/-]+\.rs$").unwrap());
    static CARGO_REGEX: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^Cargo\.toml$").unwrap());
    static IDLS_REGEX: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^idls/\w+\.json$").unwrap());
    for (path, _) in &files {
        let is_valid = path.len() <= MAX_PATH_LEN
            && !path.contains("..")
            && !path.contains("//")
            && (SRC_REGEX.is_match(path)
                || CARGO_REGEX.is_match(path)
                || IDLS_REGEX.is_match(path));
        if !is_valid {
            Err(anyhow!("Invalid path: {path}"))?;
        }
    }

    // Normalize paths (`/` prefix) and split `cargo` files
    let (cargo_files, files) = files
        .into_iter()
        .map(|(path, content)| {
            let path = path
                .strip_prefix('/')
                .map(ToOwned::to_owned)
                .unwrap_or(path);
            (path, content)
        })
        .partition::<Files, _>(|(path, _)| CARGO_REGEX.is_match(path));

    // Write the files as a file so that the container can read it, in a folder of this request
    // alone, never in the program's output folder, which the request's UUID names
    let input = ScratchDir::new(&get_out_path())
        .await
        .map_err(|e| anyhow!("Failed to create input dir: {e}"))?;
    write_new(
        &input.path().join(FILES_FILE),
        serde_json::to_string(&files)
            .map_err(|e| anyhow!("Invalid build files: {e}"))?
            .as_bytes(),
    )
    .await
    .map_err(|e| anyhow!("Failed to write build files: {e}"))?;

    // Get which templete to use from the `cargo` files
    let template_name = match cargo_files.len() {
        1 => 'outer: {
            let manifest = cargo_files
                .first()
                .map(|(_, content)| content)
                .expect("The first element must exist");
            for template in get_all_templates() {
                if template.matches(manifest)? {
                    break 'outer template;
                }
            }

            Err(anyhow!("Failed to find a build template"))?
        }
        0 => Default::default(),
        _ => return Err(anyhow!("Too many `cargo` files: {}", cargo_files.len()))?,
    }
    .name();
    let image = Sandbox::get_image_name(format!("program-{template_name}"));

    // Container paths
    let input_path = Path::new(INPUT_DIR);
    let output_path = Path::new(OUTPUT_DIR);
    let input_files_path = input_path.join(FILES_FILE);
    let output_binary_path = output_path.join(BINARY_FILE);
    let output_idl_path = output_path.join(IDL_FILE);

    // Sandboxed build
    let output = Sandbox::new()
        .image(image)
        .user("solpg")
        // Solana doesn't ship linux/arm64 which makes templates that need the Solana installation
        // fail during initial build (e.g. on Apple Silicon). This is inconsequential for prod.
        .platform("linux/amd64")
        .limits(state.config.limits.sandbox)
        .output_limit(MAX_STDOUT_LEN)
        .copy_in(input.path(), input_path)
        .command(
            Command::new("build-program")
                .arg(template_name)
                .arg(input_files_path)
                .arg(&output_binary_path)
                .arg(&output_idl_path)
                .args(payload.args.unwrap_or_default()),
        )
        // Read by name inside the container, so a link there resolves there; a missing file,
        // such as the binary of a failed compilation, is left out
        .fetch(&output_binary_path, MAX_BINARY_LEN)
        .fetch(&output_idl_path, MAX_IDL_LEN)
        .run()
        .await?;
    drop(input);

    // Check unexpected build process errors (not regular compilation errors)
    let success = output.status.success();
    if !success {
        Err(anyhow!(
            "Failed to build: {}",
            str::from_utf8(&output.stderr).map_err(|e| anyhow!("Invalid build output: {e}"))?
        ))?;
    }

    let stdout = String::from_utf8(output.stdout)
        .map_err(|e| anyhow!("Failed to convert stdout output to UTF-8: {e}"))?;
    let stderr = String::from_utf8(output.stderr)
        .map_err(|e| anyhow!("Failed to convert stderr output to UTF-8: {e}"))?;

    // Keep the binary for the deploy route, in place of what an earlier build kept
    if let Some(binary) = output.files.get(&output_binary_path) {
        let host_path = get_program_out_path(&uuid);
        let _in_use = InUse::hold(&host_path);
        fs::create_dir_all(&host_path)
            .await
            .map_err(|e| anyhow!("Failed to create host dir: {host_path:?}: {e}"))?;
        replace(&host_path.join(BINARY_FILE), binary)
            .await
            .map_err(|e| anyhow!("Failed to save the program binary: {e}"))?;
    }

    // Only the IDL of this build: none if it made none
    let idl = match output.files.get(&output_idl_path) {
        Some(b) => serde_json::from_slice(b).map_err(|e| anyhow!("Invalid IDL: {e}"))?,
        None => None,
    };

    Ok(Json(BuildResponse {
        success,
        stdout,
        stderr,
        uuid: respond_with_uuid.then_some(uuid),
        idl,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_longest_coloured_output_fits_the_default_response_limit() {
        // Every byte the escape that starts a colour code, which JSON writes as `\u001b`
        let output = "\x1b".repeat(MAX_STDOUT_LEN);
        let idl = serde_json::Value::String("\x1b".repeat(MAX_IDL_LEN));
        let response = BuildResponse {
            success: true,
            stdout: output.clone(),
            stderr: output,
            uuid: Some(Uuid::new_v4().to_string()),
            idl: Some(idl),
        };
        let len = serde_json::to_vec(&response).unwrap().len();
        assert!(len <= MAX_RESPONSE_LEN, "{len} > {MAX_RESPONSE_LEN}");
    }
}
