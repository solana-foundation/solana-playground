use cargo_toml::Manifest;
use ide_db::base_db::{CrateGraph, CrateId, FileId, FileSet, SourceRoot, VfsPath};

/// Search the given source roots to find the crate with a matching name.
// TODO(HOO-2754): key crates by name and version so renamed and multi-version dependencies resolve generally
pub fn get_file_id<'a, 'b>(name: &'a str, source_roots: &'b Vec<SourceRoot>) -> Option<&'b FileId> {
    source_roots
        .iter()
        .find_map(|root| root.file_for_path(&get_crate_path(name)))
}

/// Get the file id from [get_file_id] and find the crate id from the given crate graph.
pub fn get_crate_id(
    name: &str,
    source_roots: &Vec<SourceRoot>,
    crate_graph: &CrateGraph,
) -> Option<CrateId> {
    get_file_id(name, source_roots)
        .and_then(|file_id| crate_graph.crate_id_for_crate_root(*file_id))
}

/// Create a source root for a library with one file.
pub fn create_source_root(name: &str, file_id: FileId) -> SourceRoot {
    let mut file_set = FileSet::default();
    file_set.insert(file_id, get_crate_path(name));
    SourceRoot::new_library(file_set)
}

/// The features the lockfile enables for a crate, which `generate-crates.mjs` writes to
/// `[package.metadata.solana-playground] features`; none when the manifest has no such list.
pub fn get_enabled_features(manifest: &Manifest) -> Vec<String> {
    manifest
        .package
        .as_ref()
        .and_then(|package| package.metadata.as_ref())
        .and_then(|metadata| {
            metadata
                .get("solana-playground")?
                .get("features")?
                .as_array()
        })
        .map(|features| {
            features
                .iter()
                .filter_map(|feature| feature.as_str().map(ToOwned::to_owned))
                .collect()
        })
        .unwrap_or_default()
}

/// Get the offset of a Monaco position: one-based, with the column in UTF-16 code units.
///
/// Returns `None` for a line past the end of the text. The column is not checked: one past the end
/// of the text or inside a surrogate pair still gives an offset, see the panics of
/// [get_file_position].
pub fn get_offset(
    line_number: u32,
    column: u32,
    line_index: &ide::LineIndex,
) -> Option<ide::TextSize> {
    line_index.offset(line_index.to_utf8(ide::LineColUtf16 {
        line: line_number - 1,
        col: column - 1,
    }))
}

/// Get the file position of a Monaco position, see [get_offset].
///
/// # Panics
///
/// Panics for a line past the end of the text. A column past the end of the text or inside a
/// surrogate pair does not panic here, but the analyzer can panic later on the offset it gives.
pub fn get_file_position(
    line_number: u32,
    column: u32,
    line_index: &ide::LineIndex,
    file_id: ide::FileId,
) -> ide::FilePosition {
    ide::FilePosition {
        file_id,
        offset: get_offset(line_number, column, line_index)
            .unwrap_or_else(|| panic!("line {line_number} is past the end of file {file_id:?}")),
    }
}

/// Get the crate root path for the given crate name.
fn get_crate_path(name: &str) -> VfsPath {
    VfsPath::new_virtual_path(format!("/{name}/src/lib.rs"))
}

#[cfg(test)]
mod tests {
    use ide::{Analysis, TextSize};

    use super::*;
    use crate::to_proto;

    /// An accented `e` is one UTF-16 unit and two UTF-8 bytes, a party popper emoji is two and four
    const TEXT: &str = "fn main() {\n    let s = \"\u{e9}\u{1F389}\"; s.\n}\n";

    /// The one-based column Monaco has for the first `needle` on the second line
    fn monaco_column(needle: &str) -> u32 {
        let line = TEXT.lines().nth(1).unwrap();
        let before = &line[..line.find(needle).unwrap()];
        before.encode_utf16().count() as u32 + 1
    }

    #[test]
    fn reads_the_column_as_utf16() {
        let (analysis, file_id) = Analysis::from_single_file(TEXT.into());
        let line_index = analysis.file_line_index(file_id).unwrap();

        for needle in ["let", "\u{e9}", "\u{1F389}", "\";", "s."] {
            let pos = get_file_position(2, monaco_column(needle), &line_index, file_id);
            assert!(
                TEXT[usize::from(pos.offset)..].starts_with(needle),
                "{needle}: {pos:?}"
            );
        }
    }

    #[test]
    fn has_no_offset_for_a_line_past_the_end() {
        let (analysis, file_id) = Analysis::from_single_file(TEXT.into());
        let line_index = analysis.file_line_index(file_id).unwrap();

        assert_eq!(get_offset(99, 1, &line_index), None);
    }

    #[test]
    fn writes_the_range_in_utf16() {
        let (analysis, file_id) = Analysis::from_single_file(TEXT.into());
        let line_index = analysis.file_line_index(file_id).unwrap();

        // Both ends come after a non-ASCII character, so their UTF-8 and UTF-16 columns differ
        let start = TextSize::from(TEXT.find("\u{1F389}").unwrap() as u32);
        let end = TextSize::from(TEXT.find("s.").unwrap() as u32);
        let range = to_proto::text_range(ide::TextRange::new(start, end), &line_index);

        assert_eq!(
            (range.start_line_number, range.start_column),
            (2, monaco_column("\u{1F389}"))
        );
        assert_eq!(
            (range.end_line_number, range.end_column),
            (2, monaco_column("s."))
        );
    }
}
