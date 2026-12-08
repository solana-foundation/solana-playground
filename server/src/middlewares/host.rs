use std::{fmt, sync::Arc};

use axum::{
    extract::{Request, State},
    http::{header::HOST, uri::Authority, StatusCode},
    middleware::Next,
    response::{IntoResponse, Response},
};
use solpg_server::log::warn;

/// Hosts the build and deploy routes answer when `PG_ALLOWED_HOSTS` is unset on a server without
/// API keys: loopback, where a developer's server and the compose profile are reached
pub const DEFAULT_ALLOWED_HOSTS: &str = "localhost,127.0.0.1,[::1]";

/// Names a request may reach the build and deploy routes by, in its `Host` header.
///
/// A browser page on another site can make a name it controls resolve to a loopback address
/// (DNS rebinding) and then call a server on the developer's machine as same-origin; its
/// requests still carry that name in `Host`, which this check refuses.
#[derive(Clone, Debug)]
pub struct AllowedHosts(Arc<[(String, Option<u16>)]>);

impl AllowedHosts {
    /// The hosts of `list`, comma-separated: `name` or `name:port`, an IPv6 address in
    /// brackets. An entry without a port matches any port, and is the usual form: a client on
    /// the scheme's default port sends `Host` without one, so `name:443` refuses `Host: name`.
    ///
    /// Fails on an entry that is not a host, or when no entry is left, rather than refusing
    /// every request without saying why.
    pub fn new(list: &str) -> Result<AllowedHosts, String> {
        let mut hosts = Vec::new();
        for entry in list.split(',').map(str::trim).filter(|e| !e.is_empty()) {
            // A wildcard parses as a name, but no `Host` would ever match it
            let authority = parse(entry)
                .filter(|a| {
                    let host = a.host();
                    host.starts_with('[')
                        || host
                            .bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'.')
                })
                .ok_or_else(|| format!("Invalid entry in the allowed hosts: {entry:?}"))?;
            hosts.push((authority.host().to_ascii_lowercase(), authority.port_u16()));
        }
        if hosts.is_empty() {
            return Err("The allowed hosts list holds no host".into());
        }
        Ok(AllowedHosts(hosts.into()))
    }

    /// Whether `authority`, a `Host` header value, is one of the hosts.
    pub fn allows(&self, authority: &str) -> bool {
        let Some(authority) = parse(authority) else {
            return false;
        };
        let host = authority.host().to_ascii_lowercase();
        let port = authority.port_u16();
        self.0.iter().any(|(allowed, allowed_port)| {
            *allowed == host && allowed_port.is_none_or(|p| Some(p) == port)
        })
    }
}

/// The list as `PG_ALLOWED_HOSTS` writes it, for the start-up log
impl fmt::Display for AllowedHosts {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        for (n, (host, port)) in self.0.iter().enumerate() {
            if n > 0 {
                f.write_str(",")?;
            }
            f.write_str(host)?;
            if let Some(port) = port {
                write!(f, ":{port}")?;
            }
        }
        Ok(())
    }
}

/// `host` or `host:port`, and nothing else: no scheme, user, path, or port that is not a number.
fn parse(value: &str) -> Option<Authority> {
    let authority = value.parse::<Authority>().ok()?;
    let host = authority.host();
    // A user part comes before the host, so the value would not start with it
    if host.is_empty() || !value.starts_with(host) {
        return None;
    }
    let plain = match value[host.len()..].strip_prefix(':') {
        None => value.len() == host.len(),
        Some(port) => {
            !port.is_empty()
                && port.bytes().all(|b| b.is_ascii_digit())
                && authority.port_u16().is_some()
        }
    };
    plain.then_some(authority)
}

/// Refuse a request whose `Host` (or, over HTTP/2, the URI authority) is none of `hosts`.
pub async fn require_allowed_host(
    State(hosts): State<AllowedHosts>,
    req: Request,
    next: Next,
) -> Response {
    let host = match req.headers().get(HOST) {
        Some(value) => value.to_str().map_err(|_| "a Host that is not text"),
        None => req
            .uri()
            .authority()
            .map(Authority::as_str)
            .ok_or("no Host header"),
    };
    match host {
        Ok(host) if hosts.allows(host) => return next.run(req).await,
        // The log middleware records only the status, so say which name was refused
        Ok(host) => warn!(
            "Host not in PG_ALLOWED_HOSTS: {:?}",
            host.chars().take(100).collect::<String>()
        ),
        Err(why) => warn!("Host not in PG_ALLOWED_HOSTS: {why}"),
    }
    (StatusCode::FORBIDDEN, "Host not allowed").into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allowed_hosts_parse_ports_and_ipv6() {
        let defaults = AllowedHosts::new(DEFAULT_ALLOWED_HOSTS).unwrap();
        for host in [
            "localhost:8090",
            "localhost",
            "LOCALHOST:1",
            "127.0.0.1",
            "[::1]:8080",
        ] {
            assert!(defaults.allows(host), "{host}");
        }
        for host in [
            "evil.example:8090",
            "",
            "localhost.evil.example",
            "127.0.0.1.nip.io:8090",
            "[::2]:8080",
            "localhost:8090/path",
            "evil.example@localhost",
            "localhost:",
            "localhost:99999",
            "localhost.",
            "[::1",
        ] {
            assert!(!defaults.allows(host), "{host}");
        }

        let listed = AllowedHosts::new("api.example.com:443").unwrap();
        assert!(listed.allows("api.example.com:443"));
        assert!(!listed.allows("api.example.com:8443"));
        assert!(!listed.allows("api.example.com"));
        assert!(!listed.allows("localhost"));
    }

    async fn status(request: Request) -> StatusCode {
        use axum::{middleware, routing::get, Router};
        use tower::ServiceExt;

        let hosts = AllowedHosts::new("build.example.com").unwrap();
        Router::new()
            .route("/build", get(|| async { "built" }))
            .layer(middleware::from_fn_with_state(hosts, require_allowed_host))
            .oneshot(request)
            .await
            .unwrap()
            .status()
    }

    fn request(uri: &str, host: Option<&[u8]>) -> Request {
        let mut builder = Request::builder().uri(uri);
        if let Some(host) = host {
            builder = builder.header(HOST, axum::http::HeaderValue::from_bytes(host).unwrap());
        }
        builder.body(axum::body::Body::empty()).unwrap()
    }

    #[tokio::test]
    async fn the_host_header_decides() {
        for (host, expected) in [
            (&b"build.example.com"[..], StatusCode::OK),
            (b"rebound.example", StatusCode::FORBIDDEN),
            (b"build.example.com\xff", StatusCode::FORBIDDEN),
        ] {
            assert_eq!(
                status(request("/build", Some(host))).await,
                expected,
                "{host:?}"
            );
        }
        // The header wins over an absolute URI's authority
        assert_eq!(
            status(request(
                "http://build.example.com/build",
                Some(b"rebound.example")
            ))
            .await,
            StatusCode::FORBIDDEN
        );
    }

    #[tokio::test]
    async fn without_a_host_header_the_uri_authority_decides() {
        assert_eq!(
            status(request("http://build.example.com/build", None)).await,
            StatusCode::OK
        );
        assert_eq!(
            status(request("http://rebound.example/build", None)).await,
            StatusCode::FORBIDDEN
        );
        assert_eq!(status(request("/build", None)).await, StatusCode::FORBIDDEN);
    }

    #[test]
    fn an_entry_that_is_not_a_host_fails() {
        for list in [
            "",
            " , ",
            "http://localhost",
            "local host",
            "localhost:port",
            "*.example.com",
            "build.example.com,https://rebound.example",
        ] {
            assert!(AllowedHosts::new(list).is_err(), "{list:?}");
        }
    }

    #[test]
    fn display_writes_the_list_back() {
        let list = "build.example.com,localhost:8080,[::1]";
        assert_eq!(AllowedHosts::new(list).unwrap().to_string(), list);
    }
}
