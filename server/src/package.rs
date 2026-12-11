// TODO: Switch to `pnpm` without shared cache (simpler transition if we decide to use shared cache)
// TODO: Use shared cache with `pnpm`? (shared cache is better for speed but worse for security)
// TODO: Check if bundling client-side is feasible with a tool like `esbuild-wasm`?

use std::{
    path::{Path, PathBuf},
    sync::LazyLock,
};

use anyhow::{anyhow, Result};
use regex::Regex;
use serde_json::Value;

/// Package registries the bundle sandbox may reach, and the only sources a bundle may install
/// from. No git host: a git dependency runs its own scripts during the install, even with
/// `--ignore-scripts`.
pub const REGISTRY_DOMAINS: [&str; 2] = ["registry.npmjs.org", "registry.yarnpkg.com"];

/// Packages directory
pub const PACKAGES_DIR: &str = "packages";

/// Process output directory
const OUT_DIR: &str = "out";

/// `package.json`
pub const MANIFEST_FILE: &str = "package.json";

/// Generic lock file name (for internal use)
pub const LOCK_FILE: &str = "package.lock";

/// Bundled files
pub const BUNDLE_FILE: &str = "bundle.json";

/// Type declarations
pub const TYPES_FILE: &str = "types.json";

/// Get the path to the process output directory.
pub fn get_out_path() -> PathBuf {
    Path::new(PACKAGES_DIR).join(OUT_DIR)
}

/// Whether `name` is a folder the bundle route keeps under [`get_out_path`]: a cache entry, named
/// by the hex of its request's BLAKE3 hash, or a request's scratch folder.
pub fn is_out_dir_name(name: &str) -> bool {
    let is_hash = name.len() == 64
        && name
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b));
    is_hash || crate::host_fs::is_scratch_name(name)
}

/// Manifest fields that list dependencies
const DEPENDENCY_FIELDS: [&str; 4] = [
    "dependencies",
    "devDependencies",
    "peerDependencies",
    "optionalDependencies",
];

/// Manifest fields that point an install at other sources or folders
const REFUSED_FIELDS: [&str; 3] = ["resolutions", "overrides", "workspaces"];

/// Longest version spec a bundle may ask for
const MAX_SPEC_LEN: usize = 256;

/// Refuse a bundle request that could install from anywhere but [`REGISTRY_DOMAINS`].
///
/// - `manifest` (`package.json`): each dependency is a package name with a registry spec (see
///   [`is_registry_spec`]); `resolutions`, `overrides` and `workspaces` are refused.
/// - `command`: after the package manager and its subcommand, each argument that is not an option
///   is `name` or `name@<registry spec>`.
/// - `lock`, read as the command's package manager writes it (`yarn` gives `yarn.lock`, anything
///   else `package-lock.json`): every `resolved` URL is on a registry domain, and nothing is a
///   link or a non-registry version.
///
/// The error names the dependency it refuses.
pub fn check_bundle_request(manifest: &str, lock: Option<&str>, command: &[String]) -> Result<()> {
    check_manifest(manifest)?;
    for arg in command.iter().skip(2).filter(|arg| !arg.starts_with('-')) {
        let (name, spec) = split_pattern(arg);
        check_dependency(name, spec)?;
    }
    if let Some(lock) = lock {
        match command.first().map(String::as_str) {
            Some("yarn") => check_yarn_lock(lock)?,
            _ => check_npm_lock(lock)?,
        }
    }
    Ok(())
}

/// Whether `spec` asks the registry for a version, a range or a tag, and nothing else.
///
/// It is empty or at most [`MAX_SPEC_LEN`] characters of `[A-Za-z0-9 .^~<>=|*+_-]`, does not
/// start with `.`, and does not end in `.tgz`, `.tar` or `.tar.gz`. That leaves out every
/// protocol (`:`), path and GitHub shorthand (`/`), git ref (`#`), alias (`@`) and tarball.
fn is_registry_spec(spec: &str) -> bool {
    static SPEC_REGEX: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^[A-Za-z0-9 .^~<>=|*+_-]*$").unwrap());
    spec.len() <= MAX_SPEC_LEN
        && SPEC_REGEX.is_match(spec)
        && !spec.starts_with('.')
        && ![".tgz", ".tar", ".tar.gz"]
            .iter()
            .any(|suffix| spec.ends_with(suffix))
}

/// Whether `name` is a package name, scoped or not.
fn is_package_name(name: &str) -> bool {
    static NAME_REGEX: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^(?:@[A-Za-z0-9~-][A-Za-z0-9._~-]*/)?[A-Za-z0-9~-][A-Za-z0-9._~-]*$").unwrap()
    });
    NAME_REGEX.is_match(name)
}

/// Split `name@spec` (`@scope/name@spec` for a scoped package); the spec is empty without `@`.
fn split_pattern(pattern: &str) -> (&str, &str) {
    let scoped = usize::from(pattern.starts_with('@'));
    match pattern[scoped..].find('@') {
        Some(at) => (&pattern[..scoped + at], &pattern[scoped + at + 1..]),
        None => (pattern, ""),
    }
}

/// Refuse `name` with `spec` unless both are what a registry install takes.
fn check_dependency(name: &str, spec: &str) -> Result<()> {
    check_dependency_with(name, spec, is_registry_spec)
}

/// Refuse `name` with `spec` from a lock file: [`check_dependency`], or an alias to a registry
/// package (see [`is_lock_spec`]).
fn check_lock_dependency(name: &str, spec: &str) -> Result<()> {
    check_dependency_with(name, spec, is_lock_spec)
}

fn check_dependency_with(name: &str, spec: &str, is_spec: fn(&str) -> bool) -> Result<()> {
    if !is_package_name(name) || !is_spec(spec) {
        return Err(anyhow!(
            "Only npm registry versions are allowed: `{name}` asks for `{spec}`"
        ));
    }
    Ok(())
}

/// Whether `spec` is a registry spec, or an alias to a registry package (`npm:<name>@<registry
/// spec>`, `npm:<name>`), which yarn and npm write in a lock for a package that depends on one.
/// A manifest or a command may not ask for an alias itself.
fn is_lock_spec(spec: &str) -> bool {
    match spec.strip_prefix("npm:") {
        Some(target) => {
            let (name, spec) = split_pattern(target);
            is_package_name(name) && is_registry_spec(spec)
        }
        None => is_registry_spec(spec),
    }
}

/// See [`check_bundle_request`].
fn check_manifest(manifest: &str) -> Result<()> {
    let manifest =
        serde_json::from_str::<Value>(manifest).map_err(|e| anyhow!("Invalid manifest: {e}"))?;
    let manifest = manifest
        .as_object()
        .ok_or_else(|| anyhow!("Invalid manifest: not an object"))?;
    if let Some(field) = REFUSED_FIELDS.iter().find(|f| manifest.contains_key(**f)) {
        return Err(anyhow!("The manifest field `{field}` is not allowed"));
    }
    for field in DEPENDENCY_FIELDS {
        let Some(deps) = manifest.get(field) else {
            continue;
        };
        let deps = deps
            .as_object()
            .ok_or_else(|| anyhow!("Invalid manifest: `{field}` is not an object"))?;
        for (name, spec) in deps {
            let spec = spec.as_str().ok_or_else(|| {
                anyhow!("Invalid manifest: `{name}` in `{field}` is not a string")
            })?;
            check_dependency(name, spec)?;
        }
    }
    Ok(())
}

/// Whether `url` is on one of [`REGISTRY_DOMAINS`].
fn is_registry_url(url: &str) -> bool {
    REGISTRY_DOMAINS.iter().any(|domain| {
        url.strip_prefix("https://")
            .and_then(|rest| rest.strip_prefix(domain))
            .is_some_and(|rest| rest.starts_with('/'))
    })
}

/// A token of a `yarn.lock` line, as yarn's lockfile parser reads it
#[derive(Debug)]
enum YarnToken<'a> {
    Str(&'a str),
    Colon,
    Comma,
}

/// Fields of a `yarn.lock` entry that hold a block of dependencies, one per line
const YARN_DEPENDENCY_BLOCKS: [&str; 2] = ["dependencies", "optionalDependencies"];

/// See [`check_bundle_request`]: the lines yarn 1 writes, and nothing else.
///
/// yarn reads a file its own lockfile parser refuses as YAML instead, so a line this check
/// cannot read exactly as that parser does is refused, never skipped: a tab, an odd indent, a
/// line at a level no entry opened, a quoted string with an escape, a bare word yarn reads as a
/// number or a boolean, a comment after a value, a `yarn lockfile` version other than 1, a
/// carriage return, a merge conflict marker. The lines left:
///
/// - `pattern, pattern:` opens an entry; each pattern is a registry dependency.
/// - In an entry, two spaces in: `resolved`, a registry URL; `version` and `uid`, a registry
///   spec; `name`, a package name; `integrity`, anything; or `dependencies:` and
///   `optionalDependencies:`, which open a block.
/// - In a block, four spaces in: `name spec`, a registry dependency.
///
/// A field or a dependency may have a colon after its key, as yarn's parser allows.
fn check_yarn_lock(lock: &str) -> Result<()> {
    if lock.contains('\r') || lock.contains("<<<<<<<") {
        return Err(anyhow!(
            "Invalid yarn.lock: carriage return or merge conflict"
        ));
    }

    let (mut entry, mut block) = (false, false);
    for (number, line) in lock.split('\n').enumerate() {
        let invalid = || anyhow!("Invalid yarn.lock line {}: {line}", number + 1);
        if line.is_empty() {
            (entry, block) = (false, false);
            continue;
        }
        if let Some(comment) = line.strip_prefix('#') {
            if comment.contains("yarn lockfile") && comment != " yarn lockfile v1" {
                return Err(invalid());
            }
            (entry, block) = (false, false);
            continue;
        }

        let content = line.trim_start_matches(' ');
        let tokens = tokenize_yarn_line(content).ok_or_else(invalid)?;
        match (line.len() - content.len(), tokens.as_slice()) {
            (0, [patterns @ .., YarnToken::Colon]) => {
                if patterns.len() % 2 == 0 {
                    return Err(invalid());
                }
                for (i, token) in patterns.iter().enumerate() {
                    match (i % 2, token) {
                        (0, YarnToken::Str(pattern)) => {
                            let (name, spec) = split_pattern(pattern);
                            check_lock_dependency(name, spec)?;
                        }
                        (1, YarnToken::Comma) => {}
                        _ => return Err(invalid()),
                    }
                }
                (entry, block) = (true, false);
            }
            (2, [YarnToken::Str(key), YarnToken::Colon])
                if entry && YARN_DEPENDENCY_BLOCKS.contains(key) =>
            {
                block = true;
            }
            (
                2,
                [YarnToken::Str(key), YarnToken::Colon, YarnToken::Str(value)]
                | [YarnToken::Str(key), YarnToken::Str(value)],
            ) if entry => {
                let valid = match *key {
                    "resolved" if !is_registry_url(value) => {
                        return Err(anyhow!(
                            "Only npm registry sources are allowed in the lock file: {value}"
                        ))
                    }
                    "resolved" | "integrity" => true,
                    "version" | "uid" => is_registry_spec(value),
                    "name" => is_package_name(value),
                    _ => false,
                };
                if !valid {
                    return Err(invalid());
                }
                block = false;
            }
            (
                4,
                [YarnToken::Str(name), YarnToken::Colon, YarnToken::Str(spec)]
                | [YarnToken::Str(name), YarnToken::Str(spec)],
            ) if block => check_lock_dependency(name, spec)?,
            _ => return Err(invalid()),
        }
    }
    Ok(())
}

/// The tokens of `content`, a `yarn.lock` line after its indent, or `None` where yarn's
/// tokenizer would read something else: a comment, a number, a boolean, an escape, a character
/// that starts no token.
fn tokenize_yarn_line(content: &str) -> Option<Vec<YarnToken<'_>>> {
    let mut tokens = Vec::new();
    let mut rest = content;
    loop {
        rest = rest.trim_start_matches(' ');
        let len = match rest.chars().next() {
            None => return Some(tokens),
            Some(':') => {
                tokens.push(YarnToken::Colon);
                1
            }
            Some(',') => {
                tokens.push(YarnToken::Comma);
                1
            }
            Some('"') => {
                // Without an escape, yarn's string ends at the next quote and decodes to the
                // text between the two
                let end = rest[1..].find('"')? + 1;
                let text = &rest[1..end];
                if text.chars().any(|c| c == '\\' || c.is_control()) {
                    return None;
                }
                tokens.push(YarnToken::Str(text));
                end + 1
            }
            Some('a'..='z' | 'A'..='Z' | '/' | '.' | '-') => {
                // yarn reads `true…` and `false…` as a boolean and the rest as another token
                if rest.starts_with("true") || rest.starts_with("false") {
                    return None;
                }
                let end = rest.find([':', ' ', ',']).unwrap_or(rest.len());
                tokens.push(YarnToken::Str(&rest[..end]));
                end
            }
            Some(_) => return None,
        };
        rest = &rest[len..];
    }
}

/// Fields of a `package-lock.json` entry that map a name to a spec, or, in lockfileVersion 1's
/// `dependencies`, a name to an entry
const NPM_DEPENDENCY_MAPS: [&str; 5] = [
    "dependencies",
    "devDependencies",
    "optionalDependencies",
    "peerDependencies",
    "requires",
];

/// See [`check_bundle_request`]: every source, version and dependency of every entry, in any
/// lockfileVersion.
fn check_npm_lock(lock: &str) -> Result<()> {
    let lock =
        serde_json::from_str::<Value>(lock).map_err(|e| anyhow!("Invalid lock file: {e}"))?;
    check_npm_entry(&lock)
}

/// The lock itself, an entry of its `packages`, or an entry of lockfileVersion 1's
/// `dependencies`.
fn check_npm_entry(entry: &Value) -> Result<()> {
    let entry = entry
        .as_object()
        .ok_or_else(|| anyhow!("Invalid lock file: an entry is not an object"))?;
    for (key, value) in entry {
        match key.as_str() {
            "resolved" => match value.as_str() {
                Some(url) if is_registry_url(url) => {}
                _ => {
                    return Err(anyhow!(
                        "Only npm registry sources are allowed in the lock file: {value}"
                    ))
                }
            },
            "link" if value.as_bool() == Some(true) => {
                return Err(anyhow!("Linked packages are not allowed in the lock file"));
            }
            "version" => match value.as_str() {
                Some(version) if is_lock_spec(version) => {}
                _ => {
                    return Err(anyhow!(
                        "Only npm registry versions are allowed in the lock file: {value}"
                    ))
                }
            },
            // lockfileVersion 1: the pattern a package was installed for
            "from" => {
                let pattern = value
                    .as_str()
                    .ok_or_else(|| anyhow!("Invalid lock file: `from` is not a string"))?;
                let (name, spec) = split_pattern(pattern);
                check_lock_dependency(name, spec)?;
            }
            "packages" => {
                let packages = value
                    .as_object()
                    .ok_or_else(|| anyhow!("Invalid lock file: `packages` is not an object"))?;
                for (path, package) in packages {
                    if !is_package_path(path) {
                        return Err(anyhow!("Invalid lock file: package path {path:?}"));
                    }
                    check_npm_entry(package)?;
                }
            }
            map if NPM_DEPENDENCY_MAPS.contains(&map) => match value {
                Value::Object(deps) => {
                    for (name, dep) in deps {
                        match dep {
                            Value::String(spec) => check_lock_dependency(name, spec)?,
                            Value::Object(_) if is_package_name(name) => check_npm_entry(dep)?,
                            _ => return Err(anyhow!("Invalid lock file: `{name}` in `{map}`")),
                        }
                    }
                }
                // `"requires": true` at the top of lockfileVersion 1 and 2
                Value::Bool(_) if map == "requires" => {}
                _ => return Err(anyhow!("Invalid lock file: `{map}` is not an object")),
            },
            _ => {}
        }
    }
    Ok(())
}

/// Whether `path`, a key of a lock's `packages`, is the root (`""`) or a package folder under
/// `node_modules`, nested or not.
fn is_package_path(path: &str) -> bool {
    path.is_empty()
        || path
            .strip_prefix("node_modules/")
            .is_some_and(|rest| rest.split("/node_modules/").all(is_package_name))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn out_dir_names_are_bundle_hashes_and_scratch_folders() {
        assert!(is_out_dir_name(&blake3::hash(b"manifest").to_string()));
        assert!(is_out_dir_name(&format!("tmp-{}", uuid::Uuid::new_v4())));
        assert!(!is_out_dir_name(&"A".repeat(64)));
        assert!(!is_out_dir_name(BUNDLE_FILE));
        assert!(!is_out_dir_name(".."));
    }

    fn cmd(args: &[&str]) -> Vec<String> {
        args.iter().map(|arg| arg.to_string()).collect()
    }

    fn manifest_with(field: &str, name: &str, spec: &str) -> String {
        serde_json::json!({ field: { name: spec } }).to_string()
    }

    #[test]
    fn registry_specs_are_accepted() {
        for spec in [
            "^1.2.3",
            "~1.0",
            "1.x",
            ">=1 <2",
            "1.2.3 - 2.0.0",
            "latest",
            "*",
            "",
            "1.0.0-beta.1",
            "^1 || ^2",
        ] {
            assert!(is_registry_spec(spec), "{spec:?}");
        }
    }

    #[test]
    fn non_registry_specs_are_rejected() {
        for spec in [
            "github:u/r",
            "u/r",
            "git+https://github.com/u/r.git",
            "git://h/r",
            "https://h/x.tgz",
            "file:../x",
            "link:../x",
            "./x",
            "..",
            "/abs",
            "~/x",
            "npm:foo@1",
            "workspace:*",
            "x.tgz",
            "x.tar",
            "x.tar.gz",
            "1.0.0#ref",
            "c:x",
        ] {
            assert!(!is_registry_spec(spec), "{spec:?}");
        }
    }

    #[test]
    fn a_manifest_with_a_non_registry_dependency_is_rejected() {
        for field in [
            "dependencies",
            "devDependencies",
            "peerDependencies",
            "optionalDependencies",
        ] {
            let manifest = manifest_with(field, "x", "github:u/r");
            assert!(
                check_bundle_request(&manifest, None, &[]).is_err(),
                "{field}"
            );
        }
    }

    #[test]
    fn a_manifest_with_registry_dependencies_is_accepted() {
        let manifest = serde_json::json!({
            "dependencies": { "react": "^18.2.0", "@solana/web3.js": "1.95.0" },
            "devDependencies": { "typescript": "~5.6" },
        })
        .to_string();
        check_bundle_request(&manifest, None, &[]).unwrap();
    }

    #[test]
    fn a_manifest_with_resolutions_overrides_or_workspaces_is_rejected() {
        for field in ["resolutions", "overrides", "workspaces"] {
            let manifest = serde_json::json!({ field: {} }).to_string();
            let error = check_bundle_request(&manifest, None, &[]).unwrap_err();
            assert!(error.to_string().contains(field), "{error}");
        }
    }

    #[test]
    fn a_rejected_dependency_is_named_in_the_error() {
        let manifest = manifest_with("dependencies", "my-dep", "git+https://h/r.git");
        let error = check_bundle_request(&manifest, None, &[]).unwrap_err();
        let message = error.to_string();
        assert!(message.contains("my-dep"), "{message}");
        assert!(message.contains("registry"), "{message}");
    }

    #[test]
    fn a_command_adding_a_non_registry_package_is_rejected() {
        for command in [
            cmd(&["yarn", "add", "github:u/r"]),
            cmd(&["yarn", "add", "react", "u/r"]),
            cmd(&["npm", "install", "x@npm:y@1"]),
            cmd(&["npm", "install", "./x"]),
            cmd(&["yarn", "add", "https://h/x.tgz", "-D"]),
            cmd(&["yarn", "add", "@scope/x@git+ssh://h/r.git"]),
        ] {
            assert!(
                check_bundle_request("{}", None, &command).is_err(),
                "{command:?}"
            );
        }
    }

    #[test]
    fn a_command_adding_registry_packages_is_accepted() {
        for command in [
            cmd(&["yarn", "add", "react@^18", "@solana/web3.js@1.95.0", "-D"]),
            cmd(&["npm", "install", "is-number@^7"]),
            cmd(&["yarn", "remove", "react"]),
            cmd(&["yarn"]),
            cmd(&[]),
        ] {
            check_bundle_request("{}", None, &command).unwrap();
        }
    }

    #[test]
    fn locks_outside_the_registries_are_rejected() {
        let yarn = cmd(&["yarn", "install"]);
        let npm = cmd(&["npm", "install"]);
        for (lock, command) in [
            (
                "foo@^1.0.0:\n  version \"1.0.0\"\n  resolved \"https://codeload.github.com/u/r/tar.gz/abc\"\n",
                &yarn,
            ),
            (
                "\"foo@github:u/r\":\n  version \"1.0.0\"\n  resolved \"https://registry.yarnpkg.com/foo/-/foo-1.0.0.tgz\"\n",
                &yarn,
            ),
            (
                "foo@^1.0.0:\n  resolved \"https://registry.yarnpkg.com.evil.example/foo.tgz\"\n",
                &yarn,
            ),
            (
                r#"{"packages":{"node_modules/x":{"version":"1.0.0","resolved":"git+ssh://git@github.com/u/r.git#abc"}}}"#,
                &npm,
            ),
            (
                r#"{"packages":{"node_modules/x":{"resolved":"../x","link":true}}}"#,
                &npm,
            ),
            (
                r#"{"dependencies":{"x":{"version":"file:../x"}}}"#,
                &npm,
            ),
        ] {
            assert!(
                check_bundle_request("{}", Some(lock), command).is_err(),
                "{lock}"
            );
        }
    }

    #[test]
    fn locks_inside_the_registries_are_accepted() {
        let yarn_lock = "# THIS IS AN AUTOGENERATED FILE.\n# yarn lockfile v1\n\n\n\
            \"@solana/web3.js@1.95.0\", \"@solana/web3.js@^1.95.0\":\n  \
            version \"1.95.0\"\n  \
            resolved \"https://registry.yarnpkg.com/@solana/web3.js/-/web3.js-1.95.0.tgz#abc\"\n  \
            integrity sha512-abc\n  \
            dependencies:\n    \"@babel/runtime\" \"^7.24.8\"\n\n\
            is-number@^7.0.0:\n  version \"7.0.0\"\n  \
            resolved \"https://registry.npmjs.org/is-number/-/is-number-7.0.0.tgz\"\n";
        check_bundle_request("{}", Some(yarn_lock), &cmd(&["yarn", "install"])).unwrap();

        let npm_lock = r#"{
            "name": "p", "lockfileVersion": 3, "requires": true,
            "packages": {
                "": { "name": "p", "version": "1.0.0", "dependencies": { "is-number": "^7.0.0" } },
                "node_modules/is-number": {
                    "version": "7.0.0",
                    "resolved": "https://registry.npmjs.org/is-number/-/is-number-7.0.0.tgz",
                    "integrity": "sha512-abc"
                }
            }
        }"#;
        check_bundle_request("{}", Some(npm_lock), &cmd(&["npm", "install"])).unwrap();
        // No command is `npm install`
        check_bundle_request("{}", Some(npm_lock), &[]).unwrap();
    }

    /// An entry yarn writes, with `body` as its fields
    fn yarn_entry(body: &str) -> String {
        format!("# yarn lockfile v1\n\n\nfoo@^1.0.0:\n  version \"1.0.0\"\n{body}")
    }

    const REGISTRY_RESOLVED: &str =
        "  resolved \"https://registry.yarnpkg.com/foo/-/foo-1.0.0.tgz#abc\"\n";

    #[test]
    fn yarn_locks_with_other_resolved_shapes_are_rejected() {
        let yarn = cmd(&["yarn", "install"]);
        for lock in [
            // The final review's probes: yarn reads each as a git source
            yarn_entry("  resolved: \"git+file:///r#abc\"\n"),
            yarn_entry("  \"resolved\" \"git+file:///r#abc\"\n"),
            yarn_entry(&format!(
                "{REGISTRY_RESOLVED}  dependencies:\n    bar \"git+file:///r#abc\"\n"
            )),
            yarn_entry(&format!(
                "{REGISTRY_RESOLVED}  optionalDependencies:\n    \"bar\" \"github:u/r\"\n"
            )),
            yarn_entry(&format!(
                "{REGISTRY_RESOLVED}  dependencies:\n    bar: \"file:../x\"\n"
            )),
            // A field yarn would read as something else
            yarn_entry("  registry \"git\"\n"),
            yarn_entry("  prebuiltVariants:\n    x \"https://h/x.tgz\"\n"),
            yarn_entry("  uid \"../../x\"\n"),
            yarn_entry("  name \"../x\"\n"),
            // Two fields on one line: yarn reads both
            yarn_entry("  version \"1.0.0\" resolved \"git+file:///r#abc\"\n"),
            // Shapes yarn's parser refuses, so yarn reads the file as YAML instead
            yarn_entry(" resolved \"https://registry.yarnpkg.com/x.tgz\"\n"),
            yarn_entry("\tresolved \"https://registry.yarnpkg.com/x.tgz\"\n"),
            yarn_entry("  version 1\n"),
            yarn_entry("  version true\n"),
            yarn_entry("  version \"1.\\u0030.0\"\n"),
            yarn_entry("  integrity \"x\\\"\n  resolved \"git+file:///r#abc\"\n"),
            yarn_entry("  integrity \"x\u{1}\"\n"),
            "# yarn lockfile v2\n\nfoo@^1.0.0:\n  version \"1.0.0\"\n".to_string(),
            "foo@^1.0.0:\r  resolved \"git+file:///r#abc\"\n".to_string(),
            yarn_entry("  integrity sha512-abc\rbar\n"),
            "foo@^1.0.0:\n  version \"1.0.0\"\n   \n".to_string(),
            // Lines yarn reads at another level, or not at all
            "  resolved \"https://registry.yarnpkg.com/x.tgz\"\n".to_string(),
            yarn_entry(&format!("\n{REGISTRY_RESOLVED}")),
            yarn_entry(&format!("# c\n{REGISTRY_RESOLVED}")),
            yarn_entry("    bar \"^1.0.0\"\n"),
            yarn_entry("  dependencies:\n      bar \"^1.0.0\"\n"),
            yarn_entry("  version \"1.0.0\" # c\n"),
            // Entry keys yarn would not read as one pattern each
            "foo@^1.0.0\n  version \"1.0.0\"\n".to_string(),
            "foo@^1.0.0, :\n".to_string(),
            "\"foo@>=1 <2\" \"bar@git+file:///r\":\n".to_string(),
            "foo@>=1 <2:\n".to_string(),
            "true-case-path@^2.0.0:\n".to_string(),
            "foo@^1.0.0 \"bar@github:u/r\"\n".to_string(),
            // Git's merge markers make yarn merge two readings of the file
            "\"foo@<<<<<<< 1\", \"foo@======= 1\", \"foo@>>>>>>> 1\":\n".to_string(),
        ] {
            assert!(
                check_bundle_request("{}", Some(&lock), &yarn).is_err(),
                "{lock}"
            );
        }
    }

    #[test]
    fn the_review_probe_locks_are_rejected() {
        let yarn = cmd(&["yarn", "install"]);
        let colon_form = "# yarn lockfile v1\n\n\nfoo@^1.0.0:\n  version \"1.0.0\"\n  \
            resolved: \"git+file:///tmp/gitrepo#0286444958fd010996bc4fcd3f4289541dd340c8\"\n";
        let quoted_key = "# THIS IS AN AUTOGENERATED FILE. DO NOT EDIT THIS FILE DIRECTLY.\n\
            # yarn lockfile v1\n\n\n\
            \"foo@git+file:///tmp/gitrepo#0286444958fd010996bc4fcd3f4289541dd340c8\":\n  \
            version \"1.0.0\"\n  \
            resolved \"git+file:///tmp/gitrepo#0286444958fd010996bc4fcd3f4289541dd340c8\"\n\n\
            is-number@^7.0.0:\n  version \"7.0.0\"\n  \
            resolved \"https://registry.yarnpkg.com/is-number/-/is-number-7.0.0.tgz\"\n";
        for lock in [colon_form, quoted_key] {
            assert!(
                check_bundle_request("{}", Some(lock), &yarn).is_err(),
                "{lock}"
            );
        }
    }

    #[test]
    fn a_yarn_lock_with_npm_aliases_is_accepted() {
        // As yarn 1.22 writes it for a package that depends on an alias
        let lock = "# THIS IS AN AUTOGENERATED FILE. DO NOT EDIT THIS FILE DIRECTLY.\n\
            # yarn lockfile v1\n\n\n\
            \"@isaacs/cliui@^8.0.2\":\n  \
            version \"8.0.2\"\n  \
            resolved \"https://registry.yarnpkg.com/@isaacs/cliui/-/cliui-8.0.2.tgz#b37667b7bc181c168782259bab42474fbf52b550\"\n  \
            integrity sha512-O8jcjabXaleOG9DQ0+ARXWZBTfnP4WNAqzuiJK7ll44AmxGKv/J2M4TPjxjY3znBCfvBXFzucm1twdyFybFqEA==\n  \
            dependencies:\n    \
            string-width \"^5.1.2\"\n    \
            string-width-cjs \"npm:string-width@^4.2.0\"\n    \
            \"@scope/x-cjs\" \"npm:@scope/x@^1.0.0\"\n\n\
            \"string-width-cjs@npm:string-width@^4.2.0\", string-width@^4.1.0:\n  \
            version \"4.2.3\"\n  \
            resolved \"https://registry.yarnpkg.com/string-width/-/string-width-4.2.3.tgz#269c7117d27b05ad2e536830a8ec895ef9c6d010\"\n  \
            integrity sha512-wKyQRQpjJ0sIp62ErSZdGsjMJWsap5oRNihHhu6G7JVO/9jIB6UyevL+tXuOqrng8j/cxKTWyWUwvSTriiZz/g==\n  \
            optionalDependencies:\n    \
            \"@scope/x\" \"^1.0.0\"\n";
        check_bundle_request("{}", Some(lock), &cmd(&["yarn", "install"])).unwrap();
    }

    #[test]
    fn npm_locks_with_non_registry_nested_dependencies_are_rejected() {
        let npm = cmd(&["npm", "install"]);
        for lock in [
            r#"{"packages":{"node_modules/x":{"version":"1.0.0","resolved":"https://registry.npmjs.org/x/-/x-1.0.0.tgz","dependencies":{"y":"github:u/r"}}}}"#,
            r#"{"packages":{"node_modules/x":{"optionalDependencies":{"y":"file:../y"}}}}"#,
            r#"{"packages":{"node_modules/x":{"peerDependencies":{"y":"git+https://h/r.git"}}}}"#,
            r#"{"dependencies":{"x":{"version":"1.0.0","requires":{"y":"u/r"}}}}"#,
            r#"{"dependencies":{"x":{"version":"1.0.0","dependencies":{"y":{"version":"github:u/r"}}}}}"#,
            r#"{"dependencies":{"x":{"version":"../x"}}}"#,
            r#"{"dependencies":{"x":{"version":"1.0.0","from":"github:u/r"}}}"#,
            r#"{"dependencies":{"../x":{"version":"1.0.0"}}}"#,
            r#"{"packages":{"../x":{"version":"1.0.0"}}}"#,
            r#"{"packages":{"node_modules/../../x":{"version":"1.0.0"}}}"#,
            r#"{"packages":{"node_modules/x":{"version":"npm:y@github:u/r"}}}"#,
            r#"["not", "a", "lock"]"#,
        ] {
            assert!(
                check_bundle_request("{}", Some(lock), &npm).is_err(),
                "{lock}"
            );
        }
    }

    #[test]
    fn npm_lock_aliases_are_accepted() {
        // As npm 10 writes it for a package that depends on an alias, and as npm 6 did
        let v3 = r#"{
            "name": "p", "lockfileVersion": 3, "requires": true,
            "packages": {
                "": { "name": "p", "version": "1.0.0", "dependencies": { "@isaacs/cliui": "^8.0.2" } },
                "node_modules/@isaacs/cliui": {
                    "version": "8.0.2",
                    "resolved": "https://registry.npmjs.org/@isaacs/cliui/-/cliui-8.0.2.tgz",
                    "integrity": "sha512-abc",
                    "dependencies": { "string-width": "^5.1.2", "string-width-cjs": "npm:string-width@^4.2.0" },
                    "engines": { "node": ">=12" }
                },
                "node_modules/string-width-cjs": {
                    "name": "string-width",
                    "version": "4.2.3",
                    "resolved": "https://registry.npmjs.org/string-width/-/string-width-4.2.3.tgz",
                    "dev": true
                },
                "node_modules/@isaacs/cliui/node_modules/string-width": {
                    "version": "5.1.2",
                    "resolved": "https://registry.npmjs.org/string-width/-/string-width-5.1.2.tgz",
                    "funding": { "url": "https://github.com/sponsors/sindresorhus" }
                }
            }
        }"#;
        let v1 = r#"{
            "name": "p", "version": "1.0.0", "lockfileVersion": 1, "requires": true,
            "dependencies": {
                "string-width-cjs": {
                    "version": "npm:string-width@4.2.3",
                    "resolved": "https://registry.npmjs.org/string-width/-/string-width-4.2.3.tgz",
                    "requires": { "strip-ansi": "^6.0.1" },
                    "dependencies": {
                        "strip-ansi": { "version": "6.0.1", "from": "strip-ansi@^6.0.1" }
                    }
                }
            }
        }"#;
        for lock in [v3, v1] {
            check_bundle_request("{}", Some(lock), &cmd(&["npm", "install"])).unwrap();
        }
    }

    #[test]
    fn registry_domains_leave_out_github() {
        assert!(REGISTRY_DOMAINS
            .iter()
            .all(|domain| !domain.contains("github")));
        assert_eq!(
            REGISTRY_DOMAINS,
            ["registry.npmjs.org", "registry.yarnpkg.com"]
        );
    }
}
