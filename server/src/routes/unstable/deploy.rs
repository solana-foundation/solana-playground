use anyhow::anyhow;
use axum::{extract::Path, response::IntoResponse};
use solpg_server::{
    host_fs::read_regular,
    program::{check_uuid, get_program_out_path, BINARY_FILE, MAX_BINARY_LEN},
    Result,
};
use tokio::io;

/// Get the program binary.
///
/// Program deployments are not done in the server, the server is only responsible for sending the
/// program binary to the client.
pub async fn deploy(Path(uuid): Path<String>) -> Result<impl IntoResponse> {
    // The UUID names the program's folder
    check_uuid(&uuid)?;
    let binary_path = get_program_out_path(&uuid).join(BINARY_FILE);
    read_regular(&binary_path, MAX_BINARY_LEN)
        .await
        .map_err(|e| match e.kind() {
            io::ErrorKind::NotFound => anyhow!("Program is not built"),
            _ => e.into(),
        })
        .map_err(Into::into)
}
