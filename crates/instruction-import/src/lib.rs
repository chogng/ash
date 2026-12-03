//! Converts external instruction plans into reviewed, directory-scoped Ash file writes.

use ash_file_access::Authorization;
use ash_file_access::Dir;
use ash_file_access::Permission;
use ash_file_system::FileSystem;
use ash_file_system::FileSystemError;
use ash_file_system::FileWriteCondition;
use external_agent_migration::AgentImportLocation;
pub use external_agent_migration::ExternalAgent;
use external_agent_migration::ExternalInstruction;
use external_agent_migration::ExternalInstructionKind;
use external_agent_migration::ExternalInstructionLoad;
pub use external_agent_migration::ImportScope;
use external_agent_migration::MigrationItemDetail;
use std::collections::BTreeMap;
use std::collections::BTreeSet;
use std::path::Component;
use std::path::Path;
use std::path::PathBuf;

pub const MAX_IMPORT_ITEMS: usize = 128;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ImportStatus {
    Ready,
    Unchanged,
    Conflict,
    Unsupported,
    Imported,
    Failed,
}

#[derive(Debug)]
pub struct ImportItem {
    pub source: String,
    pub target: String,
    pub content: String,
    pub status: ImportStatus,
    pub message: Option<String>,
}

pub struct ImportDiagnostic {
    pub path: String,
    pub message: String,
}

pub struct ImportPreview {
    pub target_directory: PathBuf,
    pub digest: String,
    pub items: Vec<ImportItem>,
    pub diagnostics: Vec<ImportDiagnostic>,
}

/// Only a freshly prepared import can be checked against a previously approved digest.
pub struct InstructionImport(ImportPreview);

pub enum ReviewOutcome {
    Blocked(Vec<ImportItem>),
    Ready(ReviewedImport),
}

pub struct ReviewedImport {
    target_directory: PathBuf,
    items: Vec<ImportItem>,
}

#[derive(Debug)]
pub struct StalePreview;

#[derive(Debug)]
pub enum PreviewError {
    InvalidSelection,
    UnsupportedSource,
    SourceAccess,
    Discovery(external_agent_migration::AgentImportError),
    TargetDirectory(FileSystemError),
    Conversion(serde_saphyr::SerializeError),
    Digest(serde_json::Error),
}

impl InstructionImport {
    pub fn prepare(
        scope: ImportScope,
        agent: ExternalAgent,
        sources: &[String],
        authorization: &Authorization,
        target_dir: &Dir,
        files: &dyn FileSystem,
        browsing: &dyn FileSystem,
    ) -> Result<Self, PreviewError> {
        let target_root = target_dir.canonical_path();
        let rules = match scope {
            ImportScope::Project => ash_instructions::DIRECTORY_INSTRUCTIONS,
            ImportScope::User => ash_instructions::USER_INSTRUCTIONS,
        };
        let root = authorization.dir().canonical_path();
        let location = match (scope, agent) {
            (ImportScope::User, ExternalAgent::Claude) => AgentImportLocation::claude_user(root),
            (ImportScope::User, ExternalAgent::Codex) => AgentImportLocation::codex_user(root),
            (ImportScope::User, ExternalAgent::Copilot | ExternalAgent::Cursor) => {
                return Err(PreviewError::UnsupportedSource);
            }
            (ImportScope::Project, ExternalAgent::Copilot) => {
                AgentImportLocation::copilot_project(root)
            }
            (ImportScope::Project, ExternalAgent::Claude) => {
                AgentImportLocation::claude_project(root)
            }
            (ImportScope::Project, ExternalAgent::Codex) => {
                AgentImportLocation::codex_project(root)
            }
            (ImportScope::Project, ExternalAgent::Cursor) => {
                AgentImportLocation::cursor_project(root)
            }
        };
        let plan = authorization
            .execute(
                authorization.subject(),
                authorization.dir(),
                Permission::ReadFiles,
                || external_agent_migration::detect_instruction_plan(location),
            )
            .map_err(|_| PreviewError::SourceAccess)?
            .map_err(PreviewError::Discovery)?;
        let requested: BTreeSet<_> = sources
            .iter()
            .take(MAX_IMPORT_ITEMS)
            .map(String::as_str)
            .collect();
        if requested.len() != sources.len() {
            return Err(PreviewError::InvalidSelection);
        }
        let mut documents = Vec::new();
        let mut mappings = BTreeMap::new();
        for item in plan.items() {
            let MigrationItemDetail::Instruction { document } = item.detail() else {
                continue;
            };
            let source = dunce::simplified(&item.source_paths()[0])
                .strip_prefix(root)
                .map_err(|_| PreviewError::InvalidSelection)?
                .to_string_lossy()
                .replace('\\', "/");
            if !requested.is_empty() && !requested.contains(source.as_str()) {
                continue;
            }
            let target = match &document.kind {
                ExternalInstructionKind::Root => "ASH.md".to_owned(),
                ExternalInstructionKind::Rule { name } => format!("{rules}/{name}.md"),
            };
            mappings.insert(PathBuf::from(&source), PathBuf::from(&target));
            documents.push((source, target, document));
        }
        if !requested.is_empty() && documents.len() != requested.len() {
            return Err(PreviewError::InvalidSelection);
        }
        if documents.len() > MAX_IMPORT_ITEMS {
            return Err(PreviewError::InvalidSelection);
        }
        let existing = match browsing.read_directory(Path::new(rules)) {
            Ok(entries) => entries
                .into_iter()
                .map(|entry| format!("{rules}/{}", entry.name))
                .collect::<BTreeSet<_>>(),
            Err(FileSystemError::NotFound(_)) => BTreeSet::new(),
            Err(error) => return Err(PreviewError::TargetDirectory(error)),
        };
        let future_entries = existing
            .iter()
            .cloned()
            .chain(
                mappings
                    .values()
                    .filter(|path| path.starts_with(rules))
                    .map(|path| path.to_string_lossy().replace('\\', "/")),
            )
            .collect::<BTreeSet<_>>();
        let link_mappings = mappings
            .iter()
            .map(|(source, target)| (root.join(source), target_root.join(target)))
            .collect();
        let mut items = Vec::new();
        let mut revisions = Vec::new();
        for (source, target, document) in documents {
            let body = rewrite_links(
                &document.body,
                &root.join(&source),
                &target_root.join(&target),
                &link_mappings,
            );
            let content = render(document, &body).map_err(PreviewError::Conversion)?;
            revisions.push((
                source.clone(),
                ash_file_system::file_revision(document.source.as_bytes()),
                target.clone(),
                content.clone(),
            ));
            let validate = || {
                if let Some(message) = document.unsupported.as_deref() {
                    return Err(message);
                }
                if mappings
                    .values()
                    .filter(|path| path.as_path() == Path::new(&target))
                    .count()
                    > 1
                {
                    return Err(
                        "Multiple source files map to this target; rename them before importing",
                    );
                }
                ash_instructions::validate_instruction(Path::new(&target), &content)?;
                if future_entries.len() > ash_instructions::MAX_ENTRIES {
                    return Err("Instruction catalog would exceed 128 entries");
                }
                Ok(())
            };
            let (status, message) = match validate() {
                Err(message) => (ImportStatus::Unsupported, Some(message.into())),
                Ok(())
                    if !Path::new(&target)
                        .ancestors()
                        .filter(|path| !path.as_os_str().is_empty())
                        .all(|path| {
                            target_dir
                                .resolve_for_write(path)
                                .is_ok_and(|resolved| resolved == target_root.join(path))
                        }) =>
                {
                    (
                        ImportStatus::Conflict,
                        Some("Instruction target cannot traverse symbolic links.".into()),
                    )
                }
                Ok(()) => target_status(files, browsing, Path::new(&target), &content),
            };
            items.push(ImportItem {
                source,
                target,
                content,
                status,
                message,
            });
        }
        let mut diagnostics = plan
            .diagnostics()
            .iter()
            .map(|diagnostic| ImportDiagnostic {
                path: diagnostic.relative_path().display().to_string(),
                message: format!("{:?}", diagnostic.code()),
            })
            .collect::<Vec<_>>();
        if browsing.get_metadata(Path::new("AGENTS.md")).is_ok() {
            diagnostics.push(ImportDiagnostic { path: "AGENTS.md".into(), message: "Shared AGENTS.md is not copied or changed. Review any references it contains to external instruction files.".into() });
        }
        // Bind approval to this directory, source bytes, selected files and converted output.
        // Target status is excluded so a retry can recognize already published identical files.
        let digest = ash_file_system::file_revision(
            &serde_json::to_vec(&(
                "instructions-v3",
                match scope {
                    ImportScope::Project => "directory",
                    ImportScope::User => "user",
                },
                match agent {
                    ExternalAgent::Claude => "claude",
                    ExternalAgent::Codex => "codex",
                    ExternalAgent::Copilot => "copilot",
                    ExternalAgent::Cursor => "cursor",
                },
                root,
                target_root,
                revisions,
            ))
            .map_err(PreviewError::Digest)?,
        );
        Ok(Self(ImportPreview {
            target_directory: target_root.to_path_buf(),
            digest,
            items,
            diagnostics,
        }))
    }

    pub fn into_preview(self) -> ImportPreview {
        self.0
    }

    pub fn review(self, digest: &str) -> Result<ReviewOutcome, StalePreview> {
        let preview = self.0;
        if preview.digest != digest {
            return Err(StalePreview);
        }
        if preview.items.iter().any(|item| {
            matches!(
                item.status,
                ImportStatus::Conflict | ImportStatus::Unsupported
            )
        }) {
            return Ok(ReviewOutcome::Blocked(preview.items));
        }
        Ok(ReviewOutcome::Ready(ReviewedImport {
            target_directory: preview.target_directory,
            items: preview.items,
        }))
    }
}

impl ReviewedImport {
    pub fn target_directory(&self) -> &Path {
        &self.target_directory
    }

    /// Publishes to the freshly authorized destination. Report partial progress so a
    /// retry can recognize identical files without replacing a competing edit.
    pub fn publish(mut self, files: &dyn FileSystem) -> Vec<ImportItem> {
        for item in &mut self.items {
            if item.status == ImportStatus::Unchanged {
                continue;
            }
            let target = Path::new(&item.target);
            let published = (|| {
                if let Some(parent) = target
                    .parent()
                    .filter(|parent| !parent.as_os_str().is_empty())
                {
                    files.create_directory(parent)?;
                }
                files.write_file_with_condition(
                    target,
                    item.content.as_bytes(),
                    ash_instructions::MAX_FILE_BYTES,
                    &FileWriteCondition::MissingOrEmpty,
                )
            })();
            match published {
                Ok(_) => item.status = ImportStatus::Imported,
                Err(error) => {
                    item.status = if matches!(error, FileSystemError::RevisionConflict(_)) {
                        ImportStatus::Conflict
                    } else {
                        ImportStatus::Failed
                    };
                    item.message = Some(
                        "Instruction was not published; refresh the preview before retrying."
                            .into(),
                    );
                }
            }
        }
        self.items
    }
}

fn target_status(
    files: &dyn FileSystem,
    browsing: &dyn FileSystem,
    path: &Path,
    content: &str,
) -> (ImportStatus, Option<String>) {
    for parent in path
        .ancestors()
        .skip(1)
        .filter(|parent| !parent.as_os_str().is_empty())
    {
        if let Ok(metadata) = browsing.get_metadata(parent) {
            if metadata.file_type != ash_file_system::FileType::Directory {
                return (
                    ImportStatus::Conflict,
                    Some("Instruction directories must be real directories.".into()),
                );
            }
        }
    }
    if let Ok(metadata) = browsing.get_metadata(path) {
        if metadata.file_type != ash_file_system::FileType::File {
            return (
                ImportStatus::Conflict,
                Some("Instruction target must be a regular file.".into()),
            );
        }
    }
    match files.read_file(path, ash_instructions::MAX_FILE_BYTES) {
        Ok(bytes) if bytes == content.as_bytes() => (ImportStatus::Unchanged, None),
        Ok(bytes) if bytes.is_empty() => (ImportStatus::Ready, None),
        Err(FileSystemError::NotFound(_)) => (ImportStatus::Ready, None),
        _ => (ImportStatus::Conflict, Some("Target exists with different content or cannot be read; it will not be overwritten.".into())),
    }
}

#[derive(serde::Serialize)]
struct InstructionHeader<'a> {
    #[serde(skip_serializing_if = "Option::is_none")]
    description: Option<&'a str>,
    load: &'a str,
    #[serde(skip_serializing_if = "<[String]>::is_empty")]
    patterns: &'a [String],
}

fn render(
    document: &ExternalInstruction,
    body: &str,
) -> Result<String, serde_saphyr::SerializeError> {
    if document.kind == ExternalInstructionKind::Root {
        return Ok(body.into());
    }
    let (load, patterns) = match &document.load {
        ExternalInstructionLoad::Always => ("global", &[][..]),
        ExternalInstructionLoad::Files { patterns } => ("contextual", patterns.as_slice()),
        ExternalInstructionLoad::Selected => ("on-demand", &[][..]),
    };
    let header = InstructionHeader {
        description: document.description.as_deref(),
        load,
        patterns,
    };
    // Markdown frontmatter supplies its own delimiters and cannot contain a YAML directive.
    let options = serde_saphyr::ser_options! { no_lang_directive: true };
    Ok(format!(
        "---\n{}---\n{}",
        serde_saphyr::to_string_with_options(&header, options)?,
        body
    ))
}

// Rebase Markdown link destinations, preserving labels, prose, code blocks and external URLs.
// References between selected files point to their Ash targets; other relative links retain
// their original destination. Reference definitions are handled separately from inline links.
fn rewrite_links(
    body: &str,
    source: &Path,
    target: &Path,
    mappings: &BTreeMap<PathBuf, PathBuf>,
) -> String {
    let parser = pulldown_cmark::Parser::new(body);
    let mut edits = Vec::new();
    for (_, definition) in parser.reference_definitions().iter() {
        let span = definition.span.clone();
        let raw = &body[span.clone()];
        if let Some(offset) = raw.find("]:").and_then(|start| {
            raw[start + 2..]
                .find(definition.dest.as_ref())
                .map(|offset| start + 2 + offset)
        }) {
            if let Some(replacement) = rebase(definition.dest.as_ref(), source, target, mappings) {
                edits.push((
                    span.start + offset..span.start + offset + definition.dest.len(),
                    replacement,
                ));
            }
        }
    }
    for (event, span) in parser.into_offset_iter() {
        let destination = match event {
            pulldown_cmark::Event::Start(pulldown_cmark::Tag::Link {
                link_type: pulldown_cmark::LinkType::Inline,
                dest_url,
                ..
            })
            | pulldown_cmark::Event::Start(pulldown_cmark::Tag::Image {
                link_type: pulldown_cmark::LinkType::Inline,
                dest_url,
                ..
            }) => dest_url,
            _ => continue,
        };
        let raw = &body[span.clone()];
        if let Some(start) = raw.rfind("](").map(|offset| offset + 2) {
            if let Some(offset) = raw[start..].find(destination.as_ref()) {
                if let Some(replacement) = rebase(&destination, source, target, mappings) {
                    let start = span.start + start + offset;
                    edits.push((start..start + destination.len(), replacement));
                }
            }
        }
    }
    edits.sort_by_key(|(range, _)| range.start);
    edits.dedup_by(|a, b| a.0 == b.0);
    let mut output = body.to_owned();
    for (range, replacement) in edits.into_iter().rev() {
        output.replace_range(range, &replacement);
    }
    output
}

fn rebase(
    destination: &str,
    source: &Path,
    target: &Path,
    mappings: &BTreeMap<PathBuf, PathBuf>,
) -> Option<String> {
    if destination.is_empty() || destination.starts_with(['#', '/']) || destination.contains(':') {
        return None;
    }
    let (path, suffix) = destination
        .find(['#', '?'])
        .map(|index| destination.split_at(index))
        .unwrap_or((destination, ""));
    let mut resolved = PathBuf::new();
    for component in source.parent()?.join(path).components() {
        match component {
            Component::Normal(name) => resolved.push(name),
            Component::ParentDir => {
                if resolved.as_os_str().is_empty()
                    || resolved.components().next_back() == Some(Component::ParentDir)
                {
                    resolved.push("..");
                } else {
                    resolved.pop();
                }
            }
            Component::CurDir => {}
            Component::RootDir | Component::Prefix(_) => resolved.push(component.as_os_str()),
        }
    }
    let resolved = mappings.get(&resolved).unwrap_or(&resolved);
    let base = target.parent()?.components().collect::<Vec<_>>();
    let parts = resolved.components().collect::<Vec<_>>();
    if target.is_absolute() && resolved.is_absolute() && base.first() != parts.first() {
        return Some(format!(
            "{}{suffix}",
            resolved.to_string_lossy().replace('\\', "/")
        ));
    }
    let common = base.iter().zip(&parts).take_while(|(a, b)| a == b).count();
    let mut relative = PathBuf::new();
    for _ in common..base.len() {
        relative.push("..");
    }
    for part in &parts[common..] {
        relative.push(part.as_os_str());
    }
    Some(format!(
        "{}{suffix}",
        relative.to_string_lossy().replace('\\', "/")
    ))
}

#[cfg(test)]
mod tests;
