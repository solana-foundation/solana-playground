mod config;
mod middlewares;
mod routes;
#[cfg(feature = "unstable")]
mod setup;

use std::net::{Ipv4Addr, SocketAddr};

use anyhow::Result;
use axum::{
    middleware,
    routing::{get, post},
    Router,
};
use solpg_server::log::{self, error, info};
use tokio::net::TcpListener;

use self::{config::Config, middlewares::*, routes::*};

/// The server's routes and middleware, as `main` serves them. Separate so a
/// test can check which routes the API keys guard.
fn app(config: Config) -> Router {
    // Off unless `PG_API_KEYS` or `PG_API_KEY` is set. Guards what costs the
    // server work or serves a build's output
    let api_key = middleware::from_fn_with_state(config.api_keys, require_api_key);

    let build_routes = Router::new()
        .route(
            "/build",
            post(build).with_state(BuildState::new(
                config.build_concurrency,
                config.build_queue,
            )),
        )
        .route("/deploy/{uuid}", get(deploy))
        .layer(api_key.clone());
    // Outside the key check, so a request by a name not allowed is refused before its key is read.
    // `/unstable/*` is not host-checked
    let build_routes = match config.allowed_hosts {
        Some(hosts) => {
            build_routes.layer(middleware::from_fn_with_state(hosts, require_allowed_host))
        }
        None => build_routes,
    };

    let unstable_routes = if cfg!(feature = "unstable") {
        let build_concurrency = config.unstable_build.limits.route.concurrency;
        let bundle_concurrency = config.unstable_bundle.limits.route.concurrency;
        Router::new()
            .route(
                "/build",
                post(unstable::build)
                    .with_state(unstable::BuildState::new(config.unstable_build))
                    .layer(concurrency_limit(build_concurrency)),
            )
            .route("/deploy/{uuid}", get(unstable::deploy))
            .route(
                "/bundle",
                post(unstable::bundle)
                    .with_state(unstable::BundleState::new(config.unstable_bundle))
                    .layer(concurrency_limit(bundle_concurrency)),
            )
            .layer(api_key)
    } else {
        Router::new()
    };

    Router::new()
        .merge(build_routes)
        .nest("/unstable", unstable_routes)
        .layer(compression())
        .layer(payload_limit(config.payload_limit))
        .layer(cors(config.client_urls))
        .layer(middleware::from_fn(log))
}

#[tokio::main]
async fn main() -> Result<()> {
    let config = Config::from_env()?;
    log::init(config.verbose);
    info!("Config loaded: {config:#?}");

    #[cfg(feature = "unstable")]
    setup::setup().await?;

    match &config.api_keys {
        Some(keys) => info!(
            "API key required on build, deploy and unstable routes; {} accepted",
            keys.len()
        ),
        // `error!`, the one level a server without `RUST_LOG` prints, as on App
        // Engine: a server without keys must show in its logs, with the hosts it answers
        None => error!(
            "Neither PG_API_KEYS nor PG_API_KEY is set: no route checks a key, unstable routes \
             are open, build and deploy answer only {} (PG_ALLOWED_HOSTS, loopback by default)",
            config
                .allowed_hosts
                .as_ref()
                .map_or(String::new(), ToString::to_string)
        ),
    }
    match &config.allowed_hosts {
        Some(hosts) => info!("Build and deploy routes answer only these hosts: {hosts}"),
        // `error!` for the reason above: a deployment without its list must show in its logs
        None => error!(
            "PG_ALLOWED_HOSTS is not set and API keys are: build and deploy routes answer \
             any Host; set it to the names this server's callers use"
        ),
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

    const DEPLOY: &str = "/deploy/0b9f4d3e-6c1a-4f7e-9a2b-3c4d5e6f7a8b";

    fn app_with(api_keys: Option<&str>, allowed_hosts: Option<&str>) -> Router {
        let mut config = Config::from_env().unwrap();
        config.api_keys = api_keys.and_then(|keys| ApiKeys::new(Some(keys), None).unwrap());
        config.allowed_hosts = allowed_hosts.map(|hosts| AllowedHosts::new(hosts).unwrap());
        app(config)
    }

    fn guarded_app() -> Router {
        app_with(Some("s3cret,other"), Some("localhost"))
    }

    async fn send(
        app: Router,
        method: &str,
        path: &str,
        host: Option<&str>,
        key: Option<&str>,
    ) -> StatusCode {
        let mut req = Request::builder().method(method).uri(path);
        if let Some(host) = host {
            req = req.header("host", host);
        }
        if let Some(key) = key {
            req = req.header("x-api-key", key);
        }
        app.oneshot(req.body(Body::empty()).unwrap())
            .await
            .unwrap()
            .status()
    }

    async fn status(method: &str, path: &str, key: Option<&str>) -> StatusCode {
        send(guarded_app(), method, path, Some("localhost:8080"), key).await
    }

    #[tokio::test]
    async fn build_and_deploy_refuse_a_host_not_allowed() {
        for (method, path) in [("POST", "/build"), ("GET", DEPLOY)] {
            for host in [
                Some("rebound.example:8080"),
                Some("localhost.rebound.example"),
                None,
            ] {
                assert_eq!(
                    send(guarded_app(), method, path, host, Some("s3cret")).await,
                    StatusCode::FORBIDDEN,
                    "{path} {host:?}"
                );
            }
        }
    }

    #[tokio::test]
    async fn an_allowed_host_reaches_the_handler() {
        let app = || app_with(None, Some("build.example.com,localhost"));
        for (method, path) in [("POST", "/build"), ("GET", DEPLOY)] {
            for host in [
                "build.example.com",
                "BUILD.example.com:443",
                "localhost:8080",
            ] {
                // The handler answers past the host check: an empty body fails its extractor, an
                // unknown build is not found
                let status = send(app(), method, path, Some(host), None).await;
                assert_ne!(status, StatusCode::FORBIDDEN, "{path} {host}");
            }
        }
    }

    #[tokio::test]
    async fn without_a_list_or_keys_only_loopback_is_answered() {
        let app = || app_with(None, Some(DEFAULT_ALLOWED_HOSTS));
        for (method, path) in [("POST", "/build"), ("GET", DEPLOY)] {
            for host in ["localhost:8080", "127.0.0.1:8080", "[::1]:8080"] {
                let status = send(app(), method, path, Some(host), None).await;
                assert_ne!(status, StatusCode::FORBIDDEN, "{path} {host}");
            }
            let status = send(app(), method, path, Some("rebound.example:8080"), None).await;
            assert_eq!(status, StatusCode::FORBIDDEN, "{path}");
        }
    }

    #[tokio::test]
    async fn the_host_is_checked_before_the_key() {
        assert_eq!(
            send(
                guarded_app(),
                "POST",
                "/build",
                Some("rebound.example"),
                None
            )
            .await,
            StatusCode::FORBIDDEN
        );
        assert_eq!(
            send(guarded_app(), "POST", "/build", Some("localhost"), None).await,
            StatusCode::UNAUTHORIZED
        );
    }

    #[tokio::test]
    async fn no_list_checks_no_host() {
        for (method, path) in [("POST", "/build"), ("GET", DEPLOY)] {
            let status = send(
                app_with(Some("s3cret"), None),
                method,
                path,
                Some("rebound.example"),
                Some("s3cret"),
            )
            .await;
            assert_ne!(status, StatusCode::FORBIDDEN, "{path}");
            assert_ne!(status, StatusCode::UNAUTHORIZED, "{path}");
        }
    }

    #[tokio::test]
    async fn build_and_deploy_need_the_key() {
        assert_eq!(
            status("POST", "/build", None).await,
            StatusCode::UNAUTHORIZED
        );
        assert_eq!(status("GET", DEPLOY, None).await, StatusCode::UNAUTHORIZED);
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
}
