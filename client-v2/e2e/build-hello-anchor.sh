#!/usr/bin/env bash
# Writes hello-anchor-world.so and hello-anchor-name.so, Hello Anchor's two `hello`s as the stable build server builds them (Anchor 1.1.2), for `routeBuildServer` (fakes/build-server.ts).
# Usage: bash build-hello-anchor.sh   (needs cargo-build-sbf; BUILD_DIR=<path> for the scratch folder, TOOLS=<platform-tools version>)
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
TEMPLATE="$HERE/../../server/templates/anchor-1.1.2"
# The server's PLATFORM_TOOLS_VERSION (server/Dockerfile)
TOOLS="${TOOLS:-v1.52}"
# `BUILT_PROGRAM_ID` in fakes/build-server.ts, the key of `Keypair.fromSeed` over 32 bytes of 0x48
PROGRAM_ID=FLCbA5rPHLmgEeQSg1CiewVizRGw6Gy5MXc1m17HyxUG
mkdir -p "${BUILD_DIR:-$HOME/.cache/solana-playground}"
WORK="$(mktemp -d "${BUILD_DIR:-$HOME/.cache/solana-playground}/hello-anchor.XXXX")"
trap 'rm -rf "$WORK"' EXIT

cp -R "$TEMPLATE/Cargo.toml" "$TEMPLATE/Cargo.lock" "$TEMPLATE/programs" "$WORK/"

build() {
  local signature="$1" body="$2" out="$3"
  cat >"$WORK/programs/program/src/lib.rs" <<EOF
use anchor_lang::prelude::*;

declare_id!("$PROGRAM_ID");

#[program]
mod hello_anchor {
    use super::*;

    pub fn hello($signature) -> Result<()> {
        $body
        Ok(())
    }
}

#[derive(Accounts)]
pub struct Hello {}
EOF
  cargo-build-sbf --tools-version "$TOOLS" --manifest-path "$WORK/programs/program/Cargo.toml" -- --locked
  cp "$WORK/target/deploy/program.so" "$HERE/$out"
}

build "_ctx: Context<Hello>" 'msg!("Hello, World!");' hello-anchor-world.so
build "_ctx: Context<Hello>, name: String" 'msg!("Hello, {}!", name);' hello-anchor-name.so
