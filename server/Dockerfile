# Default non-root user
ARG USER=solpg

################# BASE RUST INSTALLATION TO USE IN OTHER STEPS #################
FROM ubuntu:24.04 AS rust

ARG USER=solpg
ARG DEBIAN_FRONTEND="noninteractive"

# Install build deps
RUN apt-get update -qq && apt-get upgrade -qq && apt-get install -qq \
    build-essential bzip2 curl pkg-config libssl-dev libudev-dev

# Create a non-root user
RUN useradd -m -u 1001 -s /bin/bash ${USER}
USER ${USER}
ENV HOME="/home/${USER}"

# The tools this image fetches by URL (rustup-init, the Agave release, and the
# platform tools and Criterion the Solana SDK needs) are pinned to a version
# and checked against a SHA-256 before use; a mismatch fails the build. To bump
# one, change its version and take the new checksum from the publisher (rustup
# publishes rustup-init.sha256 next to the binary; GitHub lists most release
# assets' sha256 digest; Criterion's, which has none, was taken from the
# download). Not
# covered here: the apt packages and the toolchains rustup installs, which
# their own tools verify against their indexes. The image is x86_64 only:
# Agave publishes no other Linux build.
ARG RUSTUP_VERSION="1.29.3"
ARG RUSTUP_SHA256="b1c8cb14e30889e7e2999e6b69e62d9e9b9ffc0f4df8180564d306d9680e6c55"

# Install Rust
RUN test "$(uname -m)" = x86_64 || { echo "server image is x86_64 only, got $(uname -m)" >&2; exit 1; }
RUN curl --proto '=https' --tlsv1.2 -sSfLo /tmp/rustup-init \
      "https://static.rust-lang.org/rustup/archive/${RUSTUP_VERSION}/x86_64-unknown-linux-gnu/rustup-init" \
    && echo "${RUSTUP_SHA256}  /tmp/rustup-init" | sha256sum -c - \
    && chmod +x /tmp/rustup-init \
    && /tmp/rustup-init -y \
    && rm /tmp/rustup-init
ENV PATH="${HOME}/.cargo/bin:${PATH}"

############################## BUILD SERVER BINARY #############################
FROM rust AS build

ARG USER=solpg

# Cloud Build's legacy builder creates WORKDIR as root even under USER
USER root
RUN mkdir /build && chown ${USER}:${USER} /build
USER ${USER}
WORKDIR /build

# Cache toolchain
COPY rust-toolchain.toml .
RUN cargo --version

# Cache deps
# Trailing slash required: Cloud Build's legacy builder rejects multi-source COPY into "."
COPY Cargo.* ./
RUN mkdir src
RUN echo "fn main() {}" > src/main.rs
RUN cargo build --release --locked

# Actual build
COPY src src
# It doesn't rebuild without removing the crate fingerprint for some reason
RUN rm -rf target/release/.fingerprint/solpg-server-*
RUN cargo build --release --locked

########################## SOLANA AND PLATFORM TOOLS ##########################
FROM rust AS tools

ARG USER=solpg
ARG SOLANA_VERSION="3.1.10"
ARG SOLANA_SHA256="a7205ff29bcf0f7199740225ecae2b85a28ea9668892d5ec21bd9749882984a1"
# The SDK's first build would otherwise download these two unchecked. It takes
# each from ~/.cache/solana/<version>/<name> when present, so they are placed
# there. Criterion's version must be the one that Solana version's SDK names
# (platform-tools-sdk/sbf/scripts/install.sh). The platform tools are newer
# than the SDK's default, v1.52, which ships no `sbpfv3-solana-solana` sysroot
# (prebuilt core/std; v1.53 is the first release with one, and v1.55 fixes v3
# relocations: https://github.com/anza-xyz/platform-tools/releases/tag/v1.55).
# v1.58, the default of Anza's standalone `cargo-build-sbf` 4.6, also fixes a
# floating-point comparison miscompile
# (https://github.com/anza-xyz/platform-tools/releases/tag/v1.58).
# So every `cargo-build-sbf` passes `--tools-version`: the ones below, and
# `program::build`, which reads the `PLATFORM_TOOLS_VERSION` this stage sets in
# the environment (a test there checks the two agree). Drop the pin once the
# SDK's default ships a v3 sysroot. The final stage fails the build if the SDK
# fetched anything else.
ARG PLATFORM_TOOLS_VERSION="v1.58"
ARG PLATFORM_TOOLS_SHA256="7b82eb420b5aebd1e5590db0ae25c523eca06724d4238ae02139690535636c37"
ARG CRITERION_VERSION="v2.3.3"
ARG CRITERION_SHA256="ee7f92d7268563848aa3ae90bbf5df86604b8d0fb0e4942b0ecfbf6201596550"

# Install Solana, in the layout of Agave's installer
RUN curl --proto '=https' --tlsv1.2 -sSfLo /tmp/solana-release.tar.bz2 \
      "https://github.com/anza-xyz/agave/releases/download/v${SOLANA_VERSION}/solana-release-x86_64-unknown-linux-gnu.tar.bz2" \
    && echo "${SOLANA_SHA256}  /tmp/solana-release.tar.bz2" | sha256sum -c - \
    && mkdir -p "${HOME}/.local/share/solana/install/releases/${SOLANA_VERSION}" \
    && tar -xjf /tmp/solana-release.tar.bz2 -C "${HOME}/.local/share/solana/install/releases/${SOLANA_VERSION}" \
    && ln -s "${HOME}/.local/share/solana/install/releases/${SOLANA_VERSION}/solana-release" \
      "${HOME}/.local/share/solana/install/active_release" \
    && rm /tmp/solana-release.tar.bz2
ENV PATH="${HOME}/.local/share/solana/install/active_release/bin:${PATH}"

# Install the platform tools and Criterion where the SDK looks before downloading
RUN curl --proto '=https' --tlsv1.2 -sSfLo /tmp/platform-tools.tar.bz2 \
      "https://github.com/anza-xyz/platform-tools/releases/download/${PLATFORM_TOOLS_VERSION}/platform-tools-linux-x86_64.tar.bz2" \
    && echo "${PLATFORM_TOOLS_SHA256}  /tmp/platform-tools.tar.bz2" | sha256sum -c - \
    && mkdir -p "${HOME}/.cache/solana/${PLATFORM_TOOLS_VERSION}/platform-tools" \
    && tar -xjf /tmp/platform-tools.tar.bz2 -C "${HOME}/.cache/solana/${PLATFORM_TOOLS_VERSION}/platform-tools" \
    && rm /tmp/platform-tools.tar.bz2
RUN curl --proto '=https' --tlsv1.2 -sSfLo /tmp/criterion.tar.bz2 \
      "https://github.com/Snaipe/Criterion/releases/download/${CRITERION_VERSION}/criterion-${CRITERION_VERSION}-linux-x86_64.tar.bz2" \
    && echo "${CRITERION_SHA256}  /tmp/criterion.tar.bz2" | sha256sum -c - \
    && mkdir -p "${HOME}/.cache/solana/${CRITERION_VERSION}/criterion" \
    && tar --strip-components 1 -xjf /tmp/criterion.tar.bz2 -C "${HOME}/.cache/solana/${CRITERION_VERSION}/criterion" \
    && rm /tmp/criterion.tar.bz2
# `cargo-build-sbf` strips each program with the SDK's `scripts/strip.sh`, which
# runs `scripts/install.sh`. That script installs the SDK's default platform
# tools, unchecked, and relinks rustup's sbpf toolchain to them, unless
# `dependencies/platform-tools-<default>.md` and `dependencies/platform-tools`
# exist. Mark the default installed, with the link at the pinned tools, which
# `cargo-build-sbf --tools-version` keeps pointing there. A SOLANA_VERSION bump
# re-checks that `install.sh` still skips on these two names.
RUN sdk="${HOME}/.local/share/solana/install/active_release/bin/platform-tools-sdk/sbf" \
    && default="$(sed -n 's/^tools_version=//p' "${sdk}/scripts/install.sh")" \
    && test -n "${default}" \
    && mkdir -p "${sdk}/dependencies" \
    && ln -s "${HOME}/.cache/solana/${PLATFORM_TOOLS_VERSION}/platform-tools" "${sdk}/dependencies/platform-tools" \
    && touch "${sdk}/dependencies/platform-tools-${default}.md"
ENV PLATFORM_TOOLS_VERSION="${PLATFORM_TOOLS_VERSION}" CRITERION_VERSION="${CRITERION_VERSION}"

################################# START SERVER #################################
FROM tools

ARG USER=solpg

# Set the workdir
WORKDIR /home/${USER}

# Each build slot runs its builds as a user of its own, ${BUILD_USER}-<slot>, so a program compiled
# here cannot read the server's environment (PG_API_KEYS) through /proc, the server binary, nor the
# programs built in other slots. File permissions alone keep them apart: App Engine's kernel has no
# Landlock. The server reaches those users only through the root-owned wrappers sudo lets it run
# (build-user/): one builds, one checks at start what a build can read, one kills a build at its time
# limit. A slot's folder belongs to its user's group, which the server is in; the group ${BUILD_USER}
# holds the slots' users alone, and lets them into the home for the toolchain.
# Match BUILD_SLOTS to `PG_BUILD_CONCURRENCY` in `app.yaml`: the server does not start with more.
ARG BUILD_SLOTS=10
ARG BUILD_USER=solpg-build
USER root
RUN apt-get update -qq && apt-get install -qq sudo procps && rm -rf /var/lib/apt/lists/*
COPY build-user /tmp/build-user
RUN groupadd -g 1002 "${BUILD_USER}" \
    && for id in $(seq 0 $((BUILD_SLOTS - 1))); do \
      useradd -M -d "/home/${USER}" -u $((1100 + id)) -U -G "${BUILD_USER}" -s /usr/sbin/nologin "${BUILD_USER}-$id" \
      && usermod -a -G "${BUILD_USER}-$id" "${USER}" \
      || exit 1; \
    done \
    && test -x /usr/bin/sudo && test -x /usr/bin/kill && test -x /usr/bin/pgrep && test -x /usr/bin/setpriv \
    && mkdir -p /usr/local/libexec/solpg \
    && sed -e "s|@HOME@|/home/${USER}|" -e "s|@PATH@|${PATH}|" /tmp/build-user/build-sbf \
      > /usr/local/libexec/solpg/build-sbf \
    && sed -e "s|@HOME@|/home/${USER}|" /tmp/build-user/check-access \
      > /usr/local/libexec/solpg/check-access \
    && cp /tmp/build-user/kill-build /usr/local/libexec/solpg/kill-build \
    && chmod 755 /usr/local/libexec/solpg/* \
    && sed -e "s|@USER@|${USER}|g" -e "s|@BUILD_USER@|${BUILD_USER}|g" /tmp/build-user/sudoers \
      > /etc/sudoers.d/solpg-build \
    && chmod 440 /etc/sudoers.d/solpg-build \
    && visudo -cf /etc/sudoers.d/solpg-build \
    && rm -r /tmp/build-user
USER ${USER}
ENV PG_BUILD_USER=${BUILD_USER}

# Copy programs dir and build the default program
COPY --chown=${USER}:${USER} programs programs
# Cloud Build's legacy builder strips the owner write bit from context files, which `cp` would keep
RUN chmod -R u+w programs
# Devnet, testnet and mainnet-beta refuse to deploy sBPF v0-v2 programs
# (SIMD-0500). The same `--arch` and `--tools-version` as `program::build`:
# each slot copies this target.
RUN cargo-build-sbf --arch v3 --tools-version "${PLATFORM_TOOLS_VERSION}" \
      --manifest-path programs/Cargo.toml -- --locked

# Warm every build slot, so a fresh instance's first builds do not compile all dependencies.
# A slot `programs/<id>` holds the program at `src` and builds into its own `target`. Its builds only
# read the slot itself, with the manifest and the lock, and write `target`, `tmp` and `out`. The
# set-group-ID bit gives what the server writes there to the slot's group.
# A source can have the linker write any file its build may (`--Map`), so in `target` builds add files
# but change none of the image's: those are read-only, in sticky folders. That takes out what a build
# must write itself, the program's output, `[lib]solpg` before nothing, a `.` or a `-`, and cargo's locks.
RUN for id in $(seq 0 $((BUILD_SLOTS - 1))); do \
      mkdir -p programs/$id/tmp programs/$id/out \
      && cp programs/Cargo.lock programs/$id/ \
      && sed 's|"default/|"|' programs/Cargo.toml > programs/$id/Cargo.toml \
      && cp -r programs/default/src programs/$id/src \
      && cp -a programs/target programs/$id/target \
      && cargo-build-sbf --arch v3 --tools-version "${PLATFORM_TOOLS_VERSION}" \
        --manifest-path programs/$id/Cargo.toml --offline -- --locked \
      && find programs/$id/target -mindepth 2 -maxdepth 4 -not -path '*/deploy/*' \
        \( -name solpg -o -name 'solpg[.-]*' -o -name libsolpg -o -name 'libsolpg[.-]*' -o -name .cargo-lock \) \
        -prune -exec rm -r {} + \
      && chgrp -R "${BUILD_USER}-$id" programs/$id \
      && chmod -R g+rX,g-w programs/$id/target \
      && find programs/$id/target -type d -exec chmod g+w,+t {} + \
      && chmod g+rwx programs/$id/tmp programs/$id/out \
      && chmod 2750 programs/$id \
      && chmod 640 programs/$id/Cargo.toml programs/$id/Cargo.lock \
      || exit 1; \
    done

# Check what every build above left: the ELF header's e_flags (offset 48) holds
# the sBPF version, and only the pinned tools are in the SDK's cache
RUN for so in programs/target/deploy/solpg.so programs/*/target/deploy/solpg.so; do \
      test -f "$so" || { echo "no program binary at $so" >&2; exit 1; }; \
      test "$(od -An -tu4 -j48 -N4 "$so" | tr -d ' ')" = 3 \
        || { echo "$so is not sBPF v3" >&2; exit 1; }; \
    done
RUN test "$(ls "${HOME}/.cache/solana")" = "$(printf '%s\n' "${PLATFORM_TOOLS_VERSION}" "${CRITERION_VERSION}" | sort)" \
    || { echo "the Solana SDK fetched tools other than the pinned ones:" >&2; ls "${HOME}/.cache/solana" >&2; exit 1; }

# The build users pass through the home and programs/ without listing them, and take cargo's locks in
# CARGO_HOME. The rest of the toolchain they only read, all of it: a crate may ship files only their
# owner can read, which would fail a build that compiles its dependencies. The server closes the rest
# of the home at start (isolation.rs)
USER root
RUN chgrp "${BUILD_USER}" "${HOME}" programs \
    && chmod 710 "${HOME}" programs \
    && chmod 644 programs/Cargo.toml programs/Cargo.lock \
    && chmod -R o+rX "${HOME}/.cargo/registry" \
    && find "${HOME}/.cargo" -maxdepth 1 -type f -name '.*' -exec chgrp "${BUILD_USER}" {} + -exec chmod g+w {} +
USER ${USER}
# The build users run the toolchain through sudo: a broken wrapper or rule fails here
RUN sudo -n -u "${BUILD_USER}-0" -- /usr/local/libexec/solpg/build-sbf 0 --version

# Start server
COPY --from=build /build/target/release/solpg-server .
# Restrict the server binary to its owner, so a build cannot read it.
RUN chmod 700 solpg-server
EXPOSE 8080
CMD ["./solpg-server"]
