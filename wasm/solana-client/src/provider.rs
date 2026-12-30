use std::pin::pin;

use futures::future::{select, Either};
use gloo_net::http::{Method as HttpMethod, RequestBuilder};
use gloo_timers::future::TimeoutFuture;
use http::StatusCode;
use serde::de::DeserializeOwned;
use web_sys::{wasm_bindgen::UnwrapThrowExt, AbortController};

use crate::{methods::Method, ClientError, ClientRequest, ClientResponse, ClientResult};

#[derive(Clone)]
pub struct HttpProvider {
    url: String,
    timeout: u32,
}

impl HttpProvider {
    pub fn new(url: impl ToString) -> Self {
        Self {
            url: url.to_string(),
            timeout: 60000,
        }
    }

    pub fn new_with_timeout(url: impl ToString, timeout: u32) -> Self {
        Self {
            url: url.to_string(),
            timeout,
        }
    }
}

impl HttpProvider {
    pub async fn send<T: Method, R: DeserializeOwned>(
        &self,
        request: &T,
    ) -> ClientResult<ClientResponse<R>> {
        let client_request = ClientRequest::new(T::NAME).id(0).params(request);

        let ctrl = AbortController::new().unwrap_throw();
        let timeout_fut = TimeoutFuture::new(self.timeout);
        let req_fut = RequestBuilder::new(&self.url)
            .method(HttpMethod::POST)
            .abort_signal(Some(&ctrl.signal()))
            .json(&client_request)?
            .send();

        let fut = match select(timeout_fut, pin!(req_fut)).await {
            Either::Left((_, fut)) => {
                ctrl.abort();
                fut.await
            }
            Either::Right((val, fut)) => {
                drop(fut);
                val
            }
        };

        let response = fut?;
        let status =
            StatusCode::from_u16(response.status()).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);

        // Read once: the browser lets a body be read a single time
        let body = response.text().await?;
        parse_response(T::NAME, status, &body)
    }
}

/// The answer to `method` in `body`, or the error the RPC answered with
fn parse_response<R: DeserializeOwned>(
    method: &str,
    status: StatusCode,
    body: &str,
) -> ClientResult<ClientResponse<R>> {
    if let Ok(error) = serde_json::from_str::<ClientError>(body) {
        return Err(error.naming_unserved(method));
    }
    if !status.is_success() {
        return Err(ClientError::new_with_status(status.as_u16(), status));
    }
    serde_json::from_str(body).map_err(|error| ClientError::new_with_status(status.as_u16(), error))
}

#[derive(Clone)]
pub enum Provider {
    Http(HttpProvider),
}

impl Provider {
    pub fn new(url: &str) -> Self {
        Self::Http(HttpProvider::new(url))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(status: StatusCode, body: &str) -> Result<u64, String> {
        parse_response::<u64>("getSupply", status, body)
            .map(|response| response.result)
            .map_err(|error| error.to_string())
    }

    #[test]
    fn reads_a_result() {
        let body = r#"{"jsonrpc":"2.0","result":7,"id":0}"#;
        assert_eq!(parse(StatusCode::OK, body), Ok(7));
    }

    #[test]
    fn names_a_method_the_rpc_does_not_serve() {
        let body =
            r#"{"jsonrpc":"2.0","error":{"code":-32601,"message":"Method not found"},"id":0}"#;
        assert_eq!(
            parse(StatusCode::OK, body),
            Err("Client error: This RPC does not support `getSupply`. Choose another endpoint in Settings.".into())
        );
    }

    #[test]
    fn keeps_the_message_of_any_other_rpc_error() {
        let body = r#"{"jsonrpc":"2.0","error":{"code":-32005,"message":"Node is unhealthy","data":{"numSlotsBehind":null}},"id":0}"#;
        for status in [StatusCode::OK, StatusCode::SERVICE_UNAVAILABLE] {
            assert_eq!(
                parse(status, body),
                Err("Client error: Node is unhealthy".into())
            );
        }
    }

    #[test]
    fn keeps_the_message_of_an_error_that_carries_no_request_id() {
        for id in [r#","id":null"#, ""] {
            let body =
                format!(r#"{{"jsonrpc":"2.0","error":{{"code":429,"message":"Slow down"}}{id}}}"#);
            assert_eq!(
                parse(StatusCode::TOO_MANY_REQUESTS, &body),
                Err("Client error: Slow down".into())
            );
        }
    }

    #[test]
    fn keeps_the_message_of_a_gateway_error_without_a_version() {
        let body = r#"{"error":{"code":403,"message":"API key invalid"}}"#;
        assert_eq!(
            parse(StatusCode::FORBIDDEN, body),
            Err("Client error: API key invalid".into())
        );
    }

    #[test]
    fn says_why_a_result_does_not_parse() {
        let error = parse(StatusCode::OK, r#"{"jsonrpc":"2.0","result":"x","id":0}"#).unwrap_err();
        assert!(error.contains("invalid type: string"), "{error}");
    }

    #[test]
    fn names_the_status_of_a_failure_with_no_rpc_error() {
        assert_eq!(
            parse(StatusCode::BAD_GATEWAY, "<html></html>"),
            Err("Client error: 502 Bad Gateway".into())
        );
    }
}
