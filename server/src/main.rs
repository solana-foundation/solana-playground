mod config;
mod middlewares;
mod routes;
#[cfg(feature = "unstable")]
mod setup;

use std::net::{Ipv4Addr, SocketAddr};

use anyhow::{anyhow, Result};
use axum::{
    middleware,
    routing::{get, post},
    Router,
};
use solpg_server::{
    isolation,
    log::{self, error, info},
    program::Builder,
};
use tokio::net::TcpListener;

use self::{config::Config, middlewares::*, routes::*};

/// The server's routes and middleware, as `main` serves them. Separate so a
/// test can check which routes the API keys guard.
fn app(config: Config) -> Router {
    // Off unless `PG_API_KEYS` or `PG_API_KEY` is set. Guards what costs the
    // server work or serves a build's output
    let api_key = middleware::from_fn_with_state(config.api_keys, require_api_key);
    // Inside the key check, so a request without a key still gets `401`
    let allowed_host =
        middleware::from_fn_with_state(config.unstable_allowed_hosts, require_allowed_host);

    let build_routes = Router::new()
        .route(
            "/build",
            post(build).with_state(BuildState::new(
                config.build_concurrency,
                config.build_queue,
                config.builder,
            )),
        )
        .route("/deploy/{uuid}", get(deploy))
        .layer(api_key.clone());

    let unstable_routes = if cfg!(feature = "unstable") {
        Router::new()
            .route(
                "/build",
                post(unstable::build)
                    // The first middleware sees the response first (and request last).
                    //
                    // Use `route_layer` instead of `layer` to avoid extra type annotations.
                    .route_layer(response_size_limit(
                        config.unstable_build.limits.route.response_size,
                    ))
                    .layer(concurrency_limit(
                        config.unstable_build.limits.route.concurrency,
                    ))
                    .with_state(unstable::BuildState::new(config.unstable_build)),
            )
            .route(
                "/deploy/{uuid}",
                get(unstable::deploy)
                    .route_layer(response_size_limit(
                        config.unstable_deploy.limits.route.response_size,
                    ))
                    .layer(concurrency_limit(
                        config.unstable_deploy.limits.route.concurrency,
                    )),
            )
            .route(
                "/bundle",
                post(unstable::bundle)
                    .route_layer(response_size_limit(
                        config.unstable_bundle.limits.route.response_size,
                    ))
                    .layer(concurrency_limit(
                        config.unstable_bundle.limits.route.concurrency,
                    ))
                    .with_state(unstable::BundleState::new(config.unstable_bundle)),
            )
            .layer(allowed_host)
            .layer(api_key)
    } else {
        Router::new()
    };

    Router::new()
        .merge(build_routes)
        .nest("/unstable", unstable_routes)
        .layer(compression())
        .layer(request_size_limit(config.payload_limit))
        .layer(cors(config.client_urls))
        .layer(middleware::from_fn(log))
}

/// Refuse to start the unstable server without API keys, unless `allow_no_api_keys` says it is
/// reachable only from loopback: its routes run code in containers on the Docker daemon.
fn check_unstable_api_keys(api_keys: Option<&ApiKeys>, allow_no_api_keys: bool) -> Result<()> {
    if api_keys.is_none() && !allow_no_api_keys {
        return Err(anyhow!(
            "The unstable routes need PG_API_KEYS (or PG_API_KEY); set \
             PG_UNSTABLE_ALLOW_NO_API_KEYS=true only for a server that loopback alone reaches"
        ));
    }
    Ok(())
}

#[tokio::main]
async fn main() -> Result<()> {
    #[cfg_attr(not(feature = "unstable"), allow(unused_mut))]
    let mut config = Config::from_env()?;
    log::init(config.verbose);

    // Before anything is built: a build must not read the keys in this process's environment
    isolation::hide_from_builds()?;
    isolation::close_new_files();
    info!("Config loaded: {config:#?}");

    // Before `setup`, so a server that would refuse builds no image
    if cfg!(feature = "unstable") {
        check_unstable_api_keys(config.api_keys.as_ref(), config.unstable_allow_no_api_keys)?;
    }
    #[cfg(feature = "unstable")]
    {
        let supports_storage_limit = setup::setup().await?;
        config.apply_storage_support(supports_storage_limit)?;
        info!(
            "Sandbox storage limits: build {:?}, bundle {:?}",
            config.unstable_build.limits.sandbox.storage,
            config.unstable_bundle.limits.sandbox.storage
        );
    }

    match &config.api_keys {
        Some(keys) => info!(
            "API key required on build, deploy and unstable routes; {} accepted",
            keys.len()
        ),
        // `error!`, the one level a server without `RUST_LOG` prints, as on App
        // Engine: an open server must show in its logs
        None => error!(
            "Neither PG_API_KEYS nor PG_API_KEY is set: build, deploy and unstable routes are open"
        ),
    }
    // Fatal both ways: a server whose builds could read its files must not start, so a broken image,
    // or an environment that lost `PG_BUILD_USER`, fails its deploy instead of serving them
    match &config.builder {
        Builder::User(user) => {
            let home = isolation::close_home(&std::env::current_dir()?)?;
            config
                .builder
                .check(config.build_concurrency, &home)
                .map_err(|e| anyhow!("Builds cannot run safely as {user}: {e}"))?;
            info!("Builds run as {user}-<slot>, which cannot read the server's files nor each other's");
        }
        Builder::Server => {
            return Err(anyhow!(
                "PG_BUILD_USER is not set: builds would run as the server's own user and could \
                 read the server's files, so the server does not start"
            ))
        }
    }

    let port = config.port;
    let app = app(config);

    let addr = SocketAddr::from((Ipv4Addr::UNSPECIFIED, port));
    let listener = TcpListener::bind(addr).await?;
    info!("Listening on {addr}");

    axum::serve(listener, app).await?;

    Ok(())
}

#[cfg(test)]
mod tests {
    use axum::{
        body::Body,
        http::{Request, StatusCode},
    };
    use tower::ServiceExt;

    use super::*;

    fn guarded_app() -> Router {
        let mut config = Config::from_env().unwrap();
        config.api_keys = ApiKeys::new(Some("s3cret,other"), None).unwrap();
        // The default, which a root `.env` copied from `.env.example` would lower to 8 MiB
        config.unstable_deploy.limits.route.response_size = solpg_server::program::MAX_BINARY_LEN;
        app(config)
    }

    async fn status(method: &str, path: &str, key: Option<&str>) -> StatusCode {
        respond(method, path, key, Some("localhost"), None).await.0
    }

    /// Status and body of a request with `key` in `x-api-key`, `host` in `Host` and a JSON
    /// `body`, when given.
    async fn respond(
        method: &str,
        path: &str,
        key: Option<&str>,
        host: Option<&str>,
        body: Option<serde_json::Value>,
    ) -> (StatusCode, String) {
        let mut req = Request::builder().method(method).uri(path);
        if let Some(key) = key {
            req = req.header("x-api-key", key);
        }
        if let Some(host) = host {
            req = req.header("host", host);
        }
        let body = match body {
            Some(body) => {
                req = req.header("content-type", "application/json");
                Body::from(body.to_string())
            }
            None => Body::empty(),
        };
        let response = guarded_app()
            .oneshot(req.body(body).unwrap())
            .await
            .unwrap();
        let status = response.status();
        let body = axum::body::to_bytes(response.into_body(), usize::MAX)
            .await
            .unwrap();
        (status, String::from_utf8_lossy(&body).into_owned())
    }

    #[tokio::test]
    async fn deploy_routes_refuse_a_path_for_a_uuid() {
        let mut paths = vec!["/deploy/..%2F..%2Fetc"];
        if cfg!(feature = "unstable") {
            paths.push("/unstable/deploy/..%2F..%2Fetc");
        }
        for path in paths {
            let (_, body) = respond("GET", path, Some("s3cret"), Some("localhost"), None).await;
            assert_eq!(body, "Invalid UUID", "{path}");
        }
    }

    /// The unstable routes.
    #[cfg(feature = "unstable")]
    const UNSTABLE_ROUTES: [(&str, &str); 3] = [
        ("POST", "/unstable/build"),
        (
            "GET",
            "/unstable/deploy/0b9f4d3e-6c1a-4f7e-9a2b-3c4d5e6f7a8b",
        ),
        ("POST", "/unstable/bundle"),
    ];

    #[cfg(feature = "unstable")]
    #[tokio::test]
    async fn unstable_routes_refuse_a_foreign_host() {
        for (method, path) in UNSTABLE_ROUTES {
            for host in [Some("evil.example"), Some("evil.example:8080"), None] {
                let (status, body) = respond(method, path, Some("s3cret"), host, None).await;
                assert_eq!(status, StatusCode::FORBIDDEN, "{path} {host:?}");
                assert_eq!(body, "Host not allowed", "{path} {host:?}");
            }
        }
        // Production serves the stable routes under its own name
        let (status, _) = respond(
            "GET",
            "/deploy/0b9f4d3e-6c1a-4f7e-9a2b-3c4d5e6f7a8b",
            Some("s3cret"),
            Some("evil.example"),
            None,
        )
        .await;
        assert_ne!(status, StatusCode::FORBIDDEN);
    }

    #[cfg(feature = "unstable")]
    #[tokio::test]
    async fn unstable_routes_accept_a_loopback_host() {
        for (method, path) in UNSTABLE_ROUTES {
            for host in ["localhost:8080", "127.0.0.1:8090", "[::1]:8080"] {
                let (status, _) = respond(method, path, Some("s3cret"), Some(host), None).await;
                assert_ne!(status, StatusCode::FORBIDDEN, "{path} {host}");
                assert_ne!(status, StatusCode::UNAUTHORIZED, "{path} {host}");
            }
        }
    }

    #[test]
    fn the_unstable_server_needs_api_keys_unless_allowed() {
        let keys = ApiKeys::new(Some("s3cret"), None).unwrap();
        let error = check_unstable_api_keys(None, false).unwrap_err();
        assert!(error.to_string().contains("PG_API_KEYS"), "{error}");
        assert!(
            error.to_string().contains("PG_UNSTABLE_ALLOW_NO_API_KEYS"),
            "{error}"
        );
        check_unstable_api_keys(None, true).unwrap();
        check_unstable_api_keys(keys.as_ref(), false).unwrap();
        check_unstable_api_keys(keys.as_ref(), true).unwrap();
    }

    /// Runs without Docker: the policy refuses the request before the sandbox starts.
    #[cfg(feature = "unstable")]
    #[tokio::test]
    async fn bundle_refuses_a_git_dependency_before_any_container() {
        let manifest = serde_json::json!({ "dependencies": { "x": "github:u/r" } });
        let (status, body) = respond(
            "POST",
            "/unstable/bundle",
            Some("s3cret"),
            Some("localhost"),
            Some(serde_json::json!({ "manifest": manifest.to_string() })),
        )
        .await;
        assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
        assert!(
            body.contains("Only npm registry versions are allowed"),
            "{body}"
        );
        assert!(body.contains("`x`"), "{body}");
    }

    #[cfg(feature = "unstable")]
    #[tokio::test]
    async fn bundle_refuses_a_git_source_in_the_lock_before_any_container() {
        let manifest = serde_json::json!({ "dependencies": { "foo": "^1.0.0" } });
        let lock = "# yarn lockfile v1\n\n\nfoo@^1.0.0:\n  version \"1.0.0\"\n  \
            resolved: \"git+file:///r#abc\"\n";
        let (status, body) = respond(
            "POST",
            "/unstable/bundle",
            Some("s3cret"),
            Some("localhost"),
            Some(serde_json::json!({
                "manifest": manifest.to_string(),
                "lock": lock,
                "command": ["yarn", "install"],
            })),
        )
        .await;
        assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
        assert!(
            body.contains("Only npm registry sources are allowed in the lock file"),
            "{body}"
        );
    }

    #[tokio::test]
    async fn build_and_deploy_need_the_key() {
        assert_eq!(
            status("POST", "/build", None).await,
            StatusCode::UNAUTHORIZED
        );
        assert_eq!(
            status("GET", "/deploy/0b9f4d3e-6c1a-4f7e-9a2b-3c4d5e6f7a8b", None).await,
            StatusCode::UNAUTHORIZED
        );
    }

    #[tokio::test]
    async fn every_key_lets_a_build_through_to_its_handler() {
        // An empty body fails in the handler's extractor, past the key check
        for key in ["s3cret", "other"] {
            assert_ne!(
                status("POST", "/build", Some(key)).await,
                StatusCode::UNAUTHORIZED,
                "{key}"
            );
        }
    }

    #[cfg(feature = "unstable")]
    #[tokio::test]
    async fn unstable_routes_need_the_key() {
        for (method, path) in [
            ("POST", "/unstable/build"),
            (
                "GET",
                "/unstable/deploy/0b9f4d3e-6c1a-4f7e-9a2b-3c4d5e6f7a8b",
            ),
            ("POST", "/unstable/bundle"),
        ] {
            assert_eq!(
                status(method, path, None).await,
                StatusCode::UNAUTHORIZED,
                "{path}"
            );
        }
    }

    #[cfg(feature = "unstable")]
    #[tokio::test]
    async fn unstable_deploy_serves_the_largest_binary_unstable_build_stores() {
        use solpg_server::program::{get_program_out_path, BINARY_FILE, MAX_BINARY_LEN};

        let uuid = uuid::Uuid::new_v4().to_string();
        let dir = get_program_out_path(&uuid);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join(BINARY_FILE), vec![0u8; MAX_BINARY_LEN]).unwrap();
        let (status, body) = respond(
            "GET",
            &format!("/unstable/deploy/{uuid}"),
            Some("s3cret"),
            Some("localhost"),
            None,
        )
        .await;
        std::fs::remove_dir_all(&dir).unwrap();
        assert_eq!(status, StatusCode::OK, "{}", &body[..body.len().min(200)]);
        assert_eq!(body.len(), MAX_BINARY_LEN);
    }
}
