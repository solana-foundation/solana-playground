use std::{str::FromStr, time::Duration};

use anyhow::{anyhow, Result};
use dotenv::dotenv;
use solpg_server::{
    log::warn,
    program::{Builder, MAX_BINARY_LEN},
    SandboxLimits,
};

use crate::{
    middlewares::{AllowedHosts, ApiKeys, DEFAULT_ALLOWED_HOSTS},
    routes::{
        unstable::MAX_BUILD_RESPONSE_LEN, QueueLimits, DEFAULT_MAX_WAITING, DEFAULT_MAX_WAIT_SECS,
    },
};

/// Server configuration
#[derive(Debug)]
pub struct Config {
    /// Client URLs to allow requests from
    pub client_urls: Vec<String>,
    /// Port to listen from
    pub port: u16,
    /// Request payload size limit in bytes
    pub payload_limit: usize,
    /// Whether logs should be verbose
    pub verbose: bool,
    /// Maximum amount of concurrent builds
    pub build_concurrency: usize,
    /// How many build requests may wait for a slot, and for how long
    pub build_queue: QueueLimits,
    /// Who runs the compiler: `PG_BUILD_USER`, a user the server reaches through `sudo`, which
    /// the image sets. Unset or empty, it reads as [`Builder::Server`], which only tests build
    /// with: the server refuses to start on it
    pub builder: Builder,
    /// Keys the build, deploy and unstable routes accept in `x-api-key`, if
    /// any: `PG_API_KEYS`, comma-separated, one per client, or, only when it
    /// is unset, `PG_API_KEY`, a single key, which deployments set before the
    /// list existed
    pub api_keys: Option<ApiKeys>,
    /// Names the unstable routes answer by in `Host`: `PG_UNSTABLE_ALLOWED_HOSTS`, comma-separated,
    /// `name` or `name:port`; loopback by default
    pub unstable_allowed_hosts: AllowedHosts,
    /// Whether the unstable server may start without API keys: `PG_UNSTABLE_ALLOW_NO_API_KEYS`,
    /// for a server that only loopback reaches, such as the compose `v2-unstable` profile
    pub unstable_allow_no_api_keys: bool,
    /// Unstable build configuration
    pub unstable_build: BuildConfig,
    /// Unstable build configuration
    pub unstable_deploy: DeployConfig,
    /// Unstable bundle configuration
    pub unstable_bundle: BundleConfig,
}

impl Config {
    /// Create [`Config`] from the environment variables.
    ///
    /// `.env` file is supported.
    pub fn from_env() -> Result<Config> {
        dotenv().ok();
        refuse_renamed(read_env)?;

        Ok(Config {
            client_urls: get_env::<String>(
                "CLIENT_URLS",
                "http://localhost,http://127.0.0.1,https://beta.solpg.io,https://playground.solana.com,https://solana-playground-two.vercel.app",
            )?
            .split(',')
            .map(str::trim)
            .map(ToOwned::to_owned)
            .collect(),
            port: get_env("PORT", 8080u16)?,
            payload_limit: get_env("PAYLOAD_LIMIT", 1024usize * 1024)?,
            verbose: get_env("VERBOSE", false)?,
            // Same as `PG_BUILD_CONCURRENCY` in `app.yaml` and `BUILD_SLOTS` in the Dockerfile
            build_concurrency: get_env("BUILD_CONCURRENCY", 10usize)?,
            builder: get_env_opt::<String>("BUILD_USER")?
                .filter(|user| !user.is_empty())
                .map_or(Builder::Server, Builder::User),
            build_queue: QueueLimits {
                max_waiting: get_env("BUILD_QUEUE_LIMIT", DEFAULT_MAX_WAITING)?,
                max_wait: Duration::from_secs(get_env(
                    "BUILD_QUEUE_WAIT_SECS",
                    DEFAULT_MAX_WAIT_SECS,
                )?),
            },
            api_keys: api_keys_from(read_env)?,
            unstable_allowed_hosts: AllowedHosts::new(&get_env::<String>(
                "UNSTABLE_ALLOWED_HOSTS",
                DEFAULT_ALLOWED_HOSTS,
            )?)
            .map_err(|e| anyhow!("PG_UNSTABLE_ALLOWED_HOSTS: {e}"))?,
            unstable_allow_no_api_keys: get_env("UNSTABLE_ALLOW_NO_API_KEYS", false)?,
            unstable_build: BuildConfig {
                limits: SandboxedRouteLimits {
                    route: RouteLimits {
                        concurrency: get_env("UNSTABLE_BUILD_LIMITS_ROUTE_CONCURRENCY", 16usize)?,
                        response_size: get_env(
                            "UNSTABLE_BUILD_LIMITS_ROUTE_RESPONSE_SIZE",
                            MAX_BUILD_RESPONSE_LEN,
                        )?,
                    },
                    sandbox: SandboxLimits {
                        timeout: Some(get_env("UNSTABLE_BUILD_LIMITS_SANDBOX_TIMEOUT", 30u64)?),
                        cpu: Some(get_env("UNSTABLE_BUILD_LIMITS_SANDBOX_CPU", 1usize)?),
                        memory: Some(get_env(
                            "UNSTABLE_BUILD_LIMITS_SANDBOX_MEMORY",
                            2usize * 1024 * 1024 * 1024, // 2 GiB
                        )?),
                        swap: get_env_opt("UNSTABLE_BUILD_LIMITS_SANDBOX_SWAP")?,
                        process: Some(get_env("UNSTABLE_BUILD_LIMITS_SANDBOX_PROCESS", 64usize)?),
                        storage: get_env_opt("UNSTABLE_BUILD_LIMITS_SANDBOX_STORAGE")?,
                        ..Default::default()
                    },
                },
            },
            unstable_deploy: DeployConfig {
                limits: DeployLimits {
                    route: RouteLimits {
                        concurrency: get_env("UNSTABLE_DEPLOY_LIMITS_ROUTE_CONCURRENCY", 64usize)?,
                        // The response is the binary alone, so any binary the build route
                        // stores fits by default
                        response_size: get_env(
                            "UNSTABLE_DEPLOY_LIMITS_ROUTE_RESPONSE_SIZE",
                            MAX_BINARY_LEN,
                        )?,
                    },
                },
            },
            unstable_bundle: BundleConfig {
                // TODO: Re-evaulate defaults before stabilization
                limits: SandboxedRouteLimits {
                    route: RouteLimits {
                        concurrency: get_env("UNSTABLE_BUNDLE_LIMITS_ROUTE_CONCURRENCY", 4usize)?,
                        response_size: get_env(
                            "UNSTABLE_BUNDLE_LIMITS_ROUTE_RESPONSE_SIZE",
                            64usize * 1024 * 1024, // 64 MiB
                        )?,
                    },
                    sandbox: SandboxLimits {
                        timeout: Some(get_env("UNSTABLE_BUNDLE_LIMITS_SANDBOX_TIMEOUT", 120u64)?),
                        // Diminishing returns after 4
                        cpu: Some(get_env("UNSTABLE_BUNDLE_LIMITS_SANDBOX_CPU", 4usize)?),
                        memory: Some(get_env(
                            "UNSTABLE_BUNDLE_LIMITS_SANDBOX_MEMORY",
                            4usize * 1024 * 1024 * 1024, // 4 GiB (also affects speed)
                        )?),
                        swap: get_env_opt("UNSTABLE_BUNDLE_LIMITS_SANDBOX_SWAP")?,
                        process: Some(get_env("UNSTABLE_BUNDLE_LIMITS_SANDBOX_PROCESS", 64usize)?),
                        storage: get_env_opt("UNSTABLE_BUNDLE_LIMITS_SANDBOX_STORAGE")?,
                        // For reference, the legacy template uses ~54MiB
                        download: Some(get_env(
                            "UNSTABLE_BUNDLE_LIMITS_SANDBOX_DOWNLOAD",
                            128usize * 1024 * 1024, // 128 MiB
                        )?),
                        // For reference, the legacy template uses ~1MiB
                        upload: Some(get_env(
                            "UNSTABLE_BUNDLE_LIMITS_SANDBOX_UPLOAD",
                            4usize * 1024 * 1024, // 4 MiB
                        )?),
                    },
                },
            },
        })
    }

    /// Give each unstable sandbox its default storage limit where Docker enforces one
    /// (`supported`, which setup finds out), and refuse a limit set where Docker does not.
    #[cfg_attr(not(feature = "unstable"), allow(dead_code))]
    pub fn apply_storage_support(&mut self, supported: bool) -> Result<()> {
        default_storage(
            &mut self.unstable_build.limits.sandbox,
            "UNSTABLE_BUILD_LIMITS_SANDBOX_STORAGE",
            DEFAULT_BUILD_STORAGE,
            supported,
        )?;
        default_storage(
            &mut self.unstable_bundle.limits.sandbox,
            "UNSTABLE_BUNDLE_LIMITS_SANDBOX_STORAGE",
            DEFAULT_BUNDLE_STORAGE,
            supported,
        )
    }
}

/// Default disk a build sandbox may write: the program's build output and the crates it fetches
const DEFAULT_BUILD_STORAGE: usize = 4 * 1024 * 1024 * 1024; // 4 GiB

/// Default disk a bundle sandbox may write: the installed packages, unpacked from at most the
/// download limit, and the bundle
const DEFAULT_BUNDLE_STORAGE: usize = 2 * 1024 * 1024 * 1024; // 2 GiB

/// Why Docker refuses a storage limit, for the messages that name `PG_<key>`
const STORAGE_LIMIT_NEEDS: &str =
    "Docker limits a container's storage only on the overlay2 driver over xfs mounted with pquota";

/// Set `limits.storage` to `default` when `PG_<key>` left it unset and Docker enforces it
/// (`supported`). Without the support, an unset limit stays unset with a warning, and a set one
/// fails, since every sandbox would fail to start with it.
fn default_storage(
    limits: &mut SandboxLimits,
    key: &str,
    default: usize,
    supported: bool,
) -> Result<()> {
    match (limits.storage, supported) {
        (None, true) => limits.storage = Some(default),
        (None, false) => {
            warn!("PG_{key} is unset and {STORAGE_LIMIT_NEEDS}: the sandboxes' disk is unbounded")
        }
        (Some(_), false) => {
            return Err(anyhow!(
                "PG_{key} is set, but {STORAGE_LIMIT_NEEDS}, which this Docker does not use"
            ))
        }
        (Some(_), true) => {}
    }
    Ok(())
}

/// Build route configuration
#[derive(Debug)]
pub struct BuildConfig {
    /// Build limits
    pub limits: SandboxedRouteLimits,
}

/// Deploy route configuration
#[derive(Debug)]
pub struct DeployConfig {
    /// Deploy limits
    pub limits: DeployLimits,
}

/// Bundle route configuration
#[derive(Debug)]
pub struct BundleConfig {
    /// Bundle limits
    pub limits: SandboxedRouteLimits,
}

/// General limits
#[derive(Debug)]
pub struct SandboxedRouteLimits {
    /// Route-based limits
    pub route: RouteLimits,
    /// Sandbox-only limits
    pub sandbox: SandboxLimits,
}

/// Route-based limits
#[derive(Debug)]
pub struct RouteLimits {
    // Maximum amount of concurrent requests
    pub concurrency: usize,
    // Maximum amount of response size in bytes (uncompressed)
    pub response_size: usize,
}

/// Deploy limits
#[derive(Debug)]
pub struct DeployLimits {
    /// Route-based limits
    pub route: RouteLimits,
}

/// Get and parse `PG_<key>`, or `default` when it is not set.
fn get_env<T: FromStr>(key: &str, default: impl Into<T>) -> Result<T> {
    Ok(get_env_opt(key)?.unwrap_or(default.into()))
}

/// Get and parse `PG_<key>`, `None` when it is not set.
fn get_env_opt<T: FromStr>(key: &str) -> Result<Option<T>> {
    parse_env(read_env, key)
}

/// Parse `PG_<key>` through `read`, which takes a name without the `PG_`
/// prefix. A value that does not parse is an error rather than the default, so
/// `PG_UNSTABLE_BUNDLE_LIMITS_SANDBOX_MEMORY=1g` stops the server instead of
/// running it with 4 GiB. The error holds the value: never parse a secret here.
fn parse_env<T: FromStr>(
    read: impl Fn(&str) -> Result<Option<String>>,
    key: &str,
) -> Result<Option<T>> {
    read(key)?
        .map(|value| {
            value
                .parse()
                .map_err(|_| anyhow!("PG_{key} is set to {value:?}, which does not parse"))
        })
        .transpose()
}

/// The unstable limits' names before upstream's `8c490a5c` renamed them, each
/// with its new name. Nothing reads an old name, so a server still set by one
/// would run with the default without a word: [`refuse_renamed`] stops it.
const RENAMED: [(&str, &str); 12] = [
    (
        "UNSTABLE_BUILD_CONCURRENCY_LIMIT",
        "UNSTABLE_BUILD_LIMITS_ROUTE_CONCURRENCY",
    ),
    (
        "UNSTABLE_BUILD_CPU_LIMIT",
        "UNSTABLE_BUILD_LIMITS_SANDBOX_CPU",
    ),
    (
        "UNSTABLE_BUILD_MEMORY_LIMIT",
        "UNSTABLE_BUILD_LIMITS_SANDBOX_MEMORY",
    ),
    (
        "UNSTABLE_BUILD_PROCESS_LIMIT",
        "UNSTABLE_BUILD_LIMITS_SANDBOX_PROCESS",
    ),
    (
        "UNSTABLE_BUILD_STORAGE_LIMIT",
        "UNSTABLE_BUILD_LIMITS_SANDBOX_STORAGE",
    ),
    (
        "UNSTABLE_BUILD_TIMEOUT_LIMIT",
        "UNSTABLE_BUILD_LIMITS_SANDBOX_TIMEOUT",
    ),
    (
        "UNSTABLE_BUNDLE_CONCURRENCY_LIMIT",
        "UNSTABLE_BUNDLE_LIMITS_ROUTE_CONCURRENCY",
    ),
    (
        "UNSTABLE_BUNDLE_CPU_LIMIT",
        "UNSTABLE_BUNDLE_LIMITS_SANDBOX_CPU",
    ),
    (
        "UNSTABLE_BUNDLE_MEMORY_LIMIT",
        "UNSTABLE_BUNDLE_LIMITS_SANDBOX_MEMORY",
    ),
    (
        "UNSTABLE_BUNDLE_PROCESS_LIMIT",
        "UNSTABLE_BUNDLE_LIMITS_SANDBOX_PROCESS",
    ),
    (
        "UNSTABLE_BUNDLE_STORAGE_LIMIT",
        "UNSTABLE_BUNDLE_LIMITS_SANDBOX_STORAGE",
    ),
    (
        "UNSTABLE_BUNDLE_TIMEOUT_LIMIT",
        "UNSTABLE_BUNDLE_LIMITS_SANDBOX_TIMEOUT",
    ),
];

/// Fail when a name in [`RENAMED`] is set, through `read` as [`parse_env`].
fn refuse_renamed(read: impl Fn(&str) -> Result<Option<String>>) -> Result<()> {
    for (old, new) in RENAMED {
        if read(old)?.is_some() {
            return Err(anyhow!("PG_{old} was renamed: set PG_{new} instead"));
        }
    }
    Ok(())
}

/// The API keys from `PG_API_KEYS` and `PG_API_KEY`, through `read`, which
/// takes a name without the `PG_` prefix. Separate from [`Config::from_env`]
/// so a test can check which variable is which without touching the process
/// environment.
fn api_keys_from(read: impl Fn(&str) -> Result<Option<String>>) -> Result<Option<ApiKeys>> {
    let list = read("API_KEYS")?;
    let key = read("API_KEY")?;
    ApiKeys::new(list.as_deref(), key.as_deref()).map_err(|error| anyhow!(error))
}

/// Read the environment variable `PG_<key>`; `None` only when it is not set.
///
/// All environment variables are prefixed with `PG_` in order to prevent
/// clashes. A value that is not valid UTF-8 is an error, not unset: for the API
/// keys, unset means open. The error never holds the value.
fn read_env(key: &str) -> Result<Option<String>> {
    match dotenv::var(format!("PG_{key}")) {
        Ok(value) => Ok(Some(value)),
        Err(dotenv::Error::EnvVar(std::env::VarError::NotPresent)) => Ok(None),
        Err(_) => Err(anyhow!("PG_{key} is set but is not valid UTF-8")),
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use super::*;

    fn api_keys_with(vars: &[(&str, &str)]) -> Result<Option<ApiKeys>> {
        let vars: HashMap<String, String> = vars
            .iter()
            .map(|(name, value)| (name.to_string(), value.to_string()))
            .collect();
        api_keys_from(|name| Ok(vars.get(name).cloned()))
    }

    #[test]
    fn an_unset_storage_limit_gets_the_default_where_docker_enforces_it() {
        let mut limits = SandboxLimits::default();
        default_storage(&mut limits, "KEY", 42, true).unwrap();
        assert_eq!(limits.storage, Some(42));
    }

    #[test]
    fn a_set_storage_limit_is_kept_where_docker_enforces_it() {
        let mut limits = SandboxLimits {
            storage: Some(7),
            ..Default::default()
        };
        default_storage(&mut limits, "KEY", 42, true).unwrap();
        assert_eq!(limits.storage, Some(7));
    }

    #[test]
    fn an_unset_storage_limit_stays_unset_where_docker_cannot_enforce_it() {
        let mut limits = SandboxLimits::default();
        default_storage(&mut limits, "KEY", 42, false).unwrap();
        assert_eq!(limits.storage, None);
    }

    #[test]
    fn a_set_storage_limit_fails_where_docker_cannot_enforce_it() {
        let mut limits = SandboxLimits {
            storage: Some(7),
            ..Default::default()
        };
        let error = default_storage(&mut limits, "KEY", 42, false).unwrap_err();
        assert!(error.to_string().starts_with("PG_KEY is set"));
    }

    #[test]
    fn the_list_is_read_from_api_keys() {
        let keys = api_keys_with(&[("API_KEYS", "a,b")]).unwrap().unwrap();
        assert_eq!(keys.len(), 2);
    }

    #[test]
    fn the_single_key_is_read_from_api_key_and_not_split() {
        let keys = api_keys_with(&[("API_KEY", "a,b")]).unwrap().unwrap();
        assert_eq!(keys.len(), 1);
    }

    #[test]
    fn the_list_wins_over_the_single_key() {
        let keys = api_keys_with(&[("API_KEYS", "a,b,c"), ("API_KEY", "d")])
            .unwrap()
            .unwrap();
        assert_eq!(keys.len(), 3);
    }

    #[test]
    fn neither_set_leaves_the_routes_open() {
        assert!(api_keys_with(&[]).unwrap().is_none());
    }

    #[test]
    fn a_blank_list_without_a_single_key_fails() {
        let error = api_keys_with(&[("API_KEYS", " \n")]).unwrap_err();
        assert!(error.to_string().contains("PG_API_KEYS"), "{error}");
    }

    #[test]
    fn a_blank_list_fails_whatever_the_single_key_holds() {
        let error = api_keys_with(&[("API_KEYS", " \n"), ("API_KEY", "legacy")]).unwrap_err();
        assert!(error.to_string().starts_with("PG_API_KEYS "), "{error}");
    }

    #[test]
    fn an_invalid_single_key_fails_while_the_list_is_set() {
        let error = api_keys_with(&[("API_KEYS", "a"), ("API_KEY", "")]).unwrap_err();
        assert!(error.to_string().starts_with("PG_API_KEY "), "{error}");
    }

    #[cfg(unix)]
    #[test]
    fn a_value_that_is_not_utf8_fails() {
        use std::{ffi::OsString, os::unix::ffi::OsStringExt};

        let name = "PG_READ_ENV_TEST_NOT_UTF8";
        std::env::set_var(name, OsString::from_vec(vec![0x66, 0xff, 0x6f]));
        let result = read_env("READ_ENV_TEST_NOT_UTF8");
        std::env::remove_var(name);
        let error = result.unwrap_err();
        assert!(error.to_string().contains(name), "{error}");
    }

    #[test]
    fn an_unset_variable_reads_as_none() {
        assert!(read_env("READ_ENV_TEST_UNSET").unwrap().is_none());
    }

    #[test]
    fn the_logged_config_holds_no_key() {
        let mut config = Config::from_env().unwrap();
        config.api_keys = api_keys_with(&[("API_KEYS", "s3cret,other")]).unwrap();
        let printed = format!("{config:#?}");
        for key in ["s3cret", "other"] {
            assert!(!printed.contains(key), "{printed}");
        }
    }

    fn reader(vars: &[(&str, &str)]) -> impl Fn(&str) -> Result<Option<String>> {
        let vars: HashMap<String, String> = vars
            .iter()
            .map(|(name, value)| (name.to_string(), value.to_string()))
            .collect();
        move |name| Ok(vars.get(name).cloned())
    }

    #[test]
    fn a_set_value_is_parsed() {
        let read = reader(&[("UNSTABLE_BUNDLE_LIMITS_SANDBOX_MEMORY", "1073741824")]);
        let memory: Option<usize> =
            parse_env(read, "UNSTABLE_BUNDLE_LIMITS_SANDBOX_MEMORY").unwrap();
        assert_eq!(memory, Some(1024 * 1024 * 1024));
    }

    #[test]
    fn an_unset_value_is_none() {
        let memory: Option<usize> =
            parse_env(reader(&[]), "UNSTABLE_BUNDLE_LIMITS_SANDBOX_MEMORY").unwrap();
        assert_eq!(memory, None);
    }

    #[test]
    fn a_value_that_does_not_parse_fails_with_its_name() {
        let read = reader(&[("UNSTABLE_BUNDLE_LIMITS_SANDBOX_MEMORY", "1g")]);
        let error = parse_env::<usize>(read, "UNSTABLE_BUNDLE_LIMITS_SANDBOX_MEMORY").unwrap_err();
        assert!(
            error
                .to_string()
                .contains("PG_UNSTABLE_BUNDLE_LIMITS_SANDBOX_MEMORY"),
            "{error}"
        );
    }

    #[test]
    fn a_renamed_variable_fails_with_its_new_name() {
        let read = reader(&[("UNSTABLE_BUILD_TIMEOUT_LIMIT", "10")]);
        let error = refuse_renamed(read).unwrap_err();
        assert!(
            error
                .to_string()
                .contains("PG_UNSTABLE_BUILD_LIMITS_SANDBOX_TIMEOUT"),
            "{error}"
        );
    }

    #[test]
    fn the_current_names_pass_the_rename_check() {
        let read = reader(&[("UNSTABLE_BUILD_LIMITS_SANDBOX_TIMEOUT", "10")]);
        assert!(refuse_renamed(read).is_ok());
    }
}
