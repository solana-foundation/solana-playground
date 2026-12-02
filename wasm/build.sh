#!/usr/bin/env bash

# Build package(s)

# Exit on any failure
set -e

help() {
    echo "Usage: build.sh [OPTIONS] <PACKAGE>

<PACKAGE>: Optional WASM package name. Builds all packages if not specified.

OPTIONS:
    -h, --help: Print help information
"

    exit 0
}

if [ "$1" = "--help" ]; then
    help
fi

args=()

while [[ $# -gt 0 ]]; do
    case $1 in
    -*)
        echo "Unknown option '$1'"
        exit 1
        ;;
    *)
        args+=("$1")
        shift
        ;;
    esac
done

# Install `wasm-pack` if it's not already installed
if ! command -v wasm-pack 2>&1 >/dev/null; then
    echo "\`wasm-pack\` is not installed. Installing..."

    # Install a specific version of `wasm-pack` without default features. See:
    # - https://github.com/RReverser/wasm-bindgen-rayon/issues/9
    # - https://github.com/rustwasm/wasm-pack/issues/1186#issuecomment-1374814605
    cargo install wasm-pack@0.10.3 --locked --no-default-features
fi

# All package names
all_packages=(
    "rust-analyzer"
    "seahorse-compile"
    "solana-cli"
    "spl-token-cli"
)

# Get script directory (which is wasm/).
# This allows the script to be run from any directory.
wasm_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" &>/dev/null && pwd)

build() {
    local package="$1"
    echo "Building '$package'..."

    package_dir="$wasm_dir/$package"

    # Check whether the package directory exists
    if [ ! -d "$package_dir" ]; then
        echo "Error: no package named '$package' found in wasm/"
        echo "Valid packages: ${packages[@]}"
        exit 1
    fi

    pushd $package_dir

    # Set the toolchain based on the `rust-toolchain.toml` file
    if [ -f "rust-toolchain.toml" ]; then
        echo "Installing rust toolchain"
        toolchain=$(awk '/channel/{gsub(/"/, ""); print $3 }' rust-toolchain.toml)
        rustup toolchain install $toolchain --component rust-src
    fi

    # Rust Analyzer requires `--target web`
    if [ "$package" = "rust-analyzer" ]; then
        wasm-pack build --target web -- --locked
    else
         wasm-pack build -- --locked

        # Handle a WASM bug from `solana_sdk::instruction::SystemInstruction`
        package_name=$(
            awk "/^name/" Cargo.toml |
                cut -d "\"" -f 2 |
                sed "s/-/_/g"
        )

        # Comment out the following line
        line="wasm.__wbg_systeminstruction_free(ptr);"

        if [[ "$(uname)" == "Darwin" ]]; then
            sed -i '' "s/$line/\/\/$line/" "pkg/${package_name}_bg.js"
        else
            sed -i "s/$line/\/\/$line/" "pkg/${package_name}_bg.js"
        fi
    fi

    popd
}

if [ ${#args[@]} -ne 0 ]; then
    packages="${args[@]}"
else
    packages="${all_packages[@]}"
fi

for package in $packages; do
    build $package
done
