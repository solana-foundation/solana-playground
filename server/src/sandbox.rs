use std::{
    collections::HashMap,
    fmt, mem,
    net::Ipv4Addr,
    path::{Path, PathBuf},
    process::{ExitStatus, Stdio},
    sync::OnceLock,
};

use anyhow::{anyhow, Result};
use tokio::{
    io::{AsyncRead, AsyncReadExt},
    process::Command,
    spawn,
    sync::mpsc,
    task::JoinSet,
    time::{sleep, timeout, Duration},
    try_join,
};
use uuid::Uuid;

use crate::{
    command::AsyncCommand,
    log::{debug, enabled_debug, warn},
    utils::dedent,
};

/// Sandbox manager.
///
/// # Security
///
/// The implementation is based on Docker containers. It is intended to run processes as quickly as
/// possible with *relatively* safe defaults.
///
/// However, do note that while Docker containers are fast, they achieve this by sharing a decent
/// amount of the base functionality with the host, meaning they do not provide VM-level sandboxing.
///
/// It is recommended to use Rootless Docker to reduce the attack surface.
#[derive(Debug, Default)]
pub struct Sandbox<'a> {
    /// Configuration
    cfg: Config,
    /// Actions to run sequentially
    actions: Vec<Action<'a>>,
}

impl<'a> Sandbox<'a> {
    /// Sandbox resource name prefix
    const NAME_PREFIX: &'static str = concat!(env!("CARGO_PKG_NAME"), "-sandbox");

    /// Create a new [`Sandbox`] instance.
    ///
    /// # Note
    ///
    /// It's recommended to set [`Self::timeout_limit`] when the process can be cancelled
    /// externally. Not doing so may leave orphan containers.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Set the Docker image.
    ///
    /// Only Linux images are supported.
    #[must_use]
    pub fn image(mut self, image: impl ToString) -> Self {
        self.cfg.image.replace(image.to_string());
        self
    }

    /// Set the Docker image user (inside the container).
    // TODO: Make it default to what the image sets `USER` to (Docker defaults to `root`).
    #[must_use]
    pub fn user(mut self, user: impl ToString) -> Self {
        self.cfg.user.replace(user.to_string());
        self
    }

    /// Set the Docker image platform.
    ///
    /// This allows compatibility via emulation when the image requires a certain architecture.
    #[must_use]
    pub fn platform(mut self, platform: impl ToString) -> Self {
        self.cfg.platform.replace(platform.to_string());
        self
    }

    /// Enable the proxy network mode.
    ///
    /// This mode restricts public network access to everywhere except `allowed_domains`. Only
    /// requests to TCP port 443 (HTTPS) is allowed.
    ///
    /// Allowed domains are converted to lowercase and request URLs are not case-sensitive.
    ///
    /// Subdomains are not allowed by default. To also allow subdomains, add the `.` prefix.
    ///
    /// # Note
    ///
    /// The proxy image must exist: the start-up image builds make it from `images/Dockerfile.proxy`.
    #[must_use]
    // TODO: Consider making this an action. Not sure if it would be useful, since it will generally
    // be fundamentally unsecure to re-enable proxy after disabling it, but there might be some
    // cases where this is appropriate, or even desired.
    pub fn proxy<I, S>(mut self, allowed_domains: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: ToString,
    {
        self.cfg.network = Network::Proxy {
            allowed_domains: allowed_domains
                .into_iter()
                .map(|s| s.to_string())
                .map(|s| s.to_ascii_lowercase())
                .collect(),
        };
        self
    }

    /// Set the limits for the overall process.
    #[must_use]
    pub fn limits(mut self, limits: Limits) -> Self {
        self.cfg.limits = limits;
        self
    }

    /// Set the timeout limit for the overall process.
    #[must_use]
    pub fn timeout_limit(mut self, timeout_limit: u64) -> Self {
        self.cfg.limits.timeout.replace(timeout_limit);
        self
    }

    /// Set the CPU (cores) limit.
    #[must_use]
    pub fn cpu_limit(mut self, cpu_limit: usize) -> Self {
        self.cfg.limits.cpu.replace(cpu_limit);
        self
    }

    /// Set the memory limit.
    #[must_use]
    pub fn memory_limit(mut self, memory_limit: usize) -> Self {
        self.cfg.limits.memory.replace(memory_limit);
        self
    }

    /// Set the swap limit.
    ///
    /// This configuration only applies if there is a [`Self::memory_limit`].
    ///
    /// Unlike Docker:
    ///
    /// - Swap is disabled by default.
    /// - This is the exact swap value, not additional.
    #[must_use]
    pub fn swap_limit(mut self, swap_limit: usize) -> Self {
        self.cfg.limits.swap.replace(swap_limit);
        self
    }

    /// Set the process (PIDs) limit.
    #[must_use]
    pub fn process_limit(mut self, process_limit: usize) -> Self {
        self.cfg.limits.process.replace(process_limit);
        self
    }

    /// Set the storage limit.
    ///
    /// # Note
    ///
    /// This only works with the `overlay2` storage driver using `xfs` mounted with the `pquota`
    /// option. Otherwise it may error:
    ///
    /// ```txt
    /// docker: Error response from daemon: --storage-opt is supported only for overlay over xfs with 'pquota' mount option
    /// ```
    ///
    /// Docker documentation mentions that `btrfs` and `zfs` storage drivers are also supported, but
    /// they have additional limitations that make it infeasible to work with.
    ///
    /// `extfs` is still not supported: <https://github.com/moby/moby/issues/29364>
    #[must_use]
    pub fn storage_limit(mut self, storage_limit: usize) -> Self {
        self.cfg.limits.storage.replace(storage_limit);
        self
    }

    /// Set the download limit (total quota in bytes).
    ///
    /// This only applies to [`Self::proxy`] and is a no-op when there is no networking.
    #[must_use]
    pub fn download_limit(mut self, download_limit: usize) -> Self {
        self.cfg.limits.download.replace(download_limit);
        self
    }

    /// Set the upload limit (total quota in bytes).
    ///
    /// This only applies to [`Self::proxy`] and is a no-op when there is no networking.
    #[must_use]
    pub fn upload_limit(mut self, upload_limit: usize) -> Self {
        self.cfg.limits.upload.replace(upload_limit);
        self
    }

    /// Set the output limit: the most bytes [`Self::run`] reads from `stdout`, and separately from
    /// `stderr`, summed over every [`Self::command`]. Defaults to [`DEFAULT_OUTPUT_LIMIT`].
    ///
    /// A command that writes more is stopped, and [`Self::run`] returns an error, so the output is
    /// never held in memory past the limit.
    #[must_use]
    pub fn output_limit(mut self, output_limit: usize) -> Self {
        self.cfg.output_limit.replace(output_limit);
        self
    }

    /// Command to run in a sandboxed environment.
    #[must_use]
    pub fn command(mut self, cmd: &'a Command) -> Self {
        self.actions.push(Action::Run(cmd));
        self
    }

    /// Copy the contents of the host directory `src` into the container directory `dst`, owned by
    /// [`Self::user`].
    ///
    /// Unlike Docker, a relative `dst` is relative to the image `WORKDIR`.
    ///
    /// There is no copy out of the container: [`Self::fetch`] reads files by name instead, so
    /// nothing the container makes, such as a link, becomes a file or a folder on the host.
    #[must_use]
    pub fn copy_in(mut self, src: impl AsRef<Path>, dst: impl AsRef<Path>) -> Self {
        self.actions.push(Action::CopyIn(
            src.as_ref().to_path_buf(),
            dst.as_ref().to_path_buf(),
        ));
        self
    }

    /// Read the regular file at `path` in the container, at most `limit` bytes, into
    /// [`SandboxOutput::files`] under `path`.
    ///
    /// The file is read inside the container as [`Self::user`], so a link resolves against the
    /// container's own filesystem. A path that is missing, or is not a regular file once links
    /// are resolved, such as a device or a FIFO, is left out of [`SandboxOutput::files`]. A file
    /// over `limit` makes [`Self::run`] return an error.
    ///
    /// Unlike Docker, a relative `path` is relative to the image `WORKDIR`, as for `docker exec`.
    #[must_use]
    pub fn fetch(mut self, path: impl AsRef<Path>, limit: usize) -> Self {
        self.actions
            .push(Action::Fetch(path.as_ref().to_path_buf(), limit));
        self
    }

    /// Disable the proxy network.
    ///
    /// This action disables all networking, not only the proxy network. This is a one-way
    /// operation; once it is disabled, it cannot be re-enabled again.
    ///
    /// # Note
    ///
    /// This is only available if [`Self::proxy`] has been enabled beforehand. Otherwise, it's a
    /// no-op.
    #[must_use]
    pub fn disable_proxy(mut self) -> Self {
        self.actions.push(Action::DisableProxy);
        self
    }

    /// Start the sandboxed process.
    pub async fn run(self) -> Result<SandboxOutput> {
        let fut = async {
            let mut cleanup_guard = CleanupGuard::new();

            let uuid = Uuid::new_v4();
            let container = format!("{}-{uuid}", Self::NAME_PREFIX);

            let mut cmd = Command::new("docker");
            cmd.arg("run")
                .arg("--name")
                .arg(&container)
                .arg("--detach")
                .arg("--rm")
                .arg("--cap-drop=ALL")
                .arg("--oom-score-adj=1000") // Make the container easily killable when OOM
                .arg("--security-opt=no-new-privileges");

            if let Some(platform) = &self.cfg.platform {
                cmd.arg("--platform").arg(platform);
            }
            if let Some(cpu) = self.cfg.limits.cpu {
                cmd.arg("--cpus").arg(cpu.to_string());
            }
            if let Some(mem) = self.cfg.limits.memory {
                let mem_arg = format!("{mem}b");
                cmd.arg("--memory").arg(&mem_arg);

                // Docker uses swap as an additional value; if `--memory` and `--memory-swap` are
                // equal, there is no swap
                cmd.arg("--memory-swap");
                match self.cfg.limits.swap {
                    // Configured `swap` value is the actual value (without `mem`). Add the values
                    // to account for what Docker expects.
                    Some(swap) => cmd.arg(format!("{}b", mem + swap)),
                    // Docker does not limit swap by default (host OS dependent). Set it to the same
                    // value as the memory argument to disable swap.
                    _ => cmd.arg(mem_arg),
                };
            }
            if let Some(pids) = self.cfg.limits.process {
                cmd.arg("--pids-limit").arg(pids.to_string());
            }
            if let Some(storage) = self.cfg.limits.storage {
                cmd.arg("--storage-opt").arg(format!("size={storage}b"));
            }

            let network = match self.cfg.network {
                Network::None => "none".to_owned(),
                Network::Proxy { allowed_domains } => {
                    // Both container and network name
                    let proxy_resource = format!("{}-proxy-{uuid}", Self::NAME_PREFIX);

                    // 1 address for the proxy container and 3 to Docker (internal)
                    const BUMP: u32 = 1 + 3;
                    const CIDR_MAX: u8 = 32;
                    let cidr = CIDR_MAX - (BUMP as f64).log2().ceil() as u8;
                    let subnet_addr = Self::get_resources(Resource::network())
                        .await?
                        .into_iter()
                        .map(|network| async move {
                            Command::new("docker")
                                .arg("network")
                                .arg("inspect")
                                .arg(network.name())
                                .arg("--format")
                                .arg("{{range .IPAM.Config}}{{.Subnet}}{{end}}")
                                .output_stdout()
                                .await
                        })
                        .collect::<JoinSet<_>>()
                        .join_all()
                        .await
                        .into_iter()
                        .collect::<Result<Vec<_>>>()?
                        .into_iter()
                        .map(|subnet| match subnet.split_once('/') {
                            Some((addr, _)) => addr.parse::<Ipv4Addr>().map_err(Into::into),
                            _ => Err(anyhow!("Invalid subnet: {subnet}")),
                        })
                        .collect::<Result<Vec<_>>>()?
                        .into_iter()
                        .max()
                        .and_then(|addr| addr.to_bits().checked_add(BUMP).map(Ipv4Addr::from))
                        .unwrap_or_else(|| Ipv4Addr::new(172, 42, 0, 0));
                    let subnet = format!("{subnet_addr}/{cidr}");
                    let ip = subnet_addr
                        .to_bits()
                        // `subnet_addr + 1` is the default gateway; take the next
                        .checked_add(2)
                        .map(Ipv4Addr::from)
                        .ok_or_else(|| anyhow!("Failed to create ip from subnet: {subnet_addr}"))?
                        .to_string();

                    // TODO: Make the proxy port dynamic
                    // Create the proxy network
                    Command::new("docker")
                        .arg("network")
                        .arg("create")
                        .arg("--driver=bridge")
                        .arg("--subnet")
                        .arg(&subnet)
                        .arg(&proxy_resource)
                        .run()
                        .await?;
                    cleanup_guard.network(&proxy_resource);

                    // Convert allowed domains to a `bash` array values
                    let allowed_domains = allowed_domains.into_iter().fold(
                        String::new(),
                        |mut acc, allowed_domain| {
                            acc.push('"');
                            acc.push_str(&allowed_domain);
                            acc.push('"');
                            acc.push(' ');
                            acc
                        },
                    );

                    // Quotas
                    let download_quota = proxy_quota(self.cfg.limits.download);
                    let upload_quota = proxy_quota(self.cfg.limits.upload);

                    // Logging (inside the proxy container)
                    let (access_log, cache_log) = if enabled_debug!() {
                        (
                            "stdio:/var/log/squid/access.log",
                            "stdio:/var/log/squid/cache.log",
                        )
                    } else {
                        ("none", "none")
                    };

                    // Create and start the proxy container
                    Command::new("docker")
                        .arg("run")
                        .arg("--rm")
                        .arg("--detach")
                        .arg("--name")
                        .arg(&proxy_resource)
                        .arg("--network")
                        .arg(&proxy_resource)
                        .arg("--ip")
                        .arg(ip)
                        .arg("--health-cmd")
                        // Check whether:
                        //
                        // - the proxy TCP port has been binded
                        // - only the required capabilities remain
                        .arg(dedent(
                            r#"
                            grep -q ':0C38' /proc/net/tcp && awk '
                            $1=="Uid:"     && $2=="13" && $3=="13" && $4=="0"  && $5=="13" { uid=1 }
                            $1=="Gid:"     && $2=="13" && $3=="13" && $4=="13" && $5=="13" { gid=1 }
                            $1=="CapInh:"  && $2=="0000000000000000" { inh=1 }
                            $1=="CapPrm:"  && $2=="00000000000000c0" { prm=1 }
                            $1=="CapEff:"  && $2=="0000000000000000" { eff=1 }
                            $1=="CapBnd:"  && $2=="00000000000000c0" { bnd=1 }
                            $1=="CapAmb:"  && $2=="0000000000000000" { amb=1 }
                            END { exit !(uid && gid && inh && prm && eff && bnd && amb) }
                            ' /proc/1/status
                            "#
                        ))
                        .arg("--health-interval=100ms")
                        .arg("--health-timeout=100ms")
                        .arg("--health-retries=10")
                        .arg("--cap-drop=ALL")
                        // Allow `ipconfig` changes
                        .arg("--cap-add=CAP_NET_ADMIN")
                        // Next 2 allow changing the user (`squid` does internally)
                        .arg("--cap-add=SETUID")
                        .arg("--cap-add=SETGID")
                        // Important: allow setting capabilities (to remove later)
                        .arg("--cap-add=SETPCAP")
                        .arg("--entrypoint=/bin/sh")
                        .arg(Self::proxy_image_name())
                        .arg("-c")
                        .arg(dedent(format!(
                            r#"
                            # Set sane flags
                            set -eu

                            # Drop all traffic by default
                            iptables -F
                            iptables -X
                            iptables -P INPUT DROP
                            iptables -P OUTPUT DROP
                            iptables -P FORWARD DROP

                            # Allow DNS queries to Docker
                            # Do not add `--dport 53` because Docker rewrites it to dynamic ports
                            iptables -A OUTPUT -d 127.0.0.11 -p udp -j ACCEPT
                            iptables -A OUTPUT -d 127.0.0.11 -p tcp -j ACCEPT

                            # Allow loopback (for proxy and DNS)
                            iptables -A INPUT -i lo -d 127.0.0.1/8 -p udp -j ACCEPT
                            iptables -A INPUT -i lo -d 127.0.0.1/8 -p tcp -j ACCEPT
                            iptables -A OUTPUT -o lo -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT

                            # Allow replies from the proxy
                            iptables -A INPUT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT

                            # Do not redirect the proxy's own outbound HTTPS connections
                            iptables -t nat -A OUTPUT -p tcp --dport 443 -m owner --uid-owner 13 -j RETURN

                            # Redirect the main container HTTPS to the proxy
                            iptables -t nat -A OUTPUT -p tcp --dport 443 -j REDIRECT --to-ports 3128

                            # Permit output to the proxy
                            iptables -A OUTPUT -d 127.0.0.1 -p tcp -m owner ! --uid-owner 13 --dport 3128 -j ACCEPT

                            # Permit the proxy itself to connect to origin HTTPS servers
                            iptables -A OUTPUT -p tcp -m owner --uid-owner 13 --dport 443 -j ACCEPT

                            # Disable IPv6 except loopback
                            ip6tables -F
                            ip6tables -X
                            ip6tables -P INPUT DROP
                            ip6tables -P OUTPUT DROP
                            ip6tables -P FORWARD DROP
                            # Loopback is required for `external_acl_type sni_dst` to work
                            ip6tables -A INPUT -i lo -s ::1/128 -d ::1/128 -p tcp -j ACCEPT
                            ip6tables -A INPUT  -i lo -s ::1/128 -d ::1/128 -p udp -j ACCEPT
                            ip6tables -A OUTPUT -o lo -s ::1/128 -d ::1/128 -p tcp -j ACCEPT
                            ip6tables -A OUTPUT -o lo -s ::1/128 -d ::1/128 -p udp -j ACCEPT

                            # Add quotas
                            nft -f - <<'QUOTAS'
                            table inet proxy_quota {{
                                quota download {{ over {download_quota} bytes; }}
                                quota upload {{ over {upload_quota} bytes; }}
                                define DOWNLOAD_MARK = 0x444f574e # ASCII "DOWN"

                                chain mark_https_connections {{
                                    type filter hook output priority mangle; policy accept;
                                    meta skuid 13 tcp dport 443 ct mark set $DOWNLOAD_MARK
                                }}

                                chain download_limit {{
                                    type filter hook input priority -1; policy accept;
                                    ct mark $DOWNLOAD_MARK tcp sport 443 quota name "download" drop
                                }}

                                chain upload_limit {{
                                    type filter hook output priority -1; policy accept;
                                    meta skuid 13 tcp dport 443 quota name "upload" drop
                                }}
                            }}
                            QUOTAS

                            # TODO: Make it work without custom certificates
                            openssl req \
                                -new \
                                -newkey rsa:2048 \
                                -nodes \
                                -x509 \
                                -days 3650 \
                                -subj "/CN=Playground Interception Service" \
                                -addext "basicConstraints=critical,CA:TRUE,pathlen:1" \
                                -addext "keyUsage=critical,keyCertSign,cRLSign" \
                                -addext "subjectKeyIdentifier=hash" \
                                -keyout /etc/squid/interception.pem \
                                -out /etc/squid/interception.crt \
                                > /dev/null 2>&1

                            # Create SNI and DST comparison check for `squid`
                            cat >/etc/squid/check-sni-dst-acl.sh <<'SH'
                            #!/usr/bin/env bash

                            exec 2>>/tmp/sni-acl-debug.log

                            ALLOWED_DOMAINS=({allowed_domains})

                            is_approved_domain() {{
                                local sni=$1
                                local domain

                                for domain in "${{ALLOWED_DOMAINS[@]}}"; do
                                    domain=${{domain#.}}
                                    domain=${{domain,,}}
                                    domain=${{domain%.}}
                                    if [[ "$sni" == "$domain" ]]; then
                                        return 0
                                    fi
                                done

                                return 1
                            }}

                            destination_matches_sni() {{
                                local sni=$1
                                local dst=$2
                                local dns_output
                                local resolved_ip

                                dns_output=$(mktemp /tmp/sni-dns.XXXXXX) || return 2

                                if ! getent ahostsv4 "$sni" >"$dns_output"; then
                                    rm -f "$dns_output"
                                    return 2
                                fi

                                while read -r resolved_ip _; do
                                    if [[ "$resolved_ip" == "$dst" ]]; then
                                        rm -f "$dns_output"
                                        return 0
                                    fi
                                done <"$dns_output"

                                rm -f "$dns_output"
                                return 1
                            }}

                            while IFS=' ' read -r sni dst rest; do
                                sni=${{sni,,}}
                                sni=${{sni%.}}

                                if [[ -z "$sni" || -z "$dst" ]]; then
                                    printf '%s\n' ERR
                                    continue
                                fi

                                if [[ ! "$sni" =~ ^[a-z0-9.-]+$ ]]; then
                                    printf '%s\n' ERR
                                    continue
                                fi

                                if [[ ! "$dst" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
                                    printf '%s\n' ERR
                                    continue
                                fi

                                if ! is_approved_domain "$sni"; then
                                    printf '%s\n' ERR
                                    continue
                                fi

                                destination_matches_sni "$sni" "$dst"
                                result=$?

                                # Not `BH` when the check fails: `squid` splices a connection
                                # whose check ends without an answer
                                case "$result" in
                                    0) printf '%s\n' OK ;;
                                    *) printf '%s\n' ERR ;;
                                esac
                            done
                            SH

                            chmod 755 /etc/squid/check-sni-dst-acl.sh

                            # Create `squid` configuration
                            cat >/etc/squid/squid.conf <<\CONF

                            # Enable verbose logging for `external_acl` and `helper`
                            debug_options 82,9 84,9

                            # ICMP pinger logs redundant errors
                            pinger_enable off

                            # Unused but required
                            http_port 127.0.0.0:3127

                            # Intercept HTTPS traffic
                            https_port 127.0.0.1:3128 intercept ssl-bump \
                                # The following 2 are unused but required
                                tls-cert=/etc/squid/interception.crt \
                                tls-key=/etc/squid/interception.pem \
                                generate-host-certificates=off

                            acl subnet src {subnet}

                            acl tls_step1 at_step SslBump1
                            acl tls_step2 at_step SslBump2

                            # TODO: Provide options to be more intentional
                            # TODO: Add tests
                            external_acl_type sni_dst \
                                # Next 2 disable caching
                                ttl=0 \
                                negative_ttl=0 \
                                %ssl::>sni %DST \
                                /etc/squid/check-sni-dst-acl.sh

                            acl sni_destination_ok external sni_dst

                            # Require allowed SNIs and DST during TLS
                            ssl_bump peek tls_step1
                            ssl_bump splice tls_step2 sni_destination_ok
                            ssl_bump terminate tls_step2

                            http_access allow subnet
                            http_access deny all

                            cache deny all
                            access_log {access_log}
                            cache_log {cache_log}
                            CONF

                            # Drop capabilities
                            exec setpriv \
                                --no-new-privs \
                                --bounding-set=-net_admin,-setpcap \
                                squid -N -f /etc/squid/squid.conf
                            "#
                        )))
                        .run()
                        .await?;
                    cleanup_guard.container(&proxy_resource);

                    // Wait until the proxy container is ready (networking doesn't work otherwise)
                    wait_until_healthy(&proxy_resource).await?;

                    format!("container:{proxy_resource}")
                }
            };

            let Some(user) = &self.cfg.user else {
                return Err(anyhow!("An unprivileged user is required"));
            };
            let Some(image) = &self.cfg.image else {
                return Err(anyhow!("Image is required"));
            };

            let sleep_timeout = match self.cfg.limits.timeout {
                Some(timeout) => format!("sleep {timeout}"),
                _ => "sleep infinity".to_owned(),
            };

            // Create and start the main container
            cmd.arg("--network")
                .arg(network)
                .arg("--user")
                .arg(user)
                .arg(image)
                .arg("sh")
                .arg("-c")
                .arg(sleep_timeout)
                .run()
                .await?;
            cleanup_guard.container(&container);

            let output_limit = self.cfg.output_limit.unwrap_or(DEFAULT_OUTPUT_LIMIT);
            let mut all_output = SandboxOutput::default();
            for action in &self.actions {
                debug!("Running action: {action:?}");
                match action {
                    Action::Run(cmd) => {
                        let cmd = cmd.as_std();
                        let mut exec = Command::new("docker");
                        exec.arg("exec").arg("--user").arg(user);
                        // `docker exec` passes the container only the variables given as `--env`
                        for (key, value) in cmd.get_envs() {
                            if let Some(value) = value {
                                let mut env = key.to_owned();
                                env.push("=");
                                env.push(value);
                                exec.arg("--env").arg(env);
                            }
                        }
                        let output = run_capped(
                            exec.arg(&container)
                                .arg(cmd.get_program())
                                .args(cmd.get_args()),
                            output_limit.saturating_sub(all_output.stdout.len()),
                            output_limit.saturating_sub(all_output.stderr.len()),
                        )
                        .await?;
                        all_output.status = output.status;
                        all_output.stderr.extend_from_slice(&output.stderr);
                        all_output.stdout.extend_from_slice(&output.stdout);
                        if !all_output.status.success() {
                            break;
                        }
                    }
                    Action::CopyIn(src, dst) => {
                        // `docker cp` does not set the current user as the owner, and the owner
                        // cannot be changed because `CAP_CHOWN` is removed (by `--cap-drop=ALL`).
                        // As a workaround, `docker cp` into a temp directory and then copy the
                        // files to the actual destination as the current user, which also
                        // resolves a relative `dst` against the image `WORKDIR`.
                        //
                        // TODO: Get temp dir from the container instead of hardcoding
                        let temp_dst = Path::new("/tmp").join(dst.strip_prefix("/").unwrap_or(dst));
                        Command::new("docker")
                            .arg("cp")
                            .arg(src.join("."))
                            .arg(format!("{container}:{}", temp_dst.display()))
                            .run()
                            .await?;
                        Command::new("docker")
                            .arg("exec")
                            .arg("--user")
                            .arg(user)
                            .arg(&container)
                            .arg("cp")
                            .arg("--recursive")
                            .arg(temp_dst.join("."))
                            .arg(dst)
                            .run()
                            .await?;
                    }
                    Action::Fetch(path, limit) => {
                        let output = run_capped(
                            Command::new("docker")
                                .arg("exec")
                                .arg("--user")
                                .arg(user)
                                .arg(&container)
                                .arg("/bin/sh")
                                .arg("-c")
                                .arg(FETCH_SCRIPT)
                                .arg("fetch")
                                .arg(path),
                            *limit,
                            FETCH_STDERR_LIMIT,
                        )
                        .await
                        .map_err(|e| anyhow!("Failed to fetch {path:?}: {e}"))?;
                        match output.status.code() {
                            Some(0) => {
                                all_output.files.insert(path.clone(), output.stdout);
                            }
                            Some(FETCH_ABSENT) => {}
                            _ => {
                                return Err(anyhow!("Failed to fetch {path:?}: {}", output.status))
                            }
                        }
                    }
                    Action::DisableProxy => {
                        if cleanup_guard.resources.len() != 3 {
                            return Err(anyhow!("Internal bug: unexpected number of resources"));
                        }

                        // Removing the proxy container and network disables all networking.
                        //
                        // Must cleanup in order: the container first, the network last.
                        cleanup_guard.resources.remove(1).cleanup().await?;
                        cleanup_guard.resources.remove(0).cleanup().await?;
                    }
                }
            }

            Ok(all_output)
        };

        // Wait for completion
        match self.cfg.limits.timeout {
            Some(to) => match timeout(Duration::from_secs(to), fut).await {
                Ok(res) => res,
                Err(_) => Err(anyhow!("Timed out")),
            },
            _ => fut.await,
        }
    }

    /// Get sandboxed image name.
    pub fn get_image_name(name: impl fmt::Display) -> String {
        format!("{}-{name}", Self::NAME_PREFIX)
    }

    /// Get the proxy image name, which the start-up image builds give `images/Dockerfile.proxy`.
    fn proxy_image_name() -> String {
        Self::get_image_name("proxy")
    }

    /// Remove all resources created by the sandbox process.
    ///
    /// Images are excluded.
    pub async fn cleanup() -> Result<()> {
        let (containers, networks) = try_join!(
            Self::get_resources(Resource::container()),
            Self::get_resources(Resource::network())
        )?;

        let cleanup = async |resources: Vec<Resource>| {
            resources
                .into_iter()
                .map(|resource| async { resource.cleanup().await })
                .collect::<JoinSet<_>>()
                .join_all()
                .await
                .into_iter()
                .collect::<Result<Vec<_>>>()
        };

        // Important: containers must be cleaned up before networks
        cleanup(containers).await?;
        cleanup(networks).await?;

        Ok(())
    }

    /// Get all resources for the given resource type.
    ///
    /// It may seem strange that this takes a [`Resource`]. This is done to avoid duplicating it
    /// with an enum that is almost identical.
    async fn get_resources(resource: Resource) -> Result<Vec<Resource>> {
        let mut cmd = Command::new("docker");
        match resource {
            Resource::Container(_) => cmd
                .arg("container")
                .arg("ls")
                .arg("--all")
                .arg("--format")
                .arg("{{.Names}}"),
            Resource::Network(_) => cmd
                .arg("network")
                .arg("ls")
                .arg("--format")
                .arg("{{.Name}}"),
        };
        Ok(cmd
            .output_stdout()
            .await?
            .lines()
            .filter(|name| name.starts_with(Self::NAME_PREFIX))
            .map(ToOwned::to_owned)
            .map(|name| match resource {
                Resource::Container(_) => Resource::Container(name),
                Resource::Network(_) => Resource::Network(name),
            })
            .collect())
    }
}

/// Sandbox configuration
#[derive(Debug, Default)]
struct Config {
    /// Image name
    image: Option<String>,
    /// Image user (unprivileged; no `root` or `sudo`)
    user: Option<String>,
    /// Image platform (compatibility via emulation)
    platform: Option<String>,
    /// Container network
    network: Network,
    /// Container limits
    limits: Limits,
    /// Most bytes read from `stdout`, and separately from `stderr`, over all commands
    output_limit: Option<usize>,
}

/// Script [`Sandbox::fetch`] runs in the container with the path as `$1`: print the file if it is a
/// regular file once links resolve, else exit with [`FETCH_ABSENT`].
///
/// The `-f` test is a convenience, not the bound: a process left in the container could swap the
/// file between the test and `cat`, so the byte limit and the sandbox timeout are what hold.
const FETCH_SCRIPT: &str = r#"[ -f "$1" ] || exit 3; exec /bin/cat -- "$1""#;

/// Exit code of [`FETCH_SCRIPT`] for a path that is missing or not a regular file
const FETCH_ABSENT: i32 = 3;

/// Most bytes read from the `stderr` of one fetch
const FETCH_STDERR_LIMIT: usize = 64 * 1024;

/// Default for [`Sandbox::output_limit`]
pub const DEFAULT_OUTPUT_LIMIT: usize = 1024 * 1024; // 1 MiB

/// Output of [`Sandbox::run`]
#[derive(Debug, Default)]
pub struct SandboxOutput {
    /// Exit status of the last command that ran
    pub status: ExitStatus,
    /// `stdout` of every command that ran, in order
    pub stdout: Vec<u8>,
    /// `stderr` of every command that ran, in order
    pub stderr: Vec<u8>,
    /// Bytes of each file [`Sandbox::fetch`] found, by the path it was given
    pub files: HashMap<PathBuf, Vec<u8>>,
}

/// Sandbox network
#[derive(Debug, Default)]
enum Network {
    /// No networking in the container (default, unlike Docker)
    #[default]
    None,
    // TODO: Custom DNS
    /// Proxy connection using a custom network
    Proxy { allowed_domains: Vec<String> },
}

/// Sandbox limits
#[derive(Copy, Clone, Debug, Default)]
pub struct Limits {
    /// Timeout limit
    pub timeout: Option<u64>,
    /// CPU (cores) limit
    pub cpu: Option<usize>,
    /// Memory limit (in bytes)
    pub memory: Option<usize>,
    /// Swap limit (in bytes)
    pub swap: Option<usize>,
    /// Process (PIDs) limit
    pub process: Option<usize>,
    /// Storage limit
    pub storage: Option<usize>,
    /// Proxy network download limit (total quota in bytes)
    pub download: Option<usize>,
    /// Proxy network upload limit (total quota in bytes)
    pub upload: Option<usize>,
}

/// Sandbox action
#[derive(Debug)]
enum Action<'a> {
    /// Run a command
    Run(&'a Command),
    /// Copy a host directory's contents into a container directory
    CopyIn(PathBuf, PathBuf),
    /// Read a container file by name, with a byte limit
    Fetch(PathBuf, usize),
    /// Disable the proxy
    DisableProxy,
}

/// A guard to cleanup sandbox resources.
///
/// Resources are cleaned in reverse order once the value is dropped.
#[derive(Debug, Default)]
struct CleanupGuard {
    /// Sandbox resources to clean
    resources: Vec<Resource>,
}

impl CleanupGuard {
    /// Create a new clean guard.
    fn new() -> Self {
        Self::default()
    }

    /// Add a container to be cleaned up later.
    fn container(&mut self, name: impl ToString) {
        self.resources.push(Resource::Container(name.to_string()))
    }

    /// Add a network to be cleaned up later.
    fn network(&mut self, name: impl ToString) {
        self.resources.push(Resource::Network(name.to_string()))
    }
}

impl Drop for CleanupGuard {
    fn drop(&mut self) {
        let resources = mem::take(&mut self.resources);
        if !resources.is_empty() && cleanup_service().send(resources).is_err() {
            warn!("Sandbox cleanup failed: the cleanup thread is not running")
        }
    }
}

/// The queue of the thread that cleans sandbox resources in the background.
///
/// The thread runs a runtime of its own, so a cleanup does not depend on the runtime of the code
/// that dropped the guard, which can end first, as each test's runtime does. Each guard's resources
/// are cleaned in a task of their own, in reverse order, so one slow cleanup does not hold up the
/// others.
fn cleanup_service() -> &'static mpsc::UnboundedSender<Vec<Resource>> {
    static SERVICE: OnceLock<mpsc::UnboundedSender<Vec<Resource>>> = OnceLock::new();
    SERVICE.get_or_init(|| {
        let (tx, mut rx) = mpsc::unbounded_channel::<Vec<Resource>>();
        let started = std::thread::Builder::new()
            .name("sandbox-cleanup".to_owned())
            .spawn(move || {
                let runtime = match tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                {
                    Ok(runtime) => runtime,
                    Err(e) => {
                        warn!("Sandbox cleanup thread failed to start: {e}");
                        return;
                    }
                };
                runtime.block_on(async move {
                    while let Some(mut resources) = rx.recv().await {
                        spawn(async move {
                            while let Some(resource) = resources.pop() {
                                if let Err(e) = resource.cleanup().await {
                                    warn!("Sandbox cleanup failed: {e}")
                                }
                            }
                        });
                    }
                });
            });
        if let Err(e) = started {
            warn!("Sandbox cleanup thread failed to start: {e}");
        }
        tx
    })
}

/// Sandbox resource type
#[derive(Debug)]
enum Resource {
    /// Docker container
    Container(String),
    /// Docker network
    Network(String),
}

impl Resource {
    /// A value to indicate container resources.
    fn container() -> Self {
        Self::Container(String::default())
    }

    /// A value to indicate network resources.
    fn network() -> Self {
        Self::Network(String::default())
    }

    /// Name of the resource.
    fn name(&self) -> &str {
        match self {
            Self::Container(name) => name,
            Self::Network(name) => name,
        }
    }

    /// Cleanup the resource.
    async fn cleanup(self) -> Result<()> {
        debug!("Cleaning up: {:?}", self);
        match self {
            Self::Container(name) => {
                Command::new("docker")
                    .arg("rm")
                    // `--force` to make it not error if the container does not exist
                    .arg("--force")
                    .arg(name)
                    .run()
                    .await
            }
            Self::Network(name) => {
                Command::new("docker")
                    .arg("network")
                    .arg("rm")
                    // `--force` to make it not error if the network does not exist
                    .arg("--force")
                    .arg(name)
                    .run()
                    .await
            }
        }
    }
}

/// Output of [`run_capped`]
#[derive(Debug)]
struct Capped {
    status: ExitStatus,
    stdout: Vec<u8>,
    stderr: Vec<u8>,
}

/// Run `cmd` and read its `stdout` and `stderr` at once, each up to its limit.
///
/// The first stream past its limit stops the process and returns an error, so neither stream is
/// held in memory past its limit, unlike [`Command::output`].
async fn run_capped(cmd: &mut Command, stdout_limit: usize, stderr_limit: usize) -> Result<Capped> {
    debug!("Running: {cmd:?}");
    let mut child = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| anyhow!("Failed to take stdout"))?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| anyhow!("Failed to take stderr"))?;

    async fn read_capped(pipe: impl AsyncRead + Unpin, limit: usize) -> Result<Vec<u8>> {
        let mut bytes = Vec::new();
        pipe.take(limit as u64 + 1).read_to_end(&mut bytes).await?;
        if bytes.len() > limit {
            return Err(anyhow!("Exceeded maximum output length of {limit} bytes"));
        }
        Ok(bytes)
    }

    match try_join!(
        read_capped(stdout, stdout_limit),
        read_capped(stderr, stderr_limit)
    ) {
        Ok((stdout, stderr)) => Ok(Capped {
            status: child.wait().await?,
            stdout,
            stderr,
        }),
        Err(e) => {
            // Stop the writer rather than wait for it to finish
            let _ = child.start_kill();
            let _ = child.wait().await;
            Err(e)
        }
    }
}

/// The bytes the proxy's `nft` quota allows for a download or upload limit, or for no limit.
///
/// The kernel refuses a quota over `i64::MAX` bytes with `EOVERFLOW` (`nft_quota_do_init` in
/// `net/netfilter/nft_quota.c`), which stops the proxy at start-up, so no limit and a larger
/// limit both get `i64::MAX`.
fn proxy_quota(limit: Option<usize>) -> u64 {
    const KERNEL_MAX: u64 = i64::MAX as u64;
    limit.map_or(KERNEL_MAX, |limit| (limit as u64).min(KERNEL_MAX))
}

/// Wait until the Docker resource is "healthy".
///
/// An error is returned if the container becomes "unhealthy".
///
/// This requires `--health-cmd` during container creation.
async fn wait_until_healthy(resource: &str) -> Result<()> {
    loop {
        let status = Command::new("docker")
            .arg("inspect")
            .arg("--format")
            .arg("{{.State.Health.Status}}")
            .arg(resource)
            .output_stdout()
            .await?;
        match status.as_str() {
            "healthy" => return Ok(()),
            "unhealthy" => {
                if enabled_debug!() {
                    let logs = Command::new("docker")
                        .arg("logs")
                        .arg("--timestamps")
                        .arg("--tail")
                        .arg("all")
                        .arg(resource)
                        .output_stdout()
                        .await?;
                    debug!(resource, logs);
                }

                return Err(anyhow!("Container became unhealthy"));
            }
            _ => sleep(Duration::from_millis(100)).await,
        }
    }
}

#[cfg(test)]
mod tests {
    use std::time::Instant;

    use super::*;

    /// Image the sandbox tests run in: the start-up image builds make it from
    /// `images/Dockerfile.bundle`. Tests that need it are `#[ignore]`, so `cargo test` runs
    /// without Docker; run them with `cargo test --all-features -- --ignored` once the images
    /// are built, as CI's `Test server sandbox` job does.
    fn test_image() -> String {
        Sandbox::get_image_name("bundle")
    }

    #[test]
    fn proxy_quota_stays_within_what_the_kernel_accepts() {
        const KERNEL_MAX: u64 = i64::MAX as u64;
        assert_eq!(proxy_quota(None), KERNEL_MAX);
        assert_eq!(proxy_quota(Some(usize::MAX)), KERNEL_MAX);
        assert_eq!(proxy_quota(Some(128 * 1024 * 1024)), 128 * 1024 * 1024);
    }

    #[tokio::test]
    async fn run_capped_returns_output_within_the_limits() {
        let output = run_capped(
            Command::new("sh").args(["-c", "echo out; echo err >&2"]),
            1024,
            1024,
        )
        .await
        .unwrap();
        assert!(output.status.success());
        assert_eq!(output.stdout, b"out\n");
        assert_eq!(output.stderr, b"err\n");
    }

    #[tokio::test]
    async fn run_capped_stops_a_flood_at_the_limit() {
        let started = Instant::now();
        let result = timeout(
            Duration::from_secs(5),
            run_capped(&mut Command::new("yes"), 64 * 1024, 64 * 1024),
        )
        .await
        .expect("run_capped kept reading past the limit");
        let error = result.unwrap_err();
        assert!(
            error.to_string().contains("Exceeded maximum output length"),
            "{error}"
        );
        assert!(started.elapsed() < Duration::from_secs(5));
    }

    #[tokio::test]
    #[ignore = "needs Docker and the sandbox images"]
    async fn command_output_is_capped_in_the_container() {
        let flood = Command::new("yes");
        let result = timeout(
            Duration::from_secs(30),
            Sandbox::new()
                .image(test_image())
                .user("solpg")
                .timeout_limit(60)
                .output_limit(64 * 1024)
                .command(&flood)
                .run(),
        )
        .await
        .expect("the sandbox kept reading past the limit");
        let error = result.unwrap_err();
        assert!(
            error.to_string().contains("Exceeded maximum output length"),
            "{error}"
        );
    }

    /// A `sh -c` command for the container.
    fn sh(script: &str) -> Command {
        let mut cmd = Command::new("sh");
        cmd.arg("-c").arg(script);
        cmd
    }

    /// A sandbox on [`test_image`] that removes itself within a minute if a test leaves it.
    fn test_sandbox<'a>() -> Sandbox<'a> {
        Sandbox::new()
            .image(test_image())
            .user("solpg")
            .timeout_limit(60)
    }

    #[tokio::test]
    #[ignore = "needs Docker and the sandbox images"]
    async fn fetch_reads_a_file_from_the_container() {
        let write = sh("mkdir -p out && printf hello > out/a.txt");
        let output = test_sandbox()
            .command(&write)
            .fetch("out/a.txt", 1024)
            .run()
            .await
            .unwrap();
        assert_eq!(output.files[Path::new("out/a.txt")], b"hello");
    }

    #[tokio::test]
    #[ignore = "needs Docker and the sandbox images"]
    async fn fetch_reports_a_missing_file_as_absent() {
        let output = test_sandbox()
            .fetch("out/missing", 1024)
            .run()
            .await
            .unwrap();
        assert!(output.files.is_empty());
    }

    #[tokio::test]
    #[ignore = "needs Docker and the sandbox images"]
    async fn fetch_resolves_symlinks_inside_the_container() {
        // The same absolute path on both sides: the container's file is what a link may give
        let id = Uuid::new_v4();
        let shared = format!("/tmp/solpg-canary-{id}");
        let host_only = format!("/tmp/solpg-host-only-{id}");
        std::fs::write(&shared, b"host").unwrap();
        std::fs::write(&host_only, b"host").unwrap();

        let plant = sh(&format!(
            "mkdir -p out && printf container > {shared} \
             && ln -s {shared} out/link && ln -s {host_only} out/dangling"
        ));
        let result = test_sandbox()
            .command(&plant)
            .fetch("out/link", 1024)
            .fetch("out/dangling", 1024)
            .run()
            .await;
        let host_canary = std::fs::read(&shared).unwrap();
        let _ = std::fs::remove_file(&shared);
        let _ = std::fs::remove_file(&host_only);

        let output = result.unwrap();
        assert_eq!(output.files[Path::new("out/link")], b"container");
        assert!(!output.files.contains_key(Path::new("out/dangling")));
        assert_eq!(host_canary, b"host");
    }

    #[tokio::test]
    #[ignore = "needs Docker and the sandbox images"]
    async fn fetch_refuses_devices_and_fifos() {
        let plant = sh("mkdir -p out && ln -s /dev/zero out/zero && mkfifo out/fifo");
        let output = timeout(
            Duration::from_secs(30),
            test_sandbox()
                .command(&plant)
                .fetch("out/zero", 1024)
                .fetch("out/fifo", 1024)
                .run(),
        )
        .await
        .expect("fetch blocked on a device or a FIFO")
        .unwrap();
        assert!(output.files.is_empty(), "{:?}", output.files.keys());
    }

    #[tokio::test]
    #[ignore = "needs Docker and the sandbox images"]
    async fn fetch_refuses_a_file_over_the_limit() {
        let write = sh("mkdir -p out && head -c 2000 /dev/zero > out/big");
        let error = test_sandbox()
            .command(&write)
            .fetch("out/big", 1000)
            .run()
            .await
            .unwrap_err();
        assert!(
            error.to_string().contains("Exceeded maximum output length"),
            "{error}"
        );
    }

    #[test]
    #[ignore = "needs Docker and the sandbox images"]
    fn a_run_has_its_container_removed_after_an_earlier_runtime_ended() {
        // An earlier run in a runtime that ends right after it, as each test's runtime does
        tokio::runtime::Runtime::new()
            .unwrap()
            .block_on(test_sandbox().command(&sh("true")).run())
            .unwrap();

        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let output = test_sandbox()
                .command(&sh("cat /etc/hostname"))
                .run()
                .await
                .unwrap();
            // Docker sets a container's host name to its short ID
            let id = String::from_utf8(output.stdout).unwrap().trim().to_owned();
            // Well before the container's own 60-second timeout would remove it
            let removed = timeout(Duration::from_secs(20), async {
                loop {
                    let inspect = Command::new("docker")
                        .arg("container")
                        .arg("inspect")
                        .arg(&id)
                        .output()
                        .await
                        .unwrap();
                    if !inspect.status.success() {
                        break;
                    }
                    tokio::time::sleep(Duration::from_millis(200)).await;
                }
            })
            .await;
            assert!(removed.is_ok(), "container {id} is still there");
        });
    }

    #[tokio::test]
    #[ignore = "needs Docker and the sandbox images"]
    async fn copy_in_copies_a_host_directory_into_the_container() {
        let dir = std::env::temp_dir().join(format!("solpg-copy-in-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("f.txt"), b"copied").unwrap();
        let result = test_sandbox()
            .copy_in(&dir, "in")
            .fetch("in/f.txt", 1024)
            .run()
            .await;
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(result.unwrap().files[Path::new("in/f.txt")], b"copied");
    }

    #[tokio::test]
    #[ignore = "needs Docker, the sandbox images and the network"]
    async fn proxy_allows_only_the_registry_domains() {
        // `curl -w` prints the HTTP status, or `000` when no response arrives. The last probe
        // sends a registry domain to github.com's address, which answers it with a redirect
        // when nothing stops it; `-k` accepts github.com's certificate for that domain.
        let probe = sh(
            "for url in https://registry.npmjs.org/ https://github.com/; do \
             curl -s -o /dev/null -m 20 -w \"$url %{http_code}\\n\" \"$url\"; done; \
             curl -sk -o /dev/null -m 20 -w \"at github.com %{http_code}\\n\" \
             --connect-to registry.npmjs.org:443:github.com:443 https://registry.npmjs.org/; \
             true",
        );
        let output = test_sandbox()
            .proxy(crate::package::REGISTRY_DOMAINS)
            .command(&probe)
            .run()
            .await
            .unwrap();
        let stdout = String::from_utf8(output.stdout).unwrap();
        assert!(
            stdout.contains("https://registry.npmjs.org/ 200"),
            "{stdout}"
        );
        assert!(stdout.contains("https://github.com/ 000"), "{stdout}");
        assert!(stdout.contains("at github.com 000"), "{stdout}");
    }
}
