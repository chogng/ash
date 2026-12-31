use std::collections::HashMap;
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::OnceLock;

use tree_sitter::Language;
use tree_sitter::Parser;
use tree_sitter::Query;

use crate::SyntaxError;

include!("languages.generated.rs");

pub(crate) struct LanguageConfiguration {
    pub(crate) folding: &'static ash_language::FoldingRules,
    pub(crate) highlights: Query,
    pub(crate) tags: Query,
    pub(crate) folds: Query,
    pub(crate) editor_highlights: Query,
    pub(crate) editor_brackets: Query,
    pub(crate) injections: Option<Query>,
}

impl LanguageConfiguration {
    pub(crate) fn load(
        syntax_language: SyntaxLanguage,
        parser: &mut Parser,
    ) -> Result<Arc<Self>, SyntaxError> {
        #[cfg(ash_desktop_native_grammars)]
        crate::desktop_grammars::prepare(syntax_language).map_err(|reason| {
            SyntaxError::NativeGrammarUnavailable {
                language: syntax_language,
                reason,
            }
        })?;
        let definition = definition(syntax_language);
        parser
            .set_language(&definition.language)
            .map_err(|source| SyntaxError::Language {
                language: syntax_language,
                source,
            })?;
        // Queries are immutable; documents own their parsers and query cursors. Compiling
        // these for every file makes directory refresh and watcher shutdown unbounded in practice.
        static CONFIGURATIONS: OnceLock<
            Mutex<HashMap<SyntaxLanguage, Arc<LanguageConfiguration>>>,
        > = OnceLock::new();
        let key = if syntax_language == SyntaxLanguage::Javascriptreact {
            SyntaxLanguage::Javascript
        } else {
            syntax_language
        };
        let mut cached = CONFIGURATIONS
            .get_or_init(|| Mutex::new(HashMap::new()))
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Some(configuration) = cached.get(&key) {
            return Ok(Arc::clone(configuration));
        }
        let configuration = Arc::new(definition.compile(syntax_language)?);
        cached.insert(key, Arc::clone(&configuration));
        Ok(configuration)
    }
}

struct LanguageDefinition {
    language: Language,
    highlights: &'static str,
    // Resolve upstream bundle queries only when compiling an uncached configuration.
    tags: fn() -> String,
    editor_highlights: &'static str,
    injections: &'static str,
    folds: &'static str,
}

impl LanguageDefinition {
    fn compile(
        &self,
        syntax_language: SyntaxLanguage,
    ) -> Result<LanguageConfiguration, SyntaxError> {
        let language = &self.language;
        let snapshot_queries = || {
            let highlights = query(syntax_language, language, "highlights", self.highlights)?;
            let tags = query(syntax_language, language, "tags", &(self.tags)())?;
            Ok::<_, SyntaxError>((highlights, tags))
        };
        // Tags alone can cost more than all editor queries for TypeScript. Use one
        // helper on a cache miss and publish only a fully validated configuration.
        std::thread::scope(|scope| {
            let snapshot = std::thread::Builder::new().spawn_scoped(scope, snapshot_queries);
            let editor_highlights = query(
                syntax_language,
                language,
                "editor highlights",
                self.editor_highlights,
            )?;
            let editor_brackets = self.bracket_query(syntax_language)?;
            let injections = if self.injections.is_empty() {
                None
            } else {
                Some(query(
                    syntax_language,
                    language,
                    "injections",
                    self.injections,
                )?)
            };
            let folds = query(syntax_language, language, "folds", self.folds)?;
            let (highlights, tags) = match snapshot {
                Ok(worker) => worker
                    .join()
                    .unwrap_or_else(|error| std::panic::resume_unwind(error))?,
                Err(_) => snapshot_queries()?,
            };
            Ok(LanguageConfiguration {
                folding: ash_language::folding_rules(syntax_language.editor_id()),
                highlights,
                tags,
                editor_highlights,
                folds,
                editor_brackets,
                injections,
            })
        })
    }

    fn bracket_query(&self, syntax_language: SyntaxLanguage) -> Result<Query, SyntaxError> {
        let language = &self.language;
        // Grammars expose different punctuation sets. Include only complete bracket pairs
        // actually present in this grammar; named string/comment nodes are never brackets.
        let mut brackets = Vec::new();
        for (open, close) in [("(", ")"), ("[", "]"), ("{", "}")] {
            if language.id_for_node_kind(open, false) != 0
                && language.id_for_node_kind(close, false) != 0
            {
                brackets.push(format!("\"{open}\" \"{close}\""));
            }
        }
        let bracket_source = if brackets.is_empty() {
            String::new()
        } else {
            format!("[{}] @bracket", brackets.join(" "))
        };
        query(
            syntax_language,
            language,
            "editor brackets",
            &bracket_source,
        )
    }
}

fn query(
    syntax_language: SyntaxLanguage,
    language: &Language,
    query_name: &'static str,
    source: &str,
) -> Result<Query, SyntaxError> {
    Query::new(language, source).map_err(|source| SyntaxError::Query {
        language: syntax_language,
        query_name,
        source,
    })
}

#[cfg(test)]
#[path = "language_tests.rs"]
mod tests;
