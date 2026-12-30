use http::StatusCode;
use std::fmt;

#[derive(Debug, Serialize, Deserialize)]
struct Error {
    /// An HTTP status, or the code of an RPC error, which can be negative
    code: i64,
    message: String,
}

impl Default for Error {
    fn default() -> Self {
        Self {
            code: StatusCode::INTERNAL_SERVER_ERROR.as_u16().into(),
            message: StatusCode::INTERNAL_SERVER_ERROR.as_str().to_owned(),
        }
    }
}

#[derive(Debug, Serialize, Deserialize)]
pub struct ClientError {
    /// `None` when the RPC answers with a `null` id or leaves it out
    id: Option<u16>,
    /// Empty when a gateway answers with an error of its own that leaves it out
    #[serde(default)]
    jsonrpc: String,
    error: Error,
}

impl std::error::Error for ClientError {}

impl Default for ClientError {
    fn default() -> Self {
        Self {
            id: Some(0),
            jsonrpc: String::from("2.0"),
            error: Error::default(),
        }
    }
}

impl From<gloo_net::Error> for ClientError {
    fn from(error: gloo_net::Error) -> Self {
        ClientError {
            error: Error {
                code: StatusCode::INTERNAL_SERVER_ERROR.as_u16().into(),
                message: error.to_string(),
            },
            ..Default::default()
        }
    }
}

/// JSON-RPC "Method not found": the RPC does not serve the method
const METHOD_NOT_FOUND: i64 = -32601;

impl ClientError {
    /// Say which `method` the RPC does not serve, when that is what it answered
    pub(crate) fn naming_unserved(mut self, method: &str) -> Self {
        if self.error.code == METHOD_NOT_FOUND {
            self.error.message = format!(
                "This RPC does not support `{method}`. Choose another endpoint in Settings."
            );
        }
        self
    }

    pub fn new(error_msg: impl ToString) -> Self {
        ClientError {
            error: Error {
                code: StatusCode::SEE_OTHER.as_u16().into(),
                message: error_msg.to_string(),
            },
            ..Default::default()
        }
    }

    pub fn new_with_status(code: u16, error_msg: impl ToString) -> Self {
        ClientError {
            error: Error {
                code: code.into(),
                message: error_msg.to_string(),
            },
            ..Default::default()
        }
    }
}

impl fmt::Display for ClientError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(format!("Client error: {}", self.error.message).as_str())
    }
}
