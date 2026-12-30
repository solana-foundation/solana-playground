use std::{collections::BTreeMap, fmt::Display, sync::Arc};

use cargo_toml::Manifest;
use cfg::CfgOptions;
use hir::db::DefDatabase;
use ide::{
    Analysis, AnalysisHost, Change, CompletionConfig, CrateGraph, CrateId, DiagnosticsConfig,
    Edition, FileId, FilePosition, HoverConfig, HoverDocFormat, Indel, InlayHintsConfig, InlayKind,
    LineIndex, NavigationTarget, RangeInfo, SourceRoot, TextSize,
};
use ide_db::{
    base_db::{
        CrateData, CrateDisplayName, CrateName, CrateOrigin, Dependency, Env, FileLoader, FileSet,
        VfsPath,
    },
    imports::insert_use::{ImportGranularity, InsertUseConfig, PrefixKind},
    search::SearchScope,
    SnippetCap,
};
use wasm_bindgen::prelude::*;

use crate::{
    proc_macro, return_types, snippet, to_proto,
    utils::{
        create_source_root, get_crate_id, get_enabled_features, get_file_id, get_file_position,
        get_offset,
    },
};

#[wasm_bindgen]
pub struct WorldState {
    /// Current state of the world
    host: AnalysisHost,
    /// Current crate graph
    crate_graph: CrateGraph,
    /// All source roots
    source_roots: Vec<SourceRoot>,
    /// Mapping of crate names to their needed dependencies. Keeping track of the dependencies is
    /// is necessary for lazy loading crates.
    needed_deps: BTreeMap<String, Vec<String>>,
    /// Current file id
    file_id: FileId,
    /// Completion config
    completion_config: CompletionConfig,
}

#[wasm_bindgen]
impl WorldState {
    /// Create a default world state.
    #[wasm_bindgen(constructor)]
    pub fn new() -> Self {
        let mut host = AnalysisHost::default();

        // Debugged why attribute macros don't expand for an eternity only to find out they are
        // disabled by default when other proc macros are not :(
        // https://github.com/rust-lang/rust-analyzer/blob/5e8515870674983cce5b945946045bc1e9b80200/crates/ide_db/src/lib.rs#L137
        // https://github.com/rust-lang/rust-analyzer/blob/5e8515870674983cce5b945946045bc1e9b80200/crates/hir_def/src/nameres/collector.rs#L1220-L1222
        //
        // `hir::db::DefDatabase` must be in scope in order to have the option to enable proc
        // attribute macros.
        host.raw_database_mut().set_enable_proc_attr_macros(true);

        Self {
            host,
            crate_graph: CrateGraph::default(),
            source_roots: vec![],
            needed_deps: BTreeMap::new(),
            file_id: Self::LOCAL_FILE_ID,
            completion_config: CompletionConfig {
                enable_postfix_completions: true,
                enable_imports_on_the_fly: true,
                enable_self_on_the_fly: true,
                enable_private_editable: false,
                insert_use: InsertUseConfig {
                    granularity: ImportGranularity::Module,
                    enforce_granularity: false,
                    prefix_kind: PrefixKind::Plain,
                    group: true,
                    skip_glob_imports: false,
                },
                snippets: vec![],
                snippet_cap: SnippetCap::new(true),
                add_call_argument_snippets: true,
                add_call_parenthesis: true,
            },
        }
    }

    /// Set custom snippets from the given JSON string.
    ///
    /// Example input:
    ///
    /// ```json
    /// {
    ///   "declare_id!": {
    ///     "prefix": "di",
    ///     "body": "declare_id!(\"${receiver}\");",
    ///     "requires": "solana_program",
    ///     "description": "Declare program id",
    ///     "scope": "item"
    ///   }
    /// }
    /// ```
    #[wasm_bindgen(js_name = setSnippets)]
    pub fn set_snippets(&mut self, snippets: String) {
        self.completion_config.snippets = snippet::get_snippets_from_str(&snippets);
    }

    /// Set the current local crate's display name.
    #[wasm_bindgen(js_name = setLocalCrateName)]
    pub fn set_local_crate_name(&mut self, name: String) {
        let crate_data = self.get_mut_crate_data(Self::LOCAL_CRATE_ID);
        crate_data.display_name = Some(CrateDisplayName::from_canonical_name(name));

        let mut change = Change::new();
        change.set_crate_graph(self.crate_graph.clone());
        self.host.apply_change(change);
    }

    /// Load `std`, `core` and `alloc` libraries and initialize a default local crate.
    #[wasm_bindgen(js_name = loadDefaultCrates)]
    pub fn load_default_crates(&mut self, core_lib: String, alloc_lib: String, std_lib: String) {
        const DEFAULT_NAME: &str = "solpg";
        const CORE_FILE_ID: FileId = FileId(1);
        const ALLOC_FILE_ID: FileId = FileId(2);
        const STD_FILE_ID: FileId = FileId(3);

        let mut change = Change::new();

        // Add source roots
        let local_source_root = {
            let mut file_set = FileSet::default();
            file_set.insert(
                Self::LOCAL_FILE_ID,
                VfsPath::new_virtual_path(format!("/{DEFAULT_NAME}/src/lib.rs")),
            );
            SourceRoot::new_local(file_set)
        };
        self.source_roots = vec![
            local_source_root,
            create_source_root(Self::CORE_NAME, CORE_FILE_ID),
            create_source_root(Self::ALLOC_NAME, ALLOC_FILE_ID),
            create_source_root(Self::STD_NAME, STD_FILE_ID),
        ];
        change.set_roots(self.source_roots.clone());

        // Add crate roots to the crate graph
        let my_crate_id = self.add_crate_from_name(DEFAULT_NAME, Self::LOCAL_FILE_ID);
        let core_crate_id = self.add_crate_from_name(Self::CORE_NAME, CORE_FILE_ID);
        let alloc_crate_id = self.add_crate_from_name(Self::ALLOC_NAME, ALLOC_FILE_ID);
        let std_crate_id = self.add_crate_from_name(Self::STD_NAME, STD_FILE_ID);

        // Add dependencies
        let core_dep = Dependency::new(CrateName::new(Self::CORE_NAME).unwrap(), core_crate_id);
        let alloc_dep = Dependency::new(CrateName::new(Self::ALLOC_NAME).unwrap(), alloc_crate_id);
        let std_dep = Dependency::new(CrateName::new(Self::STD_NAME).unwrap(), std_crate_id);

        self.crate_graph
            .add_dep(alloc_crate_id, core_dep.clone())
            .unwrap();
        self.crate_graph
            .add_dep(std_crate_id, core_dep.clone())
            .unwrap();
        self.crate_graph
            .add_dep(std_crate_id, alloc_dep.clone())
            .unwrap();

        self.crate_graph.add_dep(my_crate_id, core_dep).unwrap();
        self.crate_graph.add_dep(my_crate_id, alloc_dep).unwrap();
        self.crate_graph.add_dep(my_crate_id, std_dep).unwrap();

        change.set_crate_graph(self.crate_graph.clone());

        // Set file contents
        change.change_file(Self::LOCAL_FILE_ID, Some(Arc::new("".into())));
        change.change_file(
            CORE_FILE_ID,
            Some(Arc::new(core_lib + Self::CORE_LANG_IMPLS)),
        );
        change.change_file(
            ALLOC_FILE_ID,
            Some(Arc::new(alloc_lib + Self::ALLOC_LANG_IMPLS)),
        );
        change.change_file(STD_FILE_ID, Some(Arc::new(std_lib + Self::STD_LANG_IMPLS)));

        self.host.apply_change(change);
    }

    /// Load the given files to the local crate.
    ///
    /// File format is `Vec<[path, content]>`.
    #[wasm_bindgen(js_name = loadLocalFiles)]
    pub fn load_local_files(&mut self, files: JsValue) {
        self.set_local_files(serde_wasm_bindgen::from_value(files).unwrap());
    }

    /// Load the given dependency and its transitive dependencies.
    ///
    /// Returns an array of needed dependencies if a crate doesn't exist in state.
    #[wasm_bindgen(js_name = loadDependency)]
    pub fn load_dependency(
        &mut self,
        name: String,
        code: Option<String>,
        manifest: Option<String>,
        transitive: bool,
    ) -> JsValue {
        let mut change = Change::new();
        let manifest = Manifest::from_str(&manifest.unwrap_or(format!(
            r#"
[package]
name = "{name}"
version = "0.0.0""#
        )))
        .unwrap();

        let (file_id, crate_id) = match get_file_id(&name, &self.source_roots) {
            Some(file_id) => (
                *file_id,
                get_crate_id(&name, &self.source_roots, &self.crate_graph).unwrap(),
            ),
            None => {
                let file_id = self.next_file_id();

                // Add source root
                self.source_roots.push(create_source_root(&name, file_id));
                change.set_roots(self.source_roots.clone());

                // Add crate root
                let crate_id = self.add_crate(file_id, &manifest);
                if !transitive {
                    self.crate_graph
                        .add_dep(
                            Self::LOCAL_CRATE_ID,
                            Dependency::new(CrateName::new(&name).unwrap(), crate_id),
                        )
                        .unwrap();
                }

                (file_id, crate_id)
            }
        };

        // Load full crate
        if code.is_some() {
            // Add default dependencies
            for crate_name in [Self::CORE_NAME, Self::ALLOC_NAME, Self::STD_NAME] {
                let dep = Dependency::new(
                    CrateName::new(crate_name).unwrap(),
                    get_crate_id(crate_name, &self.source_roots, &self.crate_graph).unwrap(),
                );
                self.crate_graph.add_dep(crate_id, dep).unwrap();
            }

            // A crate first loaded empty has the stub manifest's features, none
            self.get_mut_crate_data(crate_id).cfg_options = Self::cfg_options(&manifest);

            // Set proc macros
            if proc_macro::get_is_proc_macro(&manifest) {
                let crate_data = self.get_mut_crate_data(crate_id);
                crate_data.is_proc_macro = true;
                crate_data.proc_macro = proc_macro::get_proc_macros(code.as_ref().unwrap());
            }
        }

        // Change file
        change.change_file(file_id, Some(Arc::new(code.unwrap_or_default())));

        // Handle transitive dependencies
        let mut needed_deps = vec![];
        for (dep_name, _) in manifest.dependencies {
            // Only snake_case crate names are allowed
            let dep_name = dep_name.replace('-', "_");

            // Get whether the dependency already exists
            match get_file_id(&dep_name, &self.source_roots) {
                Some(file_id) if !self.host.raw_database().file_text(*file_id).is_empty() => {
                    self.crate_graph
                        .add_dep(
                            crate_id,
                            Dependency::new(
                                CrateName::new(&dep_name).unwrap(),
                                get_crate_id(&dep_name, &self.source_roots, &self.crate_graph)
                                    .unwrap(),
                            ),
                        )
                        .unwrap();
                }
                _ => needed_deps.push(dep_name),
            }
        }
        let return_needed_deps = serde_wasm_bindgen::to_value(&needed_deps).unwrap();

        // Check whether the current dependency needs to be added to a previous dependency
        for (dep_name, deps) in &mut self.needed_deps {
            if let Some(index) = deps.iter().position(|dep_name| dep_name == &name) {
                self.crate_graph
                    .add_dep(
                        get_crate_id(dep_name, &self.source_roots, &self.crate_graph).unwrap(),
                        Dependency::new(CrateName::new(&name).unwrap(), crate_id),
                    )
                    .unwrap();

                deps.remove(index);
            }
        }

        // Store the needed deps to add dependency the next time this method is called
        self.needed_deps.insert(name, needed_deps);

        change.set_crate_graph(self.crate_graph.clone());
        self.host.apply_change(change);

        return_needed_deps
    }

    /// Update the current file.
    pub fn update(&mut self, path: String, content: String) -> JsValue {
        let file_id = match self.file_id_from_path(&VfsPath::new_virtual_path(path)) {
            Some(file_id) => file_id,
            None => {
                return serde_wasm_bindgen::to_value(&return_types::UpdateResult::default())
                    .unwrap()
            }
        };

        // Set the current file id
        self.file_id = file_id;

        // Set the file content
        {
            let mut change: Change = Change::new();

            // Append a new line to the content in order to fix cursor index out of bound panic when
            // importing when on the last character of the file.
            change.change_file(file_id, Some(Arc::new(format!("{content}\n"))));
            self.host.apply_change(change);
        }

        let line_index = self.analysis().file_line_index(file_id).unwrap();
        let highlights = self
            .analysis()
            .highlight(file_id)
            .unwrap()
            .into_iter()
            .map(|hl| return_types::Highlight {
                tag: Some(hl.highlight.tag.to_string()),
                range: to_proto::text_range(hl.range, &line_index),
            })
            .collect();

        let diagnostics = self
            .analysis()
            .diagnostics(
                &DiagnosticsConfig::default(),
                ide::AssistResolveStrategy::All,
                file_id,
            )
            .unwrap()
            .into_iter()
            .map(|d| {
                let return_types::Range {
                    start_line_number,
                    start_column,
                    end_line_number,
                    end_column,
                } = to_proto::text_range(d.range, &line_index);
                return_types::Diagnostic {
                    message: d.message,
                    severity: to_proto::severity(d.severity),
                    start_line_number,
                    start_column,
                    end_line_number,
                    end_column,
                }
            })
            .collect();

        serde_wasm_bindgen::to_value(&return_types::UpdateResult {
            diagnostics,
            highlights,
        })
        .unwrap()
    }

    /// Get inlay hints.
    #[wasm_bindgen(js_name = inlayHints)]
    pub fn inlay_hints(&self) -> JsValue {
        serde_wasm_bindgen::to_value(&self.inlay_hint_list()).unwrap()
    }

    /// Get completions.
    pub fn completions(&self, line_number: u32, column: u32) -> JsValue {
        serde_wasm_bindgen::to_value(&self.completion_items(line_number, column)).unwrap()
    }

    /// Get hover info.
    pub fn hover(&self, line_number: u32, column: u32) -> JsValue {
        serde_wasm_bindgen::to_value(&self.hover_info(line_number, column)).unwrap()
    }

    /// Get code lenses.
    #[wasm_bindgen(js_name = codeLenses)]
    pub fn code_lenses(&self) -> JsValue {
        let line_index = self.line_index();

        let results = self
            .analysis()
            .file_structure(self.file_id)
            .unwrap()
            .into_iter()
            .filter(|it| match it.kind {
                ide::StructureNodeKind::SymbolKind(kind) => matches!(
                    kind,
                    ide_db::SymbolKind::Trait
                        | ide_db::SymbolKind::Struct
                        | ide_db::SymbolKind::Enum
                ),
                ide::StructureNodeKind::Region => true,
            })
            .filter_map(|it| {
                let position = FilePosition {
                    file_id: self.file_id,
                    offset: it.node_range.start(),
                };
                let nav_info = self.analysis().goto_implementation(position).unwrap()?;

                let title = if nav_info.info.len() == 1 {
                    "1 implementation".into()
                } else {
                    format!("{} implementations", nav_info.info.len())
                };

                let positions = nav_info
                    .info
                    .iter()
                    .map(|target| target.focus_range.unwrap_or(target.full_range))
                    .map(|range| to_proto::text_range(range, &line_index))
                    .collect();

                Some(return_types::CodeLensSymbol {
                    range: to_proto::text_range(it.node_range, &line_index),
                    command: Some(return_types::Command {
                        id: "editor.action.showReferences".into(),
                        title,
                        positions,
                    }),
                })
            })
            .collect::<Vec<_>>();

        serde_wasm_bindgen::to_value(&results).unwrap()
    }

    /// Get references.
    pub fn references(&self, line_number: u32, column: u32, include_declaration: bool) -> JsValue {
        serde_wasm_bindgen::to_value(&self.reference_highlights(
            line_number,
            column,
            include_declaration,
        ))
        .unwrap()
    }

    /// Get prepare rename info.
    #[wasm_bindgen(js_name = prepareRename)]
    pub fn prepare_rename(&self, line_number: u32, column: u32) -> JsValue {
        let line_index = self.line_index();

        let pos = get_file_position(line_number, column, &line_index, self.file_id);
        let range_info = match self.analysis().prepare_rename(pos).unwrap() {
            Ok(refs) => refs,
            _ => return JsValue::NULL,
        };

        let range = to_proto::text_range(range_info.range, &line_index);
        let file_text = self.analysis().file_text(self.file_id).unwrap();
        let text = file_text[range_info.range].to_owned();

        serde_wasm_bindgen::to_value(&return_types::RenameLocation { range, text }).unwrap()
    }

    /// Get rename info.
    pub fn rename(&self, line_number: u32, column: u32, new_name: &str) -> JsValue {
        serde_wasm_bindgen::to_value(&self.rename_edits(line_number, column, new_name)).unwrap()
    }

    /// Get signature help.
    #[wasm_bindgen(js_name = signatureHelp)]
    pub fn signature_help(&self, line_number: u32, column: u32) -> JsValue {
        let line_index = self.line_index();

        let pos = get_file_position(line_number, column, &line_index, self.file_id);
        let call_info = match self.analysis().call_info(pos) {
            Ok(Some(call_info)) => call_info,
            _ => return JsValue::NULL,
        };

        let active_parameter = call_info.active_parameter;
        let sig_info = to_proto::signature_information(call_info);

        let result = return_types::SignatureHelp {
            signatures: [sig_info],
            active_signature: 0,
            active_parameter,
        };
        serde_wasm_bindgen::to_value(&result).unwrap()
    }

    /// Get definition.
    pub fn definition(&self, line_number: u32, column: u32) -> JsValue {
        serde_wasm_bindgen::to_value(&self.definition_links(line_number, column)).unwrap()
    }

    /// Get type definition.
    #[wasm_bindgen(js_name = typeDefinition)]
    pub fn type_definition(&self, line_number: u32, column: u32) -> JsValue {
        let line_index = self.line_index();

        let pos = get_file_position(line_number, column, &line_index, self.file_id);
        let nav_info = match self.analysis().goto_type_definition(pos) {
            Ok(Some(nav_info)) => nav_info,
            _ => return JsValue::NULL,
        };

        let res = self.location_links(nav_info, &line_index);
        serde_wasm_bindgen::to_value(&res).unwrap()
    }

    /// Get document symbols.
    #[wasm_bindgen(js_name = documentSymbols)]
    pub fn document_symbols(&self) -> JsValue {
        let line_index = self.line_index();

        let struct_nodes = match self.analysis().file_structure(self.file_id) {
            Ok(struct_nodes) => struct_nodes,
            _ => return JsValue::NULL,
        };

        let mut parents = Vec::new();
        for symbol in struct_nodes {
            let doc_symbol = return_types::DocumentSymbol {
                name: symbol.label.clone(),
                detail: symbol.detail.unwrap_or(symbol.label),
                kind: to_proto::symbol_kind(symbol.kind),
                range: to_proto::text_range(symbol.node_range, &line_index),
                children: None,
                tags: [if symbol.deprecated {
                    return_types::SymbolTag::Deprecated
                } else {
                    return_types::SymbolTag::None
                }],
                container_name: None,
                selection_range: to_proto::text_range(symbol.navigation_range, &line_index),
            };
            parents.push((doc_symbol, symbol.parent));
        }

        let mut res = Vec::new();
        while let Some((node, parent)) = parents.pop() {
            match parent {
                None => res.push(node),
                Some(i) => {
                    let children = &mut parents[i].0.children;
                    if children.is_none() {
                        *children = Some(Vec::new());
                    }
                    children.as_mut().unwrap().push(node);
                }
            }
        }

        serde_wasm_bindgen::to_value(&res).unwrap()
    }

    /// Get type formatting.
    #[wasm_bindgen(js_name = typeFormatting)]
    pub fn type_formatting(&self, line_number: u32, column: u32, ch: char) -> JsValue {
        let line_index = self.line_index();

        let mut pos = get_file_position(line_number, column, &line_index, self.file_id);
        pos.offset -= TextSize::of('.');

        let edit = self.analysis().on_char_typed(pos, ch);

        let (_file, edit) = match edit {
            Ok(Some(it)) => it.source_file_edits.into_iter().next().unwrap(),
            _ => return JsValue::NULL,
        };

        let change = to_proto::text_edits(edit, &line_index);
        serde_wasm_bindgen::to_value(&change).unwrap()
    }

    /// Get folding ranges.
    #[wasm_bindgen(js_name = foldingRanges)]
    pub fn folding_ranges(&self) -> JsValue {
        let line_index = self.line_index();

        if let Ok(folds) = self.analysis().folding_ranges(self.file_id) {
            let res = folds
                .into_iter()
                .map(|fold| to_proto::folding_range(fold, &line_index))
                .collect::<Vec<_>>();
            serde_wasm_bindgen::to_value(&res).unwrap()
        } else {
            JsValue::NULL
        }
    }

    /// Get go to implementation info.
    #[wasm_bindgen(js_name = goToImplementation)]
    pub fn go_to_implementation(&self, line_number: u32, column: u32) -> JsValue {
        let line_index = self.line_index();

        let pos = get_file_position(line_number, column, &line_index, self.file_id);
        let nav_info = match self.analysis().goto_implementation(pos) {
            Ok(Some(it)) => it,
            _ => return JsValue::NULL,
        };

        let res = self.location_links(nav_info, &line_index);
        serde_wasm_bindgen::to_value(&res).unwrap()
    }
}

impl WorldState {
    /// `core` library name
    const CORE_NAME: &str = "core";

    /// `alloc` library name
    const ALLOC_NAME: &str = "alloc";

    /// `std` library name
    const STD_NAME: &str = "std";

    /// Empty impls that mark `core` as a crate with inherent methods of the primitive types.
    ///
    /// Rust Analyzer looks for these methods only in the crates where an `impl` has the type's
    /// `lang` attribute, and then reads every `impl` there. The standard library dropped
    /// these attributes for `rustc_coherence_is_core` and `rustc_allow_incoherent_impl`, which this
    /// version of Rust Analyzer does not know. Appended, so offsets in the library stay the same.
    const CORE_LANG_IMPLS: &str = r#"
#[lang = "str"] impl str {}
#[lang = "slice"] impl<T> [T] {}
#[lang = "array"] impl<T, const N: usize> [T; N] {}
#[lang = "const_ptr"] impl<T: ?Sized> *const T {}
#[lang = "mut_ptr"] impl<T: ?Sized> *mut T {}
#[lang = "bool"] impl bool {}
#[lang = "char"] impl char {}
#[lang = "f32"] impl f32 {}
#[lang = "f64"] impl f64 {}
#[lang = "i8"] impl i8 {}
#[lang = "i16"] impl i16 {}
#[lang = "i32"] impl i32 {}
#[lang = "i64"] impl i64 {}
#[lang = "i128"] impl i128 {}
#[lang = "isize"] impl isize {}
#[lang = "u8"] impl u8 {}
#[lang = "u16"] impl u16 {}
#[lang = "u32"] impl u32 {}
#[lang = "u64"] impl u64 {}
#[lang = "u128"] impl u128 {}
#[lang = "usize"] impl usize {}
"#;

    /// Same as [`Self::CORE_LANG_IMPLS`], for the methods `alloc` adds, such as `to_uppercase`.
    const ALLOC_LANG_IMPLS: &str = r#"
#[lang = "str_alloc"] impl str {}
#[lang = "slice_alloc"] impl<T> [T] {}
"#;

    /// Same as [`Self::CORE_LANG_IMPLS`], for the methods `std` adds, such as `powi`.
    const STD_LANG_IMPLS: &str = r#"
#[lang = "f32_runtime"] impl f32 {}
#[lang = "f64_runtime"] impl f64 {}
"#;

    /// Default local file id.
    const LOCAL_FILE_ID: FileId = FileId(0);

    /// Default local crate id.
    const LOCAL_CRATE_ID: CrateId = CrateId(0);

    /// Get the current analysis.
    fn analysis(&self) -> Analysis {
        self.host.analysis()
    }

    /// Get the current line index.
    fn line_index(&self) -> Arc<LineIndex> {
        self.analysis().file_line_index(self.file_id).unwrap()
    }

    /// Replace the files of the local crate; the host-testable part of `load_local_files`.
    fn set_local_files(&mut self, files: Vec<[String; 2]>) {
        let mut change = Change::new();
        let mut file_set = FileSet::default();
        // `next_file_id` reads `source_roots`, which this loop does not update until it ends
        let mut next_file_id = self.next_file_id();

        // The highest `src/lib.rs`, not any `lib.rs`: two files under one id would share a text
        let crate_root = files
            .iter()
            .map(|[path, _]| path)
            .filter(|path| path.ends_with("/src/lib.rs"))
            .min_by_key(|path| path.matches('/').count())
            .cloned();

        for [path, content] in files {
            let is_crate_root = Some(&path) == crate_root.as_ref();
            let path = VfsPath::new_virtual_path(path);
            let file_id = if is_crate_root {
                Self::LOCAL_FILE_ID
            } else {
                // Only the local files: a dependency can have the same path
                self.source_roots[0]
                    .file_for_path(&path)
                    .copied()
                    // The last crate root, now below a higher one
                    .filter(|file_id| *file_id != Self::LOCAL_FILE_ID)
                    .unwrap_or_else(|| {
                        let file_id = next_file_id;
                        next_file_id = FileId(file_id.0 + 1);
                        file_id
                    })
            };
            file_set.insert(file_id, path);
            change.change_file(file_id, Some(Arc::new(content)));
        }

        // `src/lib.rs` stays the crate root when the project has none (deleted, renamed). Its last
        // text must go: a `mod x;` left in it is looked up next to a file the set no longer has,
        // which panics on the next question about any file.
        if file_set.path_for_file(&Self::LOCAL_FILE_ID).is_none() {
            change.change_file(Self::LOCAL_FILE_ID, Some(Arc::default()));
        }

        self.source_roots[0] = SourceRoot::new_local(file_set);
        change.set_roots(self.source_roots.clone());
        self.host.apply_change(change);
    }

    /// Get completions as Rust values, which a host test can read, unlike a `JsValue`.
    fn completion_items(
        &self,
        line_number: u32,
        column: u32,
    ) -> Option<Vec<return_types::CompletionItem>> {
        let line_index = self.line_index();

        let pos = get_file_position(line_number, column, &line_index, self.file_id);
        let items = self
            .analysis()
            .completions(&self.completion_config, pos)
            .unwrap()?;

        Some(
            items
                .into_iter()
                .map(|item| to_proto::completion_item(item, &line_index))
                .collect(),
        )
    }

    /// Get hover info as a Rust value, which a host test can read, unlike a `JsValue`.
    fn hover_info(&self, line_number: u32, column: u32) -> Option<return_types::Hover> {
        let line_index = self.line_index();
        let offset = get_offset(line_number, column, &line_index)?;
        let hover_result = self
            .analysis()
            .hover(
                &HoverConfig {
                    links_in_hover: true,
                    documentation: Some(HoverDocFormat::Markdown),
                },
                ide::FileRange {
                    file_id: self.file_id,
                    range: ide::TextRange::new(offset, offset),
                },
            )
            .unwrap()?;

        Some(return_types::Hover {
            contents: vec![to_proto::markdown_string(
                hover_result.info.markup.as_str(),
            )],
            range: to_proto::text_range(hover_result.range, &line_index),
        })
    }

    /// Get inlay hints as Rust values, which a host test can read, unlike a `JsValue`.
    fn inlay_hint_list(&self) -> Vec<return_types::InlayHint> {
        let line_index = self.line_index();
        self.analysis()
            .inlay_hints(
                &InlayHintsConfig {
                    type_hints: true,
                    parameter_hints: true,
                    chaining_hints: true,
                    hide_named_constructor_hints: true,
                    render_colons: true,
                    max_length: Some(25),
                },
                self.file_id,
                None,
            )
            .unwrap()
            .into_iter()
            .map(|ih| return_types::InlayHint {
                label: Some(ih.label.to_string()),
                hint_type: match ih.kind {
                    InlayKind::TypeHint | InlayKind::ChainingHint => {
                        return_types::InlayHintType::Type
                    }
                    InlayKind::ParameterHint => return_types::InlayHintType::Parameter,
                },
                range: to_proto::text_range(ih.range, &line_index),
            })
            .collect()
    }

    /// Get references as Rust values, which a host test can read, unlike a `JsValue`.
    fn reference_highlights(
        &self,
        line_number: u32,
        column: u32,
        include_declaration: bool,
    ) -> Option<Vec<return_types::Highlight>> {
        let line_index = self.line_index();

        let pos = get_file_position(line_number, column, &line_index, self.file_id);
        let search_scope = Some(SearchScope::single_file(self.file_id));
        let ref_results = self.analysis().find_all_refs(pos, search_scope).unwrap()?;

        let mut res = vec![];
        for ref_result in ref_results {
            if include_declaration {
                let declaration = ref_result
                    .declaration
                    .filter(|it| self.is_local_file(it.nav.file_id));
                if let Some(r) = declaration {
                    let r = r.nav.focus_range.unwrap_or(r.nav.full_range);
                    res.push(return_types::Highlight {
                        tag: None,
                        range: to_proto::text_range(r, &line_index),
                    });
                }
            }
            ref_result.references.iter().for_each(|(_id, ranges)| {
                for (r, _) in ranges {
                    res.push(return_types::Highlight {
                        tag: None,
                        range: to_proto::text_range(*r, &line_index),
                    });
                }
            });
        }

        Some(res)
    }

    /// Get rename edits as Rust values, which a host test can read, unlike a `JsValue`.
    fn rename_edits(
        &self,
        line_number: u32,
        column: u32,
        new_name: &str,
    ) -> Option<Vec<return_types::TextEdit>> {
        let line_index = self.line_index();

        let pos = get_file_position(line_number, column, &line_index, self.file_id);
        let change = self.analysis().rename(pos, new_name).unwrap().ok()?;

        // The editor applies every edit to the open file, so an edit in a library would land there
        if change
            .source_file_edits
            .keys()
            .any(|id| !self.is_local_file(*id))
        {
            return None;
        }

        Some(
            change
                .source_file_edits
                .iter()
                .flat_map(|(_, edit)| edit.iter())
                .map(|atom: &Indel| to_proto::text_edit(atom, &line_index))
                .collect(),
        )
    }

    /// Get definition links as Rust values, which a host test can read, unlike a `JsValue`.
    fn definition_links(
        &self,
        line_number: u32,
        column: u32,
    ) -> Option<Vec<return_types::LocationLink>> {
        let line_index = self.line_index();

        let pos = get_file_position(line_number, column, &line_index, self.file_id);
        let nav_info = self.analysis().goto_definition(pos).unwrap()?;

        Some(self.location_links(nav_info, &line_index))
    }

    /// Convert navigation targets to links, without the targets in a library: the editor resolves
    /// every link in the open file.
    fn location_links(
        &self,
        mut nav_info: RangeInfo<Vec<NavigationTarget>>,
        line_index: &LineIndex,
    ) -> Vec<return_types::LocationLink> {
        nav_info.info.retain(|nav| self.is_local_file(nav.file_id));
        to_proto::location_links(nav_info, line_index)
    }

    /// Get whether the file belongs to the user's project, not to a library.
    fn is_local_file(&self, file_id: FileId) -> bool {
        self.source_roots
            .first()
            .map_or(false, |root| root.path_for_file(&file_id).is_some())
    }

    /// Get the last file id from source roots.
    fn last_file_id(&self) -> FileId {
        FileId(
            self.source_roots
                .iter()
                .flat_map(|root| root.iter().map(|file_id| file_id.0))
                .max()
                .unwrap_or_default(),
        )
    }

    /// Get the next file id.
    fn next_file_id(&self) -> FileId {
        FileId(self.last_file_id().0 + 1)
    }

    /// Get the file id from the given path.
    fn file_id_from_path(&self, path: &VfsPath) -> Option<FileId> {
        if self.source_roots.len() == 0 {
            return Some(Self::LOCAL_FILE_ID);
        }

        self.source_roots
            .iter()
            .find_map(|root| root.file_for_path(path))
            .map(|file_id| *file_id)
    }

    /// Add crate root based on the manifest file.
    fn add_crate(&mut self, file_id: FileId, manifest: &Manifest) -> CrateId {
        self.crate_graph.add_crate_root(
            file_id,
            match manifest.package().edition.get() {
                Ok(edition) => match edition {
                    cargo_toml::Edition::E2015 => Edition::Edition2015,
                    cargo_toml::Edition::E2018 => Edition::Edition2021,
                    cargo_toml::Edition::E2021 => Edition::Edition2021,
                },
                Err(_) => Edition::Edition2021,
            },
            Some(CrateDisplayName::from_canonical_name(
                manifest.package().name.to_owned(),
            )),
            manifest
                .package()
                .version
                .get()
                .map(|version| version.to_owned())
                .ok(),
            Self::cfg_options(manifest),
            Default::default(),
            Env::default(),
            vec![],
            proc_macro::get_is_proc_macro(&manifest),
            CrateOrigin::default(),
        )
    }

    /// Get the cfg options of a crate, with the features its manifest enables.
    fn cfg_options(manifest: &Manifest) -> CfgOptions {
        let mut cfg = CfgOptions::default();
        cfg.insert_atom("unix".into());
        cfg.insert_key_value("target_arch".into(), "x86_64".into());
        cfg.insert_key_value("target_pointer_width".into(), "64".into());
        for feature in get_enabled_features(manifest) {
            cfg.insert_key_value("feature".into(), feature.into());
        }
        cfg
    }

    /// Add crate root from its name.
    fn add_crate_from_name<D: Display>(&mut self, name: D, file_id: FileId) -> CrateId {
        self.add_crate(
            file_id,
            Manifest::from_str(&format!(
                r#"
[package]
name = "{name}"
version = "0.0.0"
"#
            ))
            .as_ref()
            .unwrap(),
        )
    }

    /// Get mutable reference to the crate data.
    fn get_mut_crate_data(&self, crate_id: CrateId) -> &mut CrateData {
        let ptr = &self.crate_graph[crate_id] as *const CrateData as *mut CrateData;

        // SAFETY: Undefined Behavior.
        //
        // From https://doc.rust-lang.org/nomicon/transmutes.html
        // Transmuting an `&` to `&mut` is Undefined Behavior. While certain usages may appear
        // safe, note that the Rust optimizer is free to assume that a shared reference won't
        // change through its lifetime and thus such transmutation will run afoul of those
        // assumptions. So:
        // - Transmuting an `&` to `&mut` is *always* Undefined Behavior.
        // - No you can't do it.
        // - No you're not special.
        //
        // Problem is that there is no way to get a mutable reference to the underlying `CrateData`
        // and creating a new crate graph each time a small change in the `CrateData` happens is
        // not a viable option in browsers because of how long it takes to initialize after such
        // changes.
        //
        // For example, playground currently allows one local crate at a time, and all local crates
        // have the same settings/dependencies. Instead of adding a new local crate for each
        // workspace change, and thus creating a new crate graph each time, we change the display
        // name of the current crate. This has been tested to work without any noticable problems
        // and because nothing else depends on this code, this is going to be the solution until
        // if/when we decide to support multiple local crates(workspace) in playground.
        unsafe { &mut *ptr }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hovers_after_an_emoji() {
        let text = "fn main() { let s = \"\u{1F389}\"; s; }\n";
        let before = &text[..text.find("s; }").unwrap()];
        let column = before.encode_utf16().count() as u32 + 1;

        let mut state = WorldState::new();
        state.load_default_crates(String::new(), String::new(), String::new());
        let mut change = Change::new();
        change.change_file(WorldState::LOCAL_FILE_ID, Some(Arc::new(text.into())));
        state.host.apply_change(change);

        let range = state.hover_info(1, column).unwrap().range;
        assert_eq!((range.start_column, range.end_column), (column, column + 1));
    }

    const LIB: &str = "/src/lib.rs";
    const A: &str = "/src/a.rs";
    const HINTED: &str = "mod x; fn f() { let n = 1u8; }";

    fn file(path: &str, text: &str) -> [String; 2] {
        [path.into(), text.into()]
    }

    /// A state holding `files`, with `open` as the current file
    fn state_with(files: Vec<[String; 2]>, open: &str) -> WorldState {
        let mut state = WorldState::new();
        state.load_default_crates(String::new(), String::new(), String::new());
        state.set_local_files(files);
        state.file_id = id_of(&state, open);
        state
    }

    #[test]
    fn has_hints_for_a_held_file() {
        let state = state_with(vec![file(LIB, "mod a;"), file(A, HINTED)], A);
        assert_eq!(state.inlay_hint_list().len(), 1);
    }

    /// The current file was deleted
    #[test]
    fn has_no_hints_once_the_current_file_is_gone() {
        let mut state = state_with(vec![file(LIB, "mod a;"), file(A, HINTED)], A);
        state.set_local_files(vec![file(LIB, "mod a;")]);
        assert_eq!(state.inlay_hint_list().len(), 0);
    }

    /// `lib.rs` was deleted, and the user asks about another file
    #[test]
    fn answers_for_a_held_file_once_lib_is_gone() {
        let mut state = state_with(vec![file(LIB, "mod a;"), file(A, HINTED)], A);
        state.set_local_files(vec![file(A, HINTED)]);
        state.inlay_hint_list();
        state.hover_info(1, 1);
        // `update` asks for these on every edit
        let config = DiagnosticsConfig::default();
        let resolve = ide::AssistResolveStrategy::All;
        let analysis = state.analysis();
        analysis.diagnostics(&config, resolve, state.file_id).unwrap();
    }

    /// `lib.rs` came back, for example renamed there and back
    #[test]
    fn has_hints_once_lib_is_back() {
        let mut state = state_with(vec![file(LIB, HINTED)], LIB);
        state.set_local_files(vec![]);
        state.set_local_files(vec![file(LIB, HINTED)]);
        assert_eq!(state.inlay_hint_list().len(), 1);
    }

    /// `lib.rs` was deleted while it was the current file
    #[test]
    fn has_no_hints_once_lib_is_gone() {
        let mut state = state_with(vec![file(LIB, HINTED), file(A, "")], LIB);
        state.set_local_files(vec![file(A, "")]);
        assert_eq!(state.inlay_hint_list().len(), 0);
    }

    const NESTED_LIB: &str = "/src/utils/lib.rs";
    const PROGRAM_LIB: &str = "/programs/p/src/lib.rs";

    fn id_of(state: &WorldState, path: &str) -> FileId {
        let path = VfsPath::new_virtual_path(path.into());
        state.file_id_from_path(&path).unwrap()
    }

    #[test]
    fn keeps_the_text_of_lib_next_to_a_nested_lib() {
        let state = state_with(vec![file(LIB, HINTED), file(NESTED_LIB, "")], LIB);
        assert_eq!(state.inlay_hint_list().len(), 1);
    }

    #[test]
    fn keeps_the_text_of_a_nested_lib() {
        let files = vec![file(NESTED_LIB, HINTED), file(LIB, "mod utils { mod lib; }")];
        let state = state_with(files, NESTED_LIB);
        assert_eq!(state.inlay_hint_list().len(), 1);
    }

    #[test]
    fn has_no_crate_root_with_only_a_nested_lib() {
        let state = state_with(vec![file(NESTED_LIB, "")], NESTED_LIB);
        assert_ne!(state.file_id, WorldState::LOCAL_FILE_ID);
    }

    /// An Anchor workspace layout
    #[test]
    fn takes_the_lib_of_a_program_as_the_crate_root() {
        let state = state_with(vec![file(PROGRAM_LIB, "")], PROGRAM_LIB);
        assert_eq!(state.file_id, WorldState::LOCAL_FILE_ID);
    }

    /// `src/lib.rs` was created in a project whose crate root was a program's
    #[test]
    fn moves_the_crate_root_to_a_new_lib_higher_up() {
        let mut state = state_with(vec![file(PROGRAM_LIB, "")], PROGRAM_LIB);
        state.set_local_files(vec![file(LIB, ""), file(PROGRAM_LIB, "")]);
        assert_eq!(id_of(&state, LIB), WorldState::LOCAL_FILE_ID);
        assert_ne!(id_of(&state, PROGRAM_LIB), WorldState::LOCAL_FILE_ID);
    }

    /// A dependency's root is `/<crate>/src/lib.rs`, a path a project can have too
    #[test]
    fn keeps_a_dependency_apart_from_a_local_file_at_its_path() {
        const CORE_LIB: &str = "/core/src/lib.rs";
        let mut state = WorldState::new();
        state.load_default_crates(String::new(), String::new(), String::new());
        let core = id_of(&state, CORE_LIB);
        state.set_local_files(vec![file(LIB, ""), file(CORE_LIB, "")]);
        assert_ne!(id_of(&state, CORE_LIB), core);
    }

    /// Create a state with the given default crates and `text` as the open file.
    fn state_with_crates(crates: [&str; 3], text: &str) -> WorldState {
        let [core_lib, alloc_lib, std_lib] = crates.map(String::from);
        let mut state = WorldState::new();
        state.load_default_crates(core_lib, alloc_lib, std_lib);
        let mut change = Change::new();
        change.change_file(WorldState::LOCAL_FILE_ID, Some(Arc::new(text.into())));
        state.host.apply_change(change);
        state
    }

    /// Complete after `receiver.` in `main`, with the given default crates, and get the labels.
    fn complete_method(crates: [&str; 3], receiver: &str) -> Vec<String> {
        let line = format!("fn main() {{ let s = \"ab\"; {receiver}.");
        state_with_crates(crates, &format!("{line} }}\n"))
            .completion_items(1, line.len() as u32 + 1)
            .unwrap()
            .into_iter()
            .map(|item| item.label)
            .collect()
    }

    #[test]
    fn completes_the_methods_of_primitive_types() {
        // As in the generated crates: no `impl` of a primitive type carries a `lang` attribute
        let core_lib = "
            impl str { pub fn in_core(&self) {} }
            impl<T> [T] { pub fn in_core(&self) {} }
            impl<T, const N: usize> [T; N] { pub fn in_core(&self) {} }
            impl<T: ?Sized> *const T { pub fn in_core(self) {} }
            impl<T: ?Sized> *mut T { pub fn in_core(self) {} }
            impl bool { pub fn in_core(self) {} }
            impl char { pub fn in_core(self) {} }
            impl f32 { pub fn in_core(self) {} }
            impl f64 { pub fn in_core(self) {} }
            macro_rules! ints { ($($t:ty)*) => { $(impl $t { pub fn in_core(self) {} })* } }
            ints! { i8 i16 i32 i64 i128 isize u8 u16 u32 u64 u128 usize }
        ";
        let alloc_lib = "
            impl str { pub fn in_alloc(&self) {} }
            impl<T> [T] { pub fn in_alloc(&self) {} }
        ";
        let std_lib = "
            impl f32 { pub fn in_std(self) {} }
            impl f64 { pub fn in_std(self) {} }
        ";

        let mut missing = vec![];
        for (receiver, methods) in [
            ("s", &["in_core", "in_alloc"][..]),
            ("(&[1u8] as &[u8])", &["in_core", "in_alloc"]),
            ("[1u8]", &["in_core"]),
            ("(s as *const str)", &["in_core"]),
            ("(s as *mut str)", &["in_core"]),
            ("true", &["in_core"]),
            ("'a'", &["in_core"]),
            ("1f32", &["in_core", "in_std"]),
            ("1f64", &["in_core", "in_std"]),
            ("1i8", &["in_core"]),
            ("1i16", &["in_core"]),
            ("1i32", &["in_core"]),
            ("1i64", &["in_core"]),
            ("1i128", &["in_core"]),
            ("1isize", &["in_core"]),
            ("1u8", &["in_core"]),
            ("1u16", &["in_core"]),
            ("1u32", &["in_core"]),
            ("1u64", &["in_core"]),
            ("1u128", &["in_core"]),
            ("1usize", &["in_core"]),
        ] {
            let labels = complete_method([core_lib, alloc_lib, std_lib], receiver);
            for method in methods {
                if !labels.iter().any(|label| label.starts_with(method)) {
                    missing.push(format!("{receiver}.{method}"));
                }
            }
        }

        assert!(missing.is_empty(), "missing: {missing:?}");
    }

    #[test]
    fn keeps_library_targets_out_of_the_open_file() {
        let core_lib = "impl str { pub fn in_core(&self) {} }";
        let text = "fn local() {} fn main() { local(); \"ab\".in_core(); }\n";
        let state = state_with_crates([core_lib, "", ""], text);
        let local = text.find("local();").unwrap() as u32 + 1;
        let library = text.find("in_core").unwrap() as u32 + 1;

        assert_eq!(state.rename_edits(1, local, "new_name").unwrap().len(), 2);
        assert!(state.rename_edits(1, library, "new_name").is_none());
        assert_eq!(state.definition_links(1, local).unwrap().len(), 1);
        assert!(state.definition_links(1, library).unwrap().is_empty());
        let references = |column| state.reference_highlights(1, column, true).unwrap().len();
        assert_eq!((references(local), references(library)), (2, 1));
    }
}
