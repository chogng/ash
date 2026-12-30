use super::LocalShellSessions;
use super::ShellCommandRequest;
use super::read_only_sandbox;
use crate::dir_grants::CommandAuthorization;
use crate::dir_grants::DirGrants;
use crate::text_document_host::ConnectionDocuments;
use crate::text_document_host::RenameWriteTarget;
use ash_action_policy::ActionReviewRequest;
use ash_action_policy::FileWriteReview;
use ash_action_policy::ResolvedAction;
use ash_action_policy::SandboxCompatibility;
use ash_app_server_protocol::protocol::language::LanguagePositionDto;
use ash_app_server_protocol::protocol::text_document::TextDocumentApplyResult;
use ash_app_server_protocol::protocol::text_document::TextDocumentPrepareRenameResult;
use ash_app_server_protocol::protocol::text_document::TextDocumentReadResult;
use ash_app_server_protocol::protocol::text_document::TextDocumentReferencesResult;
use ash_async_utils::CancellationToken;
use ash_core::ToolAuthorization;
use ash_core::ToolExecutionFacts;
use ash_core::ToolOutputSink;
use ash_core::ToolService;
use ash_file_access::Authorization;
use ash_file_access::Dir;
use ash_file_access::PathAccessPolicy;
use ash_file_access::Permission as DirPermission;
use ash_file_system::FileSystemError;
use ash_file_system::FileTextDocuments;
use ash_file_system::LocalFileSystem;
use ash_file_system::TextFileFormat;
use ash_file_system::TextPageCursor;
use ash_file_system::TextPageEnd;
use ash_file_system::TextPageRequest;
use ash_protocol::ActionDigest;
use ash_protocol::ActionKind;
use ash_protocol::ActionProvenance;
use ash_protocol::ActionSource;
use ash_protocol::Capability;
use ash_protocol::CapabilityKind;
use ash_protocol::CapabilitySet;
use ash_protocol::ProcessInvocationKind;
use ash_protocol::SessionId;
use ash_protocol::ThreadId;
use ash_protocol::ToolCall;
use ash_protocol::ToolCallId;
use ash_protocol::ToolDefinition;
use ash_protocol::ToolExecutionOutput;
use ash_protocol::ToolName;
use ash_protocol::ToolOutputStream;
use ash_shell_command::CommandExecutionAuthority;
use ash_shell_command::CommandSessionCursor;
use ash_shell_command::CommandSessionId;
use ash_shell_command::CommandSessionOwner;
use ash_shell_command::CommandSessionStart;
use ash_shell_command::CommandSessionStatus;
use ash_shell_command::CommandTerminalOutput;
use ash_shell_command::CommandTerminalReader;
use ash_shell_command::CommandTerminalSize;
use ash_tools::{TextDocumentChange, TextDocumentEditor, TextDocumentError, TextDocumentSnapshot};
use core_api::CoreError;
use serde_json::Value;
use serde_json::json;
use sha2::Digest;
use sha2::Sha256;
use std::fmt::Write as _;
use std::path::Path;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::Mutex;
use std::time::Duration;
use std::time::Instant;

const READ_DESCRIPTION: &str = crate::tool_descriptions::READ_FILE;
const WRITE_DESCRIPTION: &str = crate::tool_descriptions::WRITE_FILE;
const EDIT_DESCRIPTION: &str = crate::tool_descriptions::EDIT;
const GREP_DESCRIPTION: &str = crate::tool_descriptions::GREP;
const GLOB_DESCRIPTION: &str = crate::tool_descriptions::GLOB;
const SHELL_SESSION_DESCRIPTION: &str = crate::tool_descriptions::SHELL_SESSION;

fn schema(value: &str) -> Value {
    serde_json::from_str(value).expect("static tool schema is valid")
}

fn definition(name: &str, description: &str, parameters: &str) -> ToolDefinition {
    ToolDefinition {
        name: ToolName::new(name).expect("static tool name is valid"),
        description: description.into(),
        parameters: schema(parameters),
        strict: true,
    }
}

/// Preparation and the capability catalog must agree on the directory grant.
pub(crate) fn suite_file_permission(name: &str) -> Option<DirPermission> {
    match name {
        "read_file" | "find_symbol_references" => Some(DirPermission::ReadFiles),
        "grep" => Some(DirPermission::SearchFiles),
        "glob" => Some(DirPermission::BrowseFiles),
        "write_file" | "edit" | "rename_symbol" => Some(DirPermission::WriteFiles),
        _ => None,
    }
}

const READ_SCHEMA: &str = r#"{"type":"object","properties":{"path":{"type":"string","description":"Absolute path to the file to read."},"offset":{"type":["integer","null"],"minimum":1,"description":"First line to read (1-based). Use null to start at line 1."},"limit":{"type":["integer","null"],"minimum":1,"description":"Number of lines to request. Use null for 2000 lines."}},"required":["path","offset","limit"],"additionalProperties":false}"#;
const WRITE_SCHEMA: &str = r#"{"type":"object","properties":{"path":{"type":"string","description":"Absolute path of the file to write."},"content":{"type":"string","description":"Full content to write. The previous content is replaced entirely."}},"required":["path","content"],"additionalProperties":false}"#;
const EDIT_SCHEMA: &str = r#"{"type":"object","properties":{"path":{"type":"string","description":"Absolute path of the file to modify."},"old_string":{"type":"string","description":"Exact text to replace. Must be unique in the file unless replace_all is true."},"new_string":{"type":"string","description":"Replacement text. Must differ from old_string."},"replace_all":{"type":["boolean","null"],"description":"Replace every occurrence. Defaults to false."}},"required":["path","old_string","new_string","replace_all"],"additionalProperties":false}"#;
const GREP_SCHEMA: &str = r#"{"type":"object","properties":{"pattern":{"type":"string","description":"Regular expression to search for."},"path":{"type":["string","null"],"description":"File or directory to search. Defaults to the selected directory."},"glob":{"type":["string","null"],"description":"Restrict to files matching this glob, e.g. \"*.rs\"."},"case_insensitive":{"type":["boolean","null"],"description":"Case-insensitive search. Defaults to false."},"output_mode":{"type":"string","enum":["content","files_with_matches","count"],"description":"Choose matching lines, paths, or matching line counts per file."}},"required":["pattern","path","glob","case_insensitive","output_mode"],"additionalProperties":false}"#;
const GLOB_SCHEMA: &str = r#"{"type":"object","properties":{"pattern":{"type":"string","description":"Glob pattern to match file paths against."},"path":{"type":["string","null"],"description":"Directory to search in. Defaults to the selected directory."}},"required":["pattern","path"],"additionalProperties":false}"#;
const SHELL_SESSION_SCHEMA: &str = r#"{"type":"object","properties":{"action":{"type":"string","enum":["start","read","wait","write","close_input","interrupt","resize","terminate"]},"session_id":{"type":["string","null"]},"program":{"type":["string","null"]},"arguments":{"type":["array","null"],"items":{"type":"string"}},"working_directory":{"type":["string","null"]},"input":{"type":["string","null"]},"stdout_cursor":{"type":["integer","null"],"minimum":0},"stderr_cursor":{"type":["integer","null"],"minimum":0},"timeout_ms":{"type":["integer","null"],"minimum":1,"maximum":43200000},"wait_ms":{"type":["integer","null"],"minimum":0,"maximum":43200000},"terminal_rows":{"type":["integer","null"],"minimum":1,"maximum":1000},"terminal_cols":{"type":["integer","null"],"minimum":1,"maximum":1000}},"required":["action","session_id","program","arguments","working_directory","input","stdout_cursor","stderr_cursor","timeout_ms","wait_ms","terminal_rows","terminal_cols"],"additionalProperties":false}"#;
const MAX_READ_PAGE_BYTES: usize = 256 * 1024;
const MAX_READ_SCAN_BYTES: usize = 10 * 1024 * 1024;
const MAX_READ_LINE_CHARS: usize = 2000;
const MAX_WRITE_FILE_BYTES: usize = 10 * 1024 * 1024;

struct CommandAccess {
    owner: CommandSessionOwner,
    authorization: Arc<CommandAuthorization>,
    call_id: ToolCallId,
    command: String,
    started_at: Instant,
    terminal: bool,
    controller: Option<u64>,
    readers: std::collections::HashMap<u64, CommandTerminalReader>,
}

pub(crate) enum CommandTerminalAction {
    Attach,
    Detach,
    Read(u64),
    TakeInput,
    ReleaseInput,
    Write(Vec<u8>),
    Resize(CommandTerminalSize),
}

pub(crate) struct CommandTerminalTarget {
    pub(crate) session: SessionId,
    pub(crate) thread: ThreadId,
    pub(crate) call: ToolCallId,
    pub(crate) id: CommandSessionId,
}

pub(crate) struct BackgroundShells {
    pub(crate) commands: Vec<(CommandSessionId, String, Duration)>,
    pub(crate) output: Option<ash_shell_command::CommandSessionUpdate>,
}

/// Observes owner-scoped Agent commands and presents existing PTYs.
pub(crate) trait CommandTerminalService: Send + Sync {
    fn background_shells(
        &self,
        session: &SessionId,
        thread: &ThreadId,
        selected: Option<&CommandSessionId>,
    ) -> BackgroundShells;

    fn stop_background_shell(
        &self,
        session: &SessionId,
        thread: &ThreadId,
        id: &CommandSessionId,
    ) -> Result<bool, CoreError>;

    fn command_terminal(
        &self,
        target: CommandTerminalTarget,
        connection: u64,
        is_closed: &dyn Fn() -> bool,
        action: CommandTerminalAction,
    ) -> Result<Option<CommandTerminalOutput>, CoreError>;

    fn release_connection(&self, connection: u64);
}

/// The fixed local coding-tool suite and its path-scoped execution state.
pub(crate) struct LocalToolSuite<B> {
    shell: LocalShellSessions<B>,
    search: Arc<search::Service>,
    authorization: Authorization,
    grant: ash_file_access::Grant,
    dir_grants: Arc<DirGrants>,
    command_authorizations: Mutex<std::collections::HashMap<CommandSessionId, CommandAccess>>,
    definitions: Vec<ToolDefinition>,
    permission_requests: Option<super::permission_requests::PermissionRequests>,
    documents: Option<Arc<crate::text_document_host::TextDocumentHost>>,
    document_reads: Mutex<std::collections::BTreeMap<(String, PathBuf), ReadBaseline>>,
}

#[derive(Clone)]
enum ReadBaseline {
    Disk(TextPageCursor),
    Editor(String),
    // Only a successful write leaves a content fingerprint for subsequent edits.
    Written([u8; 32]),
}

struct DocumentRead {
    editor: Arc<dyn TextDocumentEditor>,
    snapshot: TextDocumentSnapshot,
}

impl Drop for DocumentRead {
    fn drop(&mut self) {
        self.editor.release(vec![self.snapshot.id.clone()]);
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum PathSource {
    DirectoryGrant,
    Attachment,
}

pub(crate) struct ResolvedFilePath {
    source: PathSource,
    pub(crate) root: Dir,
    pub(crate) authorization: Authorization,
    pub(crate) relative: PathBuf,
    pub(crate) absolute: PathBuf,
}

/// Binds a plugin invocation to the same session grants and reviewed targets as local file tools.
#[async_trait::async_trait]
pub(crate) trait PluginFileAccess: Send + Sync {
    async fn prepare_file(
        &self,
        call: &ToolCall,
        facts: &ToolExecutionFacts,
        permission: DirPermission,
        provider: &ActionReviewRequest,
    ) -> Result<PluginFileOperation, CoreError>;
}

pub(crate) struct PluginFileOperation {
    pub(crate) review: ActionReviewRequest,
    pub(crate) read: ResolvedFilePath,
    pub(crate) write: Option<ResolvedFilePath>,
    /// Present for a create-only operation, including generation without inputs.
    pub(crate) source_files: Option<Vec<ResolvedFilePath>>,
}

#[async_trait::async_trait]
impl<B: ash_sandboxing::SandboxBackend> PluginFileAccess for LocalToolSuite<B> {
    async fn prepare_file(
        &self,
        call: &ToolCall,
        facts: &ToolExecutionFacts,
        permission: DirPermission,
        provider: &ActionReviewRequest,
    ) -> Result<PluginFileOperation, CoreError> {
        let path = string_arg(&call.arguments, "path")?;
        let identity = facts.execution_identity().ok_or_else(|| {
            CoreError::Policy("plugin file tools require durable caller identity".into())
        })?;
        let resolve = async |value: &str, existing, access| {
            self.resolve(
                value,
                existing,
                Some(identity.session_id()),
                Some(identity.thread_id()),
                access,
            )
            .await
            .map_err(CoreError::Policy)
        };
        let source_files = if let Some(value) = call.arguments.get("source_files") {
            let sources = value
                .as_array()
                .filter(|items| match permission {
                    DirPermission::WriteFiles => items.len() <= 32,
                    DirPermission::ReadFiles => (1..32).contains(&items.len()),
                    _ => false,
                })
                .ok_or_else(|| {
                    CoreError::InvalidInput("Use at most 32 source files per operation".into())
                })?;

            let mut resolved = Vec::with_capacity(sources.len());
            for source in sources {
                let source_path = string_arg(source, "path")?;
                resolved.push(resolve(&source_path, true, DirPermission::ReadFiles).await?);
            }
            Some(resolved)
        } else {
            None
        };
        let existing = source_files.is_none() || permission == DirPermission::ReadFiles;
        let read = resolve(&path, existing, DirPermission::ReadFiles).await?;
        let write = if permission == DirPermission::WriteFiles {
            Some(resolve(&path, existing, DirPermission::WriteFiles).await?)
        } else {
            None
        };
        if write.as_ref().is_some_and(|target| {
            target.absolute != read.absolute || target.root.id() != read.root.id()
        }) {
            return Err(CoreError::Policy(
                "file grants point to different targets".into(),
            ));
        }
        if !existing
            && crate::host_runtime::blocking(|| read.absolute.try_exists())
                .map_err(|error| CoreError::Execution(error.to_string()))?
        {
            return Err(CoreError::InvalidInput(
                "Choose a new destination. Existing files cannot be replaced.".into(),
            ));
        }
        let review = self.file_review(
            call,
            &path,
            &read,
            permission,
            Some(provider),
            source_files.as_deref(),
        )?;
        Ok(PluginFileOperation {
            review,
            read,
            write,
            source_files,
        })
    }
}

impl<B: ash_sandboxing::SandboxBackend> LocalToolSuite<B> {
    pub(super) fn new(
        shell: LocalShellSessions<B>,
        search: Arc<search::Service>,
        dir_grants: Arc<DirGrants>,
        grant: ash_file_access::Grant,
    ) -> Self {
        let authorization = shell.authorization.clone();
        let definitions = vec![
            definition("read_file", READ_DESCRIPTION, READ_SCHEMA),
            definition("write_file", WRITE_DESCRIPTION, WRITE_SCHEMA),
            definition("edit", EDIT_DESCRIPTION, EDIT_SCHEMA),
            definition("grep", GREP_DESCRIPTION, GREP_SCHEMA),
            definition("glob", GLOB_DESCRIPTION, GLOB_SCHEMA),
            definition(
                "shell-session",
                &format!(
                    "{SHELL_SESSION_DESCRIPTION}{}",
                    super::shell_execution_guidance(shell.shell_policy)
                ),
                SHELL_SESSION_SCHEMA,
            ),
        ];
        Self {
            shell,
            search,
            authorization,
            grant,
            dir_grants,
            command_authorizations: Mutex::default(),
            definitions,
            permission_requests: None,
            documents: None,
            document_reads: Mutex::new(std::collections::BTreeMap::new()),
        }
    }

    pub(super) fn with_permission_requests(
        mut self,
        requests: super::permission_requests::PermissionRequests,
    ) -> Self {
        self.definitions
            .push(super::permission_requests::PermissionRequests::definition());
        self.permission_requests = Some(requests);
        self
    }

    pub(super) fn with_text_document_editor(
        mut self,
        documents: Arc<crate::text_document_host::TextDocumentHost>,
    ) -> Self {
        self.definitions.push(definition(
            "find_symbol_references",
            crate::tool_descriptions::FIND_SYMBOL_REFERENCES,
            r#"{"type":"object","properties":{"path":{"type":"string"},"line":{"type":"integer","minimum":1,"maximum":4294967295},"column":{"type":"integer","minimum":1,"maximum":4294967295}},"required":["path","line","column"],"additionalProperties":false}"#,
        ));
        self.definitions.push(definition(
            "rename_symbol",
            crate::tool_descriptions::RENAME_SYMBOL,
            r#"{"type":"object","properties":{"path":{"type":"string"},"line":{"type":"integer","minimum":1,"maximum":4294967295},"column":{"type":"integer","minimum":1,"maximum":4294967295},"symbol":{"type":"string","minLength":1},"new_name":{"type":"string","minLength":1}},"required":["path","line","column","symbol","new_name"],"additionalProperties":false}"#,
        ));
        self.documents = Some(documents);
        self
    }

    async fn execute_references(
        &self,
        call: &ToolCall,
        identity: &ash_core::ToolExecutionIdentity,
        cancellation: &CancellationToken,
    ) -> Result<ToolExecutionOutput, CoreError> {
        let path = string_arg(&call.arguments, "path")?;
        let position = symbol_position(&call.arguments)?;
        let resolve = async |path: &str| {
            self.resolve(
                path,
                false,
                Some(identity.session_id()),
                Some(identity.thread_id()),
                DirPermission::ReadFiles,
            )
            .await
        };
        let resolved = resolve(&path).await.map_err(CoreError::Policy)?;
        let documents = self.symbol_documents(identity)?;
        let result = documents
            .references(
                &resolved.absolute,
                position,
                &resolved.authorization,
                cancellation,
            )
            .await
            .map_err(|error| CoreError::Execution(error.to_string()))?;
        let TextDocumentReferencesResult::References {
            locations,
            truncated,
        } = result
        else {
            return Ok(ToolExecutionOutput::Failure(match result {
                TextDocumentReferencesResult::Unavailable => {
                    "No language reference provider is available for this document".into()
                }
                TextDocumentReferencesResult::Conflict => {
                    "The document changed during symbol lookup. Read it again before retrying"
                        .into()
                }
                TextDocumentReferencesResult::Failed { message } => message,
                TextDocumentReferencesResult::References { .. } => unreachable!(),
            }));
        };
        let mut visible = Vec::new();
        for location in locations.into_iter().filter(|item| item.path.is_absolute()) {
            let Some(path) = location.path.to_str() else {
                continue;
            };
            let Ok(target) = resolve(path).await else {
                continue;
            };
            let start = location.selection_range.start;
            let end = location.selection_range.end;
            visible.push(json!({
                "path": target.absolute,
                "line": u64::from(start.line_index) + 1,
                "column": u64::from(start.column_index) + 1,
                "end_line": u64::from(end.line_index) + 1,
                "end_column": u64::from(end.column_index) + 1,
            }));
            if visible.len() == 101 {
                break;
            }
        }
        let locations = visible;
        Ok(ToolExecutionOutput::Success(
            json!({
                "truncated": truncated || locations.len() > 100,
                "references": &locations[..locations.len().min(100)],
            })
            .to_string(),
        ))
    }

    fn symbol_documents(
        &self,
        identity: &ash_core::ToolExecutionIdentity,
    ) -> Result<ConnectionDocuments, CoreError> {
        let unavailable =
            || CoreError::Execution("Symbol tools require an editor bound to this turn".into());
        self.documents
            .as_ref()
            .ok_or_else(unavailable)?
            .connection_for_turn(identity.thread_id(), identity.turn_id())
            .map_err(|error| CoreError::Execution(error.to_string()))?
            .ok_or_else(unavailable)
    }

    async fn execute_rename(
        &self,
        call: &ToolCall,
        facts: &ToolExecutionFacts,
        identity: &ash_core::ToolExecutionIdentity,
        cancellation: &CancellationToken,
    ) -> Result<ToolExecutionOutput, CoreError> {
        let path = string_arg(&call.arguments, "path")?;
        let position = symbol_position(&call.arguments)?;
        let names = (
            symbol_name(&call.arguments, "symbol")?,
            symbol_name(&call.arguments, "new_name")?,
        );
        let session = Some(identity.session_id());
        let thread = Some(identity.thread_id());
        let source = self
            .resolve(&path, true, session, thread, DirPermission::WriteFiles)
            .await
            .map_err(CoreError::Policy)?;
        let reviewed = facts
            .reviewed_action()
            .and_then(|(_, write)| write)
            .ok_or_else(|| {
                CoreError::Policy("Rename requires a reviewed source document".into())
            })?;
        if reviewed.directory_id != source.root.id().to_string()
            || reviewed.targets.as_slice() != std::slice::from_ref(&source.absolute)
        {
            return Err(CoreError::Policy(
                "Rename source changed after review".into(),
            ));
        }
        let documents = self.symbol_documents(identity)?;
        let (snapshot, result) = documents
            .prepare_rename(
                &source.absolute,
                position,
                names,
                &source.authorization,
                cancellation,
            )
            .await
            .map_err(|error| CoreError::Execution(error.to_string()))?;
        let paths = match result {
            TextDocumentPrepareRenameResult::Prepared { paths } => paths,
            TextDocumentPrepareRenameResult::Unavailable => {
                return Ok(ToolExecutionOutput::Failure(
                    "Semantic rename is unavailable at this position".into(),
                ));
            }
            TextDocumentPrepareRenameResult::Conflict => {
                return Ok(ToolExecutionOutput::Failure(
                    "The source changed during rename preparation. Read it again before retrying"
                        .into(),
                ));
            }
            TextDocumentPrepareRenameResult::Failed { message } => {
                return Ok(ToolExecutionOutput::Failure(message));
            }
        };
        let targets = async {
            source
                .authorization
                .ensure_active()
                .map_err(|error| CoreError::Policy(error.to_string()))?;
            if paths.is_empty() || paths.len() > 128 {
                return Err(CoreError::Policy(
                    "Rename requires between 1 and 128 file targets".into(),
                ));
            }
            let mut seen = std::collections::BTreeSet::new();
            let mut targets = Vec::with_capacity(paths.len());
            for path in paths {
                let path_text = path
                    .to_str()
                    .filter(|_| path.is_absolute())
                    .ok_or_else(|| {
                        CoreError::Policy("Rename target must be an absolute file path".into())
                    })?;
                let resolved = self
                    .resolve(path_text, true, session, thread, DirPermission::WriteFiles)
                    .await
                    .map_err(CoreError::Policy)?;
                if super::is_protected_write_path(&path)
                    || super::is_protected_write_path(&resolved.absolute)
                    || !seen.insert(resolved.absolute.clone())
                {
                    return Err(CoreError::Policy(
                        "Rename includes a protected or repeated file".into(),
                    ));
                }
                targets.push(RenameWriteTarget {
                    relative: resolved.relative,
                    canonical: resolved.absolute,
                    authorization: resolved.authorization,
                });
            }
            Ok(targets)
        }
        .await;
        let targets = match targets {
            Ok(targets) => targets,
            Err(error) => {
                documents.release(vec![snapshot]);
                return Err(error);
            }
        };
        match documents
            .apply_rename(snapshot, targets, cancellation)
            .await
        {
            Ok(TextDocumentApplyResult::Applied) => Ok(ToolExecutionOutput::Success(
                "Semantic rename applied in the editor".into(),
            )),
            Ok(TextDocumentApplyResult::Cancelled) | Err(TextDocumentError::Cancelled) => Ok(
                ToolExecutionOutput::Failure("Rename preview was cancelled".into()),
            ),
            Ok(TextDocumentApplyResult::Conflict) => Ok(ToolExecutionOutput::Failure(
                "A rename target changed. Read it again before retrying".into(),
            )),
            Ok(TextDocumentApplyResult::Failed { message }) => {
                Ok(ToolExecutionOutput::Failure(message))
            }
            Ok(TextDocumentApplyResult::OutcomeUnknown { message })
            | Err(TextDocumentError::OutcomeUnknown(message)) => {
                Ok(ToolExecutionOutput::OutcomeUnknown(message))
            }
            Err(error) => Err(CoreError::Execution(error.to_string())),
        }
    }

    async fn execute_files(
        &self,
        call: &ToolCall,
        cancellation: &CancellationToken,
        facts: &ToolExecutionFacts,
        sink: &mut dyn ToolOutputSink,
    ) -> Result<ToolExecutionOutput, CoreError> {
        let identity = facts.execution_identity().ok_or_else(|| {
            CoreError::Execution("local tools require durable caller identity".into())
        })?;
        let scope = format!("{}:{}", identity.thread_id(), identity.turn_id());
        let session_id = identity.session_id();
        let editor = self
            .documents
            .as_ref()
            .map(|provider| provider.connection_for_turn(identity.thread_id(), identity.turn_id()))
            .transpose()
            .map_err(|error| CoreError::Execution(error.to_string()))?
            .flatten();
        let output = if call.name.as_str() == "grep" {
            self.grep(
                call,
                cancellation,
                Some(session_id),
                Some(identity.thread_id()),
                editor
                    .as_ref()
                    .map(|owner| owner as &dyn TextDocumentEditor),
            )
            .await?
        } else {
            let reviewed = facts.reviewed_action().and_then(|(_, write)| write);
            if call.name.as_str() != "read_file" && reviewed.is_none() {
                return Err(CoreError::Policy(
                    "file write requires a reviewed target".into(),
                ));
            }
            self.execute_document_tool(
                call,
                &scope,
                Some(session_id),
                Some(identity.thread_id()),
                editor,
                reviewed,
                cancellation,
            )
            .await?
        };
        if let ToolExecutionOutput::Success(text) = &output {
            sink.emit(ToolOutputStream::Stdout, text.clone())?;
        }
        Ok(output)
    }

    async fn execute_document_tool(
        &self,
        call: &ToolCall,
        scope: &str,
        session: Option<&SessionId>,
        thread: Option<&ThreadId>,
        editor: Option<ConnectionDocuments>,
        reviewed: Option<&FileWriteReview>,
        cancellation: &CancellationToken,
    ) -> Result<ToolExecutionOutput, CoreError> {
        cancellation
            .check()
            .map_err(|signal| CoreError::Cancelled(signal.reason().to_string()))?;
        let path = string_arg(&call.arguments, "path")?;
        let reading = call.name.as_str() == "read_file";
        let mut resolved = self
            .resolve(
                &path,
                false,
                session,
                thread,
                if reading {
                    DirPermission::ReadFiles
                } else {
                    DirPermission::WriteFiles
                },
            )
            .await
            .map_err(CoreError::Execution)?;
        if !reading {
            let relative = resolved
                .root
                .strip_canonical_prefix(&resolved.absolute)
                .map_err(|error| CoreError::Policy(error.to_string()))?;
            if reviewed.is_some_and(|review| {
                review.directory_id != resolved.root.id().to_string()
                    || review.targets.as_slice() != std::slice::from_ref(&resolved.absolute)
            }) {
                return Err(CoreError::Policy(
                    "file write target changed after approval".into(),
                ));
            }
            let scope =
                PathAccessPolicy::for_exact_writes([relative]).map_err(CoreError::Policy)?;
            resolved.authorization = resolved.authorization.constrained_by(&scope);
        }
        // An external attachment authorizes the selected disk resource only. It does
        // not expand the editor workspace or expose unrelated unsaved buffers.
        let editor = editor.filter(|_| resolved.source == PathSource::DirectoryGrant);
        let key = (scope.to_string(), resolved.absolute.clone());
        let baseline = self
            .document_reads
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .get(&key)
            .cloned();
        if reading {
            let (output, observed) = read_page(
                call,
                &resolved,
                editor.as_ref(),
                baseline.as_ref(),
                cancellation,
            )
            .await?;
            self.remember_read(key, observed);
            return Ok(output);
        }

        let stale =
            || ToolExecutionOutput::Failure(format!("{path} must be read again before editing"));
        // Recheck the current read grant independently of the reviewed write target.
        let access = self
            .resolve(&path, false, session, thread, DirPermission::ReadFiles)
            .await
            .map_err(CoreError::Execution)?;
        if access.absolute != resolved.absolute || access.source != resolved.source {
            return Ok(stale());
        }
        let access_path = access
            .root
            .strip_canonical_prefix(&access.absolute)
            .map_err(|error| CoreError::Policy(error.to_string()))?;
        let disk = match &baseline {
            Some(ReadBaseline::Disk(cursor)) => Some((
                LocalFileSystem::from_authorization(access.authorization.clone()),
                cursor,
            )),
            _ => None,
        };
        let disk_matches = || {
            let Some((files, cursor)) = &disk else {
                return Ok(true);
            };
            match ash_async_utils::runtime::blocking(|| {
                files.validate_text_page(access_path, cursor)
            }) {
                Ok(()) => Ok(true),
                Err(FileSystemError::RevisionConflict(_) | FileSystemError::NotFound(_)) => {
                    Ok(false)
                }
                Err(error) => Err(CoreError::Execution(error.to_string())),
            }
        };
        if !disk_matches()? {
            return Ok(stale());
        }
        if disk
            .as_ref()
            .is_some_and(|(_, cursor)| cursor.file_size() > MAX_WRITE_FILE_BYTES as u64)
        {
            return Ok(ToolExecutionOutput::Failure(
                "file exceeds the 10 MiB edit limit".into(),
            ));
        }
        let document_owner: Arc<dyn TextDocumentEditor> = match (editor, &baseline) {
            (Some(owner), Some(ReadBaseline::Editor(version))) => {
                Arc::new(owner.checked(Some(version.clone())))
            }
            (Some(owner), Some(ReadBaseline::Disk(_))) => Arc::new(owner.checked(None)),
            (Some(owner), _) => Arc::new(owner),
            (None, Some(ReadBaseline::Editor(_))) => return Ok(stale()),
            (None, _) => Arc::new(FileTextDocuments::new(resolved.root.clone())),
        };
        // A disk snapshot must be acquired in the directory that will publish the edit.
        let proof = if document_owner.file_directory().is_some() && access.root != resolved.root {
            &resolved.authorization
        } else {
            &access.authorization
        };
        let documents = ash_file_system::AuthorizedTextDocuments::new(
            proof.clone(),
            document_owner.clone(),
            [],
        );
        let snapshot = match documents.read(&resolved.absolute, cancellation).await {
            Ok(snapshot) => snapshot,
            Err(TextDocumentError::Conflict) => return Ok(stale()),
            Err(e) => return Err(CoreError::Execution(e.to_string())),
        };
        let read = snapshot.map(|snapshot| DocumentRead {
            editor: document_owner.clone(),
            snapshot,
        });
        if read.as_ref().is_some_and(|read| {
            read.snapshot.text.len() > MAX_WRITE_FILE_BYTES || read.snapshot.text.contains('\0')
        }) {
            return Ok(ToolExecutionOutput::Failure(
                "document exceeds the 10 MiB edit limit or contains binary data".into(),
            ));
        }
        match (&baseline, &read) {
            (None, None) => {}
            (Some(ReadBaseline::Disk(_)), Some(_)) if disk_matches()? => {}
            (Some(ReadBaseline::Editor(_)), Some(_)) => {}
            (Some(ReadBaseline::Written(expected)), Some(read))
                if &<[u8; 32]>::from(Sha256::digest(read.snapshot.text.as_bytes())) == expected => {
            }
            _ => return Ok(stale()),
        }
        let (text, output) = if call.name.as_str() == "write_file" {
            let content = string_arg(&call.arguments, "content")?;
            let format = match &read {
                Some(read) => TextFileFormat::for_existing(&read.snapshot.text),
                None => TextFileFormat::for_new_file(
                    resolved.authorization.dir(),
                    &resolved.relative,
                    resolved.authorization.path_policy(),
                )
                .map_err(|e| CoreError::Execution(e.to_string()))?,
            };
            (format.normalize(&content), format!("wrote {path}"))
        } else {
            let Some(read) = &read else {
                return Ok(ToolExecutionOutput::Failure(format!(
                    "file not found: {path}"
                )));
            };
            let old = string_arg(&call.arguments, "old_string")?;
            let new = string_arg(&call.arguments, "new_string")?;
            let all = nullable_bool(&call.arguments, "replace_all")?.unwrap_or(false);
            match replace_text(&path, &read.snapshot.text, &old, &new, all) {
                Ok((text, line)) => {
                    let excerpt = edit_excerpt(&text, line);
                    (text, excerpt)
                }
                Err(message) => return Ok(ToolExecutionOutput::Failure(message)),
            }
        };
        if text.len() > MAX_WRITE_FILE_BYTES {
            return Ok(ToolExecutionOutput::Failure(
                "file exceeds the 10 MiB write limit".into(),
            ));
        }
        let written = ReadBaseline::Written(Sha256::digest(text.as_bytes()).into());
        let change = match &read {
            Some(read) => TextDocumentChange::Update {
                snapshot: read.snapshot.id.clone(),
                text,
            },
            None => TextDocumentChange::Create {
                path: resolved.absolute.clone(),
                text,
            },
        };
        let snapshots = read
            .as_ref()
            .map(|read| (read.snapshot.id.clone(), resolved.absolute.clone()));
        let editor = ash_file_system::AuthorizedTextDocuments::new(
            resolved.authorization.clone(),
            document_owner,
            snapshots,
        );
        match editor.apply(vec![change], cancellation).await {
            Ok(()) => {}
            Err(TextDocumentError::OutcomeUnknown(message)) => {
                return Ok(ToolExecutionOutput::OutcomeUnknown(message));
            }
            Err(error) => return Ok(ToolExecutionOutput::Failure(error.to_string())),
        }
        self.remember_read(key, written);
        self.search
            .paths_changed(&resolved.root, &[resolved.absolute]);
        Ok(ToolExecutionOutput::Success(output))
    }

    fn remember_read(&self, key: (String, PathBuf), baseline: ReadBaseline) {
        let mut reads = self
            .document_reads
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        // Evict before insertion so a newly read path always has a usable baseline.
        if reads.len() >= 128 && !reads.contains_key(&key) {
            reads.pop_first();
        }
        reads.insert(key, baseline);
    }

    async fn sandbox_scope_for(
        &self,
        authorization: &Authorization,
        session: Option<&SessionId>,
        thread: Option<&ThreadId>,
    ) -> Result<ash_sandboxing::SandboxScope, CoreError> {
        self.command_scope_for(authorization, session, thread)
            .await
            .map(|(scope, _)| scope)
    }

    async fn command_scope_for(
        &self,
        authorization: &Authorization,
        session: Option<&SessionId>,
        thread: Option<&ThreadId>,
    ) -> Result<(ash_sandboxing::SandboxScope, Vec<Authorization>), CoreError> {
        let turn = match thread.zip(self.permission_requests.as_ref()) {
            Some((thread, requests)) => super::running_turn(&requests.threads, thread).await?,
            None => None,
        };
        let files = super::local_file_authorizations(
            &self.grant,
            &self.dir_grants,
            session,
            thread,
            turn.as_ref(),
        )?;
        let mut scope =
            super::local_sandbox_scope(authorization, &files, self.shell.profile_policy)?;
        if let (Some(session), Some(thread), Some(requests)) =
            (session, thread, &self.permission_requests)
        {
            let snapshot = requests.threads.read_thread(thread).await?;
            if let Some(turn) = snapshot
                .turns
                .iter()
                .rev()
                .find(|turn| turn.status == ash_protocol::TurnStatus::Running)
                && self
                    .dir_grants
                    .has_requested_network(session, thread, &turn.turn_id)
            {
                scope = scope.with_policy_ceiling(
                    super::SandboxPolicy::new(
                        super::FileSystemAccess::FullAccess,
                        ash_sandboxing::NetworkAccess::Managed,
                    )
                    .with_host_acl_changes(super::local_acl_changes())
                    .with_file_system_isolation(super::local_isolation()),
                );
            }
        }
        let mut authorizations = vec![self.authorization.clone(), authorization.clone()];
        authorizations.extend(files);
        Ok((scope, authorizations))
    }

    async fn resolve(
        &self,
        value: &str,
        existing: bool,
        session_id: Option<&SessionId>,
        thread_id: Option<&ThreadId>,
        permission: DirPermission,
    ) -> Result<ResolvedFilePath, String> {
        self.authorization
            .ensure_active()
            .map_err(|error| error.to_string())?;
        let path = if value.starts_with("file:")
            && matches!(
                permission,
                DirPermission::ReadFiles | DirPermission::BrowseFiles | DirPermission::SearchFiles
            ) {
            crate::local_attachments::local_path(value)
                .ok_or_else(|| "invalid local file URI".to_string())?
        } else {
            PathBuf::from(value)
        };
        let thread_scope = thread_id
            .map(|thread_id| {
                self.dir_grants
                    .thread_scope(thread_id, permission)
                    .map_err(|error| error.to_string())
            })
            .transpose()?
            .flatten();
        let default = self.grant.authorize(permission).ok();
        let primary = thread_scope
            .as_ref()
            .map(|scope| scope.primary().clone())
            .or_else(|| default.clone());
        let mut authorizations = thread_scope
            .as_ref()
            .map(|scope| scope.authorizations().cloned().collect::<Vec<_>>())
            .unwrap_or_default();
        if let Some(default) = default {
            if !authorizations
                .iter()
                .any(|value| value.dir() == default.dir())
            {
                authorizations.push(default);
            }
        }
        if let Some(session_id) = session_id {
            if let Some(snapshot) = self
                .dir_grants
                .snapshot_for(session_id, permission)
                .map_err(|error| error.to_string())?
            {
                authorizations.extend(
                    snapshot
                        .authorizations()
                        .iter()
                        .filter(|authorization| authorization.ensure_active().is_ok())
                        .cloned(),
                );
            }
        }
        let mut attachment_thread = None;
        if let (Some(session), Some(thread), Some(requests)) =
            (session_id, thread_id, &self.permission_requests)
        {
            let snapshot = requests
                .threads
                .read_thread(thread)
                .await
                .map_err(|error| error.to_string())?;
            if let Some(turn) = snapshot
                .turns
                .iter()
                .rev()
                .find(|turn| turn.status == ash_protocol::TurnStatus::Running)
            {
                authorizations.extend(self.dir_grants.requested_authorizations(
                    session,
                    thread,
                    &turn.turn_id,
                    permission,
                ));
                if &snapshot.session_id == session {
                    attachment_thread = Some(snapshot);
                }
            }
        }
        let (authorization, relative, source) = if path.is_absolute() {
            authorizations
                .into_iter()
                .filter_map(|authorization| {
                    authorization
                        .dir()
                        .strip_canonical_prefix(&path)
                        .or_else(|_| {
                            ash_utils_path::strip_native_prefix(
                                &path,
                                authorization.dir().requested_path(),
                            )
                        })
                        .ok()
                        .map(|relative| (authorization, relative.to_path_buf()))
                })
                .max_by_key(|(authorization, _)| {
                    authorization.dir().canonical_path().components().count()
                })
                .map(|(auth, relative)| (auth, relative, PathSource::DirectoryGrant))
                .or_else(|| {
                    let snapshot = attachment_thread.as_ref()?;
                    let (auth, relative) =
                        crate::local_attachments::authorize(snapshot, &path, permission)?;
                    Some((auth, relative, PathSource::Attachment))
                })
                .ok_or_else(|| format!("path is outside the authorized directories: {value}"))?
        } else {
            (
                primary.ok_or_else(|| format!("directory permission required: {permission}"))?,
                path,
                PathSource::DirectoryGrant,
            )
        };
        let authorization = authorization.constrained_by(self.authorization.path_policy());
        let operation = if matches!(
            permission,
            DirPermission::WriteFiles | DirPermission::MutateRepository
        ) {
            ash_file_access::PathOperation::Write
        } else {
            ash_file_access::PathOperation::Read
        };
        if !authorization.path_policy().allows(&relative, operation) {
            return Err("path is denied by the permission profile".into());
        }
        let root = authorization.dir().clone();
        let absolute = if relative.as_os_str().is_empty() {
            Ok(root.canonical_path().to_path_buf())
        } else if existing {
            root.resolve_existing(&relative)
        } else {
            root.resolve_for_write(&relative)
        }
        .map_err(|_| format!("path is outside the authorized directories: {value}"))?;
        if !authorization.path_policy().allows(
            root.strip_canonical_prefix(&absolute)
                .map_err(|error| error.to_string())?,
            operation,
        ) {
            return Err("path is denied by the permission profile".into());
        }
        match permission {
            DirPermission::ReadFiles | DirPermission::InspectRepository => {
                super::ensure_local_file_access(&root, &absolute)
                    .map_err(|error| error.to_string())?;
            }
            DirPermission::WriteFiles | DirPermission::MutateRepository => {
                super::ensure_local_file_access(&root, &absolute)
                    .map_err(|error| error.to_string())?;
            }
            _ => {}
        }
        Ok(ResolvedFilePath {
            source,
            root: authorization.dir().clone(),
            authorization,
            relative,
            absolute,
        })
    }

    async fn review(
        &self,
        call: &ToolCall,
        session_id: Option<&SessionId>,
        thread_id: Option<&ThreadId>,
    ) -> Result<ActionReviewRequest, CoreError> {
        let permission = suite_file_permission(call.name.as_str())
            .ok_or_else(|| CoreError::Policy(format!("tool is not available: {}", call.name)))?;
        let path = call
            .arguments
            .get("path")
            .and_then(Value::as_str)
            .unwrap_or_else(|| {
                self.authorization
                    .dir()
                    .canonical_path()
                    .to_str()
                    .unwrap_or(".")
            });
        let resolved = self
            .resolve(path, false, session_id, thread_id, permission)
            .await
            .map_err(CoreError::Policy)?;
        self.file_review(call, path, &resolved, permission, None, None)
    }

    fn file_review(
        &self,
        call: &ToolCall,
        path: &str,
        resolved: &ResolvedFilePath,
        permission: DirPermission,
        provider: Option<&ActionReviewRequest>,
        sources: Option<&[ResolvedFilePath]>,
    ) -> Result<ActionReviewRequest, CoreError> {
        let write = permission == DirPermission::WriteFiles;
        let source_id = call.name.as_str();
        let mut identity =
            json!({"tool": source_id, "path": resolved.absolute, "arguments": call.arguments});
        if let Some(provider) = provider {
            identity["provider"] = json!(provider.action().digest().to_string());
            identity["directory"] = json!(resolved.root.id().to_string());
        }
        if let Some(sources) = sources {
            identity["source_files"] = json!(
                sources
                    .iter()
                    .map(|item| (&item.absolute, item.root.id().to_string()))
                    .collect::<Vec<_>>()
            );
        }
        let canonical =
            serde_json::to_vec(&identity).map_err(|error| CoreError::Policy(error.to_string()))?;
        let mut capabilities = vec![Capability::new(
            CapabilityKind::FileRead,
            match resolved.source {
                PathSource::Attachment => resolved.absolute.display().to_string(),
                PathSource::DirectoryGrant => resolved.root.canonical_path().display().to_string(),
            },
        )];
        if write {
            capabilities.push(Capability::new(
                CapabilityKind::FileWrite,
                resolved.absolute.display().to_string(),
            ));
        }
        if let Some(provider) = provider {
            capabilities.extend(provider.action().required_capabilities().iter().cloned());
        }
        if let Some(sources) = sources {
            capabilities.extend(sources.iter().map(|item| {
                Capability::new(
                    CapabilityKind::FileRead,
                    item.absolute.display().to_string(),
                )
            }));
        }
        let capabilities = CapabilitySet::new(capabilities);
        let review = ActionReviewRequest::new(
            ResolvedAction::new(
                ActionDigest::from_canonical_bytes(canonical),
                if write {
                    ActionKind::FileSystemMutation
                } else {
                    ActionKind::SystemOperation
                },
                format!("{} {}", source_id, resolved.absolute.display()),
                capabilities,
            ),
            provider.map_or_else(
                || ActionProvenance::new(ActionSource::BuiltInTool, source_id),
                |request| request.provenance().clone(),
            ),
            if let Some(provider) = provider {
                provider.sandbox().clone()
            } else if write {
                SandboxCompatibility::NotApplicable {
                    reason: "file mutation approval is host-mediated".into(),
                }
            } else {
                SandboxCompatibility::Supported(read_only_sandbox())
            },
            self.shell.action_policy_revision.clone(),
        );
        Ok(if write {
            let protected = super::is_protected_write_path(
                &resolved.root.requested_path().join(&resolved.relative),
            ) || super::is_protected_write_path(Path::new(path))
                || super::is_protected_write_path(&resolved.absolute);
            review.with_file_write(FileWriteReview {
                directory_id: resolved.root.id().to_string(),
                targets: vec![resolved.absolute.clone()],
                protected,
            })
        } else {
            review
        })
    }

    async fn grep(
        &self,
        call: &ToolCall,
        cancellation: &CancellationToken,
        session_id: Option<&SessionId>,
        thread_id: Option<&ThreadId>,
        editor: Option<&dyn TextDocumentEditor>,
    ) -> Result<ToolExecutionOutput, CoreError> {
        use super::grep_output::OutputMode;

        let mode = match call.arguments.get("output_mode").and_then(Value::as_str) {
            Some("content") => OutputMode::Content,
            Some("files_with_matches") => OutputMode::Summary(search::SummaryMode::Files),
            Some("count") => OutputMode::Summary(search::SummaryMode::Count),
            _ => {
                return Err(CoreError::Execution(
                    "grep output_mode must be content, files_with_matches, or count".into(),
                ));
            }
        };
        let pattern = string_arg(&call.arguments, "pattern")?;
        let path = nullable_string(&call.arguments, "path")?.unwrap_or_else(|| {
            self.authorization
                .dir()
                .canonical_path()
                .display()
                .to_string()
        });
        let resolved = self
            .resolve(
                &path,
                false,
                session_id,
                thread_id,
                DirPermission::SearchFiles,
            )
            .await
            .map_err(CoreError::Execution)?;
        let glob = nullable_string(&call.arguments, "glob")?;
        let case_insensitive = nullable_bool(&call.arguments, "case_insensitive")?.unwrap_or(false);
        let documents = match editor.filter(|_| resolved.source == PathSource::DirectoryGrant) {
            Some(editor) => {
                let documents = editor
                    .open_documents(resolved.root.canonical_path(), cancellation)
                    .await
                    .map_err(|error| CoreError::Execution(error.to_string()))?;
                Some(
                    documents
                        .into_iter()
                        .map(|document| search::DocumentContent {
                            path: document.path,
                            text: document.text,
                        })
                        .collect::<Vec<_>>(),
                )
            }
            None => None,
        };
        crate::host_runtime::blocking(|| {
            super::grep_output::execute(
                self.search.as_ref(),
                documents.as_deref(),
                &resolved,
                super::grep_output::Options {
                    pattern,
                    glob,
                    case_insensitive,
                    mode,
                },
                cancellation,
            )
        })
    }

    async fn glob(
        &self,
        call: &ToolCall,
        cancellation: &CancellationToken,
        session_id: Option<&SessionId>,
        thread_id: Option<&ThreadId>,
    ) -> Result<ToolExecutionOutput, CoreError> {
        let pattern = string_arg(&call.arguments, "pattern")?;
        let path = nullable_string(&call.arguments, "path")?.unwrap_or_else(|| {
            self.authorization
                .dir()
                .canonical_path()
                .display()
                .to_string()
        });
        let resolved = self
            .resolve(
                &path,
                false,
                session_id,
                thread_id,
                DirPermission::BrowseFiles,
            )
            .await
            .map_err(CoreError::Execution)?;
        let mut include_patterns = Vec::new();
        let mut exclude_patterns = super::LOCAL_DENIED_GLOBS
            .iter()
            .map(|s| (*s).to_owned())
            .collect::<Vec<_>>();
        match pattern.strip_prefix('!') {
            Some(exclude) => exclude_patterns.push(exclude.to_owned()),
            None => include_patterns.push(pattern.clone()),
        }
        let result = match crate::host_runtime::blocking(|| {
            self.search.glob_snapshot(
                &resolved.root,
                &search::GlobQuery {
                    scope: resolved.relative,
                    include_patterns,
                    exclude_patterns,
                    required_pattern: None,
                    max_results: 100,
                },
                cancellation,
            )
        }) {
            Ok(result) => result,
            Err(search::Error::Cancelled(reason)) => return Err(CoreError::Cancelled(reason)),
            Err(error) => return Ok(ToolExecutionOutput::Failure(error.to_string())),
        };
        let total = result.total_matches;
        let paths = result
            .paths
            .into_iter()
            .filter(|path| {
                resolved
                    .authorization
                    .path_policy()
                    .allows(path, ash_file_access::PathOperation::Read)
            })
            .map(|path| resolved.root.canonical_path().join(path))
            .collect::<Vec<_>>();
        let mut text = paths
            .iter()
            .map(|path| path.display().to_string())
            .collect::<Vec<_>>()
            .join("\n");
        if total > 100 {
            text.push_str(&format!("\n[{total} matches, showing first 100]"));
        }
        if text.is_empty() {
            text = format!("no files match {pattern}");
        }
        Ok(ToolExecutionOutput::Success(text))
    }

    async fn shell_session(
        &self,
        call: &ToolCall,
        authorization: &ToolAuthorization,
        cancellation: &CancellationToken,
        session_id: &SessionId,
        thread_id: &ThreadId,
        network_policy: Option<&network_proxy::NetworkPolicyHandle>,
    ) -> Result<ToolExecutionOutput, CoreError> {
        let action = string_arg(&call.arguments, "action")?;
        let owner = command_session_owner(session_id, thread_id);
        if matches!(action.as_str(), "read" | "wait") {
            let id = command_session_id(&call.arguments)?;
            let cursor = CommandSessionCursor {
                stdout: nullable_u64(&call.arguments, "stdout_cursor")?.unwrap_or(0),
                stderr: nullable_u64(&call.arguments, "stderr_cursor")?.unwrap_or(0),
            };
            let update = if action == "read" {
                self.shell
                    .executor
                    .read_session_async(
                        &owner,
                        &id,
                        cursor,
                        duration_arg(&call.arguments, "wait_ms")?,
                        cancellation,
                    )
                    .await
            } else {
                let wait_ms = nullable_u64(&call.arguments, "wait_ms")?.unwrap_or(43_200_000);
                if wait_ms > 43_200_000 {
                    return Err(CoreError::InvalidInput(
                        "wait_ms must not exceed 43200000".into(),
                    ));
                }
                self.shell
                    .executor
                    .wait_session(
                        &owner,
                        &id,
                        cursor,
                        Duration::from_millis(wait_ms),
                        cancellation,
                    )
                    .await
            }
            .map_err(|error| match error {
                ash_shell_command::ExecutionError::CancelledBeforeStart(reason) => {
                    CoreError::Cancelled(reason)
                }
                error => CoreError::Execution(super::execution_error(error)),
            })?;
            return Ok(ToolExecutionOutput::Success(session_update_json(
                &update, false,
            )?));
        }
        let controlled_command = if matches!(
            action.as_str(),
            "write" | "close_input" | "interrupt" | "resize"
        ) {
            let id = command_session_id(&call.arguments)?;
            Some(id)
        } else {
            None
        };
        if action == "start" {
            return async {
                let program = required_nullable_string(&call.arguments, "program")?;
                let arguments = required_nullable_strings(&call.arguments, "arguments")?;
                let command = format!("{program} {}", json!(arguments));
                // Bound the catalog independently of the terminal output buffer.
                let mut chars = command.chars();
                let mut command: String = chars.by_ref().take(1024).collect();
                if chars.next().is_some() {
                    command.push('…');
                }
                let working_directory =
                    required_nullable_string(&call.arguments, "working_directory")?;
                let wait = duration_arg(&call.arguments, "wait_ms")?;
                let execution_timeout_ms =
                    nullable_u64(&call.arguments, "timeout_ms")?.unwrap_or(30_000);
                if !(1..=43_200_000).contains(&execution_timeout_ms) {
                    return Err(CoreError::InvalidInput(
                        "timeout_ms must be between 1 and 43200000".into(),
                    ));
                }
                let resolved = self
                    .resolve(
                        &working_directory,
                        true,
                        Some(session_id),
                        Some(thread_id),
                        DirPermission::ExecuteCommands,
                    )
                    .await
                    .map_err(CoreError::Execution)?;
                let command_directory = if resolved.relative.as_os_str().is_empty() {
                    PathBuf::from(".")
                } else {
                    resolved.relative.clone()
                };
                let request = ShellCommandRequest::new(program, arguments, command_directory)
                    .map_err(|error| CoreError::Execution(error.to_string()))?
                    .with_dir_root(resolved.root.canonical_path())
                    .with_environment(
                        self.shell
                            .environments
                            .resolve(Some(session_id), Some(thread_id))?,
                    );
                let (scope, authorizations) = self
                    .command_scope_for(&resolved.authorization, Some(session_id), Some(thread_id))
                    .await?;
                let command_authorization = self
                    .dir_grants
                    .authorize_command(authorizations, cancellation)?;
                // Retire completed tool sessions unless a terminal still needs their output grant.
                self.command_authorizations
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner)
                    .retain(|id, access| {
                        !access.readers.is_empty()
                            || self
                                .shell
                                .executor
                                .command_session_is_running(&access.owner, id)
                                .unwrap_or(false)
                    });
                let authority = super::local_command_authority(
                    authorization,
                    self.shell.shell_policy,
                    Some(&scope),
                )?;
                let terminal = terminal_size(&call.arguments)?;
                let started_at = Instant::now();
                let started = self
                    .shell
                    .executor
                    .start_authorized_session_with_network(
                        request,
                        authority,
                        &command_authorization.cancellation(),
                        matches!(authority, CommandExecutionAuthority::Sandboxed(_))
                            .then_some(&scope),
                        network_policy,
                        owner.clone(),
                        ash_shell_command::CommandSessionOptions {
                            execution_timeout: Duration::from_millis(execution_timeout_ms),
                            wait_budget: wait,
                            terminal,
                        },
                    )
                    .map_err(|error| CoreError::Execution(super::execution_error(error)))?;
                match started {
                    CommandSessionStart::Completed(outcome) => {
                        Ok(ToolExecutionOutput::Success(session_outcome_json(outcome)?))
                    }
                    CommandSessionStart::Running(update) => {
                        self.command_authorizations
                            .lock()
                            .unwrap_or_else(std::sync::PoisonError::into_inner)
                            .insert(
                                update.session_id.clone(),
                                CommandAccess {
                                    owner: owner.clone(),
                                    authorization: command_authorization,
                                    call_id: call.id.clone(),
                                    command,
                                    started_at,
                                    terminal: terminal.is_some(),
                                    controller: None,
                                    readers: Default::default(),
                                },
                            );
                        Ok(ToolExecutionOutput::Success(session_update_json(
                            &update,
                            terminal.is_some(),
                        )?))
                    }
                }
            }
            .await;
        }
        let execute = || match action.as_str() {
            "write" => {
                let id = command_session_id(&call.arguments)?;
                let input = required_nullable_string(&call.arguments, "input")?;
                self.shell
                    .executor
                    .write_session(&owner, &id, input.into_bytes())
                    .map_err(|error| CoreError::Execution(super::execution_error(error)))?;
                Ok(ToolExecutionOutput::Success("input accepted".into()))
            }
            "close_input" => {
                let id = command_session_id(&call.arguments)?;
                self.shell
                    .executor
                    .close_session_input(&owner, &id)
                    .map_err(|error| CoreError::Execution(super::execution_error(error)))?;
                Ok(ToolExecutionOutput::Success("input closed".into()))
            }
            "interrupt" => {
                let id = command_session_id(&call.arguments)?;
                self.shell
                    .executor
                    .interrupt_session(&owner, &id)
                    .map_err(|error| CoreError::Execution(super::execution_error(error)))?;
                Ok(ToolExecutionOutput::Success("interrupt requested".into()))
            }
            "resize" => {
                let id = command_session_id(&call.arguments)?;
                let size = terminal_size(&call.arguments)?.ok_or_else(|| {
                    CoreError::Execution("resize requires terminal_rows and terminal_cols".into())
                })?;
                self.shell
                    .executor
                    .resize_session(&owner, &id, size)
                    .map_err(|error| CoreError::Execution(super::execution_error(error)))?;
                Ok(ToolExecutionOutput::Success("terminal resized".into()))
            }
            "terminate" => {
                let id = command_session_id(&call.arguments)?;
                self.shell
                    .executor
                    .terminate_session(&owner, &id)
                    .map_err(|error| CoreError::Execution(super::execution_error(error)))?;
                Ok(ToolExecutionOutput::Success("termination requested".into()))
            }
            _ => Err(CoreError::Execution(format!(
                "unsupported shell-session action: {action}"
            ))),
        };
        core_api::run_sync_callback(|| {
            if let Some(id) = controlled_command {
                // Keep ownership fixed until the operation reaches the existing grant gate.
                let commands = self
                    .command_authorizations
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
                let access = commands
                    .get(&id)
                    .filter(|access| access.owner == owner)
                    .ok_or_else(|| {
                        CoreError::Policy("command session authorization was not found".into())
                    })?;
                if access.controller.is_some() {
                    return Err(CoreError::Policy(
                        "the user controls this command's terminal input".into(),
                    ));
                }
                self.dir_grants
                    .execute_command(&access.authorization, execute)
            } else {
                execute()
            }
        })
    }

    async fn review_shell_session(
        &self,
        call: &ToolCall,
        session_id: Option<&SessionId>,
        thread_id: Option<&ThreadId>,
    ) -> Result<ActionReviewRequest, CoreError> {
        let action = string_arg(&call.arguments, "action")?;
        if action == "start" {
            let program = required_nullable_string(&call.arguments, "program")?;
            let arguments = required_nullable_strings(&call.arguments, "arguments")?;
            let working_directory = required_nullable_string(&call.arguments, "working_directory")?;
            let resolved = self
                .resolve(
                    &working_directory,
                    true,
                    session_id,
                    thread_id,
                    DirPermission::ExecuteCommands,
                )
                .await
                .map_err(CoreError::Policy)?;
            let request = ShellCommandRequest::new(program, arguments, &resolved.relative)
                .map_err(|error| CoreError::Policy(error.to_string()))?;
            return self.shell.prepare_session_at(
                request,
                &resolved.authorization,
                resolved.relative,
                &self
                    .sandbox_scope_for(&resolved.authorization, session_id, thread_id)
                    .await?,
            );
        }
        let canonical = serde_json::to_vec(&json!({
            "tool": "shell-session",
            "action": action,
            "sessionId": call.arguments.get("session_id"),
            "ownerSession": session_id,
            "ownerThread": thread_id,
        }))
        .map_err(|error| CoreError::Policy(error.to_string()))?;
        Ok(ActionReviewRequest::new(
            ResolvedAction::new(
                ActionDigest::from_canonical_bytes(canonical),
                ActionKind::LocalProcess(ProcessInvocationKind::Direct),
                format!("{action} an existing command session"),
                CapabilitySet::default(),
            ),
            ActionProvenance::new(ActionSource::BuiltInTool, "shell-session"),
            SandboxCompatibility::NotApplicable {
                reason: "the operation is restricted to an existing owner-bound process".into(),
            },
            self.shell.action_policy_revision.clone(),
        ))
    }
}

impl<B: ash_sandboxing::SandboxBackend> CommandTerminalService for LocalToolSuite<B> {
    fn background_shells(
        &self,
        session: &SessionId,
        thread: &ThreadId,
        selected: Option<&CommandSessionId>,
    ) -> BackgroundShells {
        let owner = command_session_owner(session, thread);
        let commands = self
            .command_authorizations
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let mut snapshot = BackgroundShells {
            commands: Vec::new(),
            output: None,
        };
        for (id, access) in commands.iter().filter(|(_, access)| access.owner == owner) {
            let _ = self
                .dir_grants
                .read_command_output(&access.authorization, || {
                    if Some(id) == selected {
                        snapshot.output = self
                            .shell
                            .executor
                            .read_session(
                                &owner,
                                id,
                                CommandSessionCursor::default(),
                                Duration::ZERO,
                            )
                            .ok();
                    }
                    if self
                        .shell
                        .executor
                        .command_session_is_running(&owner, id)
                        .unwrap_or(false)
                    {
                        snapshot.commands.push((
                            id.clone(),
                            access.command.clone(),
                            access.started_at.elapsed(),
                        ));
                    }
                    Ok(())
                });
        }
        snapshot
            .commands
            .sort_unstable_by(|a, b| a.2.cmp(&b.2).then_with(|| a.0.as_str().cmp(b.0.as_str())));
        snapshot
    }

    fn stop_background_shell(
        &self,
        session: &SessionId,
        thread: &ThreadId,
        id: &CommandSessionId,
    ) -> Result<bool, CoreError> {
        let owner = command_session_owner(session, thread);
        let commands = self
            .command_authorizations
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let Some(access) = commands.get(id).filter(|access| access.owner == owner) else {
            return Ok(false);
        };
        self.dir_grants.execute_command(&access.authorization, || {
            let shell = &self.shell.executor;
            if !shell
                .command_session_is_running(&owner, id)
                .unwrap_or(false)
            {
                return Ok(false);
            }
            shell
                .terminate_session(&owner, id)
                .map_err(|error| CoreError::Execution(super::execution_error(error)))?;
            Ok(true)
        })
    }

    fn command_terminal(
        &self,
        target: CommandTerminalTarget,
        connection: u64,
        is_closed: &dyn Fn() -> bool,
        action: CommandTerminalAction,
    ) -> Result<Option<CommandTerminalOutput>, CoreError> {
        let owner = command_session_owner(&target.session, &target.thread);
        let id = &target.id;
        let mut commands = self
            .command_authorizations
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if is_closed() {
            return Err(CoreError::Policy("terminal connection is closed".into()));
        }
        let access = commands.get_mut(id).filter(|access| {
            access.terminal && access.owner == owner && access.call_id == target.call
        });
        let Some(access) = access else {
            return if matches!(action, CommandTerminalAction::Detach) {
                Ok(None)
            } else {
                Err(CoreError::NotFound("command terminal".into()))
            };
        };
        if matches!(
            action,
            CommandTerminalAction::Detach | CommandTerminalAction::ReleaseInput
        ) {
            if access.controller == Some(connection) {
                access.controller = None;
            }
            if matches!(action, CommandTerminalAction::Detach) {
                access.readers.remove(&connection);
            }
            return Ok(None);
        }
        let shell = &self.shell.executor;
        let execution_error = |error| CoreError::Execution(super::execution_error(error));
        if matches!(action, CommandTerminalAction::Attach) {
            return self
                .dir_grants
                .read_command_output(&access.authorization, || {
                    if let std::collections::hash_map::Entry::Vacant(entry) =
                        access.readers.entry(connection)
                    {
                        entry.insert(
                            shell
                                .command_terminal_reader(&owner, id)
                                .map_err(execution_error)?,
                        );
                    }
                    Ok(None)
                });
        }
        if let CommandTerminalAction::Read(cursor) = action {
            return self
                .dir_grants
                .read_command_output(&access.authorization, || {
                    let output = match access.readers.get(&connection) {
                        Some(reader) => reader.read(cursor),
                        None => shell
                            .command_terminal_reader(&owner, id)
                            .map_err(execution_error)?
                            .read(cursor),
                    };
                    output
                        .map(Some)
                        .map_err(|error| execution_error(error.into()))
                });
        }
        self.dir_grants.execute_command(&access.authorization, || {
            match action {
                CommandTerminalAction::TakeInput => {
                    if access
                        .controller
                        .is_some_and(|controller| controller != connection)
                    {
                        return Err(CoreError::Policy(
                            "another window controls terminal input".into(),
                        ));
                    }
                    if shell
                        .command_terminal_reader(&owner, id)
                        .map_err(execution_error)?
                        .read(0)
                        .map_err(|error| execution_error(error.into()))?
                        .exited
                    {
                        return Err(CoreError::NotFound("running command terminal".into()));
                    }
                    access.controller = Some(connection);
                }
                CommandTerminalAction::Write(bytes) => {
                    if access.controller != Some(connection) {
                        return Err(CoreError::Policy(
                            "this window does not control terminal input".into(),
                        ));
                    }
                    shell
                        .write_session(&owner, id, bytes)
                        .map_err(execution_error)?;
                }
                CommandTerminalAction::Resize(size) => {
                    if access.controller != Some(connection) {
                        return Err(CoreError::Policy(
                            "this window does not control terminal input".into(),
                        ));
                    }
                    shell
                        .resize_session(&owner, id, size)
                        .map_err(execution_error)?;
                }
                CommandTerminalAction::Attach
                | CommandTerminalAction::Detach
                | CommandTerminalAction::Read(_)
                | CommandTerminalAction::ReleaseInput => {
                    unreachable!()
                }
            }
            Ok(None)
        })
    }

    fn release_connection(&self, connection: u64) {
        let mut commands = self
            .command_authorizations
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        for access in commands.values_mut() {
            access.readers.remove(&connection);
            if access.controller == Some(connection) {
                access.controller = None;
            }
        }
    }
}

impl<B: ash_sandboxing::SandboxBackend> ToolService for LocalToolSuite<B> {
    fn tool_set(&self, name: &ToolName) -> Option<&'static str> {
        match name.as_str() {
            "read_file" | "write_file" | "edit" | "rename_symbol" => Some("core.files"),
            "grep" | "glob" | "find_symbol_references" => Some("core.search"),
            "shell-session" => Some("core.execution"),
            _ => None,
        }
    }

    fn supports_parallel(&self, call: &ToolCall) -> bool {
        matches!(
            self.tool_category(&call.name),
            Some(ash_protocol::ToolCategory::Read | ash_protocol::ToolCategory::Search)
        )
    }

    fn tool_category(&self, name: &ToolName) -> Option<ash_protocol::ToolCategory> {
        use ash_protocol::ToolCategory;
        match name.as_str() {
            "read_file" => Some(ToolCategory::Read),
            "write_file" | "edit" | "rename_symbol" => Some(ToolCategory::Edit),
            "grep" | "glob" | "find_symbol_references" => Some(ToolCategory::Search),
            "shell-session" => Some(ToolCategory::Execute),
            _ => None,
        }
    }

    fn definitions(&self) -> Vec<ToolDefinition> {
        self.definitions.clone()
    }

    fn activity(&self, call: &ToolCall) -> Option<ash_protocol::ToolActivity> {
        use ash_protocol::ToolActivity;
        let path = || {
            Some(
                nullable_string(&call.arguments, "path")
                    .ok()?
                    .unwrap_or_else(|| {
                        self.authorization
                            .dir()
                            .canonical_path()
                            .display()
                            .to_string()
                    }),
            )
        };
        match call.name.as_str() {
            "read_file" => Some(ToolActivity::FileRead {
                path: string_arg(&call.arguments, "path").ok()?,
                offset: nullable_u64(&call.arguments, "offset").ok()?.unwrap_or(1),
                limit: nullable_u64(&call.arguments, "limit").ok()?.unwrap_or(2000),
            }),
            "grep" => Some(ToolActivity::FileSearch {
                pattern: string_arg(&call.arguments, "pattern").ok()?,
                path: path()?,
            }),
            "glob" => Some(ToolActivity::FileList {
                pattern: string_arg(&call.arguments, "pattern").ok()?,
                path: path()?,
            }),
            "find_symbol_references" => Some(ToolActivity::Search {
                target: string_arg(&call.arguments, "path").ok()?,
            }),
            "write_file" | "edit" | "rename_symbol" => Some(ToolActivity::FileEdit {
                path: string_arg(&call.arguments, "path").ok()?,
            }),
            "shell-session" if call.arguments.get("action")?.as_str()? == "start" => {
                Some(ToolActivity::Command {
                    program: required_nullable_string(&call.arguments, "program").ok()?,
                    arguments: required_nullable_strings(&call.arguments, "arguments").ok()?,
                    working_directory: required_nullable_string(
                        &call.arguments,
                        "working_directory",
                    )
                    .ok()?,
                })
            }
            "shell-session" => Some(ToolActivity::Run),
            _ => None,
        }
    }

    fn prepare_with_facts<'a>(
        &'a self,
        call: &'a ToolCall,
        facts: &'a ToolExecutionFacts,
    ) -> ash_core::ToolServiceFuture<'a, ActionReviewRequest> {
        Box::pin(self.review_for_call(call, facts))
    }

    fn execute_async<'a>(
        &'a self,
        call: &'a ToolCall,
        authorization: &'a ToolAuthorization,
        cancellation: &'a CancellationToken,
        facts: &'a ToolExecutionFacts,
        interactions: Arc<dyn ash_core::ToolInteractionService>,
        sink: &'a mut dyn ToolOutputSink,
    ) -> ash_core::ToolServiceFuture<'a> {
        Box::pin(self.execute_bound(
            call,
            authorization,
            cancellation,
            facts,
            Some(interactions),
            sink,
        ))
    }
}

impl<B: ash_sandboxing::SandboxBackend> LocalToolSuite<B> {
    async fn review_for_call(
        &self,
        call: &ToolCall,
        facts: &ToolExecutionFacts,
    ) -> Result<ActionReviewRequest, CoreError> {
        if call.name.as_str() == "request_permissions" {
            return self
                .permission_requests
                .as_ref()
                .ok_or_else(|| CoreError::Policy("permission requests are unavailable".into()))?
                .prepare(call);
        }
        let identity = facts.execution_identity().ok_or_else(|| {
            CoreError::Policy("local tools require durable caller identity".into())
        })?;
        let session = Some(identity.session_id());
        let thread = Some(identity.thread_id());
        match call.name.as_str() {
            "shell-session" => self.review_shell_session(call, session, thread).await,
            _ => self.review(call, session, thread).await,
        }
    }

    async fn execute_bound(
        &self,
        call: &ToolCall,
        authorization: &ToolAuthorization,
        cancellation: &CancellationToken,
        facts: &ToolExecutionFacts,
        interactions: Option<Arc<dyn ash_core::ToolInteractionService>>,
        sink: &mut dyn ToolOutputSink,
    ) -> Result<ToolExecutionOutput, CoreError> {
        if call.name.as_str() == "request_permissions"
            && let Some(interactions) = &interactions
        {
            return self
                .permission_requests
                .as_ref()
                .ok_or_else(|| CoreError::Policy("permission requests are unavailable".into()))?
                .execute(call, cancellation, facts, interactions.as_ref())
                .await;
        }
        let identity = facts.execution_identity().ok_or_else(|| {
            CoreError::Execution("local tools require durable caller identity".into())
        })?;
        match call.name.as_str() {
            "find_symbol_references" => {
                return self.execute_references(call, identity, cancellation).await;
            }
            "rename_symbol" => {
                return self
                    .execute_rename(call, facts, identity, cancellation)
                    .await;
            }
            "read_file" | "write_file" | "edit" | "grep" => {
                return self.execute_files(call, cancellation, facts, sink).await;
            }
            _ => {}
        }
        let network = if call.name.as_str() == "shell-session"
            && let Some(interactions) = interactions
        {
            let starts_process =
                call.arguments.get("action").and_then(Value::as_str) == Some("start");
            let review = self.review_for_call(call, facts).await?;
            if starts_process
                && matches!(review.sandbox(), SandboxCompatibility::Supported(policy)
                if policy.network() == ash_sandboxing::NetworkAccess::Managed)
            {
                Some(crate::network_policy::for_execution(review, interactions))
            } else {
                None
            }
        } else {
            None
        };
        let scope = format!("{}:{}", identity.thread_id(), identity.turn_id());
        let output = self
            .execute_scoped_with_network(
                call,
                authorization,
                cancellation,
                &scope,
                Some(identity.session_id()),
                Some(identity.thread_id()),
                network.as_ref(),
            )
            .await?;
        if let ToolExecutionOutput::Success(text) = &output {
            sink.emit(ToolOutputStream::Stdout, text.clone())?;
        }
        Ok(output)
    }

    #[cfg(test)]
    pub(super) async fn execute_scoped(
        &self,
        call: &ToolCall,
        authorization: &ToolAuthorization,
        cancellation: &CancellationToken,
        scope: &str,
        session_id: Option<&SessionId>,
        thread_id: Option<&ThreadId>,
    ) -> Result<ToolExecutionOutput, CoreError> {
        self.execute_scoped_with_network(
            call,
            authorization,
            cancellation,
            scope,
            session_id,
            thread_id,
            None,
        )
        .await
    }

    async fn execute_scoped_with_network(
        &self,
        call: &ToolCall,
        authorization: &ToolAuthorization,
        cancellation: &CancellationToken,
        scope: &str,
        session_id: Option<&SessionId>,
        thread_id: Option<&ThreadId>,
        network_policy: Option<&network_proxy::NetworkPolicyHandle>,
    ) -> Result<ToolExecutionOutput, CoreError> {
        if call.name.as_str() == "shell-session" {
            let session_id = session_id.ok_or_else(|| {
                CoreError::Execution("shell-session requires a durable Session owner".into())
            })?;
            let thread_id = thread_id.ok_or_else(|| {
                CoreError::Execution("shell-session requires a durable Thread owner".into())
            })?;
            return self
                .shell_session(
                    call,
                    authorization,
                    cancellation,
                    session_id,
                    thread_id,
                    network_policy,
                )
                .await;
        }
        cancellation
            .check()
            .map_err(|signal| CoreError::Cancelled(signal.reason().to_string()))?;
        match call.name.as_str() {
            "read_file" | "write_file" | "edit" => {
                self.execute_document_tool(
                    call,
                    scope,
                    session_id,
                    thread_id,
                    None,
                    None,
                    cancellation,
                )
                .await
            }
            "grep" => {
                self.grep(call, cancellation, session_id, thread_id, None)
                    .await
            }
            "glob" => self.glob(call, cancellation, session_id, thread_id).await,
            _ => Ok(ToolExecutionOutput::Failure(format!(
                "tool is not available: {}",
                call.name
            ))),
        }
    }
}

#[cfg(test)]
#[path = "suite_tests.rs"]
mod tests;

fn command_session_owner(session_id: &SessionId, thread_id: &ThreadId) -> CommandSessionOwner {
    CommandSessionOwner::new(session_id.to_string(), thread_id.to_string(), "local")
}

fn command_session_id(arguments: &Value) -> Result<CommandSessionId, CoreError> {
    CommandSessionId::new(required_nullable_string(arguments, "session_id")?)
        .map_err(CoreError::Execution)
}

fn duration_arg(arguments: &Value, name: &str) -> Result<Duration, CoreError> {
    let millis = nullable_u64(arguments, name)?.unwrap_or(0);
    if millis > 30_000 {
        return Err(CoreError::Execution(format!(
            "{name} must not exceed 30000"
        )));
    }
    Ok(Duration::from_millis(millis))
}

fn terminal_size(arguments: &Value) -> Result<Option<CommandTerminalSize>, CoreError> {
    let rows = nullable_u64(arguments, "terminal_rows")?;
    let cols = nullable_u64(arguments, "terminal_cols")?;
    match (rows, cols) {
        (None, None) => Ok(None),
        (Some(rows), Some(cols)) => Ok(Some(CommandTerminalSize {
            rows: u16::try_from(rows)
                .map_err(|_| CoreError::Execution("terminal_rows is too large".into()))?,
            cols: u16::try_from(cols)
                .map_err(|_| CoreError::Execution("terminal_cols is too large".into()))?,
        })),
        _ => Err(CoreError::Execution(
            "terminal_rows and terminal_cols must be supplied together".into(),
        )),
    }
}

fn required_nullable_string(arguments: &Value, name: &str) -> Result<String, CoreError> {
    nullable_string(arguments, name)?
        .ok_or_else(|| CoreError::Execution(format!("{name} is required for this action")))
}

fn required_nullable_strings(arguments: &Value, name: &str) -> Result<Vec<String>, CoreError> {
    let value = arguments
        .get(name)
        .ok_or_else(|| CoreError::Execution(format!("missing {name}")))?;
    let values = value
        .as_array()
        .ok_or_else(|| CoreError::Execution(format!("{name} must be an array for this action")))?;
    values
        .iter()
        .map(|value| {
            value
                .as_str()
                .map(str::to_owned)
                .ok_or_else(|| CoreError::Execution(format!("{name} entries must be strings")))
        })
        .collect()
}

fn session_update_json(
    update: &ash_shell_command::CommandSessionUpdate,
    terminal: bool,
) -> Result<String, CoreError> {
    let (status, exit) = match &update.status {
        CommandSessionStatus::Running => ("running", None),
        CommandSessionStatus::Exited(exit) => ("exited", Some(*exit)),
        CommandSessionStatus::SandboxDenied => ("sandbox_denied", None),
        CommandSessionStatus::Cancelled => ("cancelled", None),
        CommandSessionStatus::TimedOut => ("timed_out", None),
        CommandSessionStatus::Terminated => ("terminated", None),
        CommandSessionStatus::Failed(_) => ("failed", None),
    };
    let mut result = json!({
        "session_id": update.session_id.as_str(),
        "status": status,
        "exit_status": exit,
        "error": match &update.status {
            CommandSessionStatus::Failed(message) => Some(message.as_str()),
            _ => None,
        },
        "stdout": {
            "text": update.stdout.text,
            "next_cursor": update.stdout.next_cursor,
            "gap": update.stdout.gap,
        },
        "stderr": {
            "text": update.stderr.text,
            "next_cursor": update.stderr.next_cursor,
            "gap": update.stderr.gap,
        },
    });
    if terminal {
        result["terminal"] = true.into();
    }
    serde_json::to_string_pretty(&result).map_err(|error| CoreError::Execution(error.to_string()))
}

fn session_outcome_json(
    outcome: ash_shell_command::CommandExecutionOutcome,
) -> Result<String, CoreError> {
    let value = match outcome {
        ash_shell_command::CommandExecutionOutcome::Completed(output) => json!({
            "status": "exited",
            "exit_code": output.exit_code,
            "stdout": output.stdout,
            "stderr": output.stderr,
            "stdout_truncated": output.stdout_truncated,
            "stderr_truncated": output.stderr_truncated,
        }),
        ash_shell_command::CommandExecutionOutcome::SandboxDenied(denial) => json!({
            "status": "sandbox_denied",
            "reason": denial.reason(),
            "output": denial.output(),
            "replay_safety": denial.replay_safety(),
        }),
    };
    serde_json::to_string_pretty(&value).map_err(|error| CoreError::Execution(error.to_string()))
}

fn symbol_position(arguments: &Value) -> Result<LanguagePositionDto, CoreError> {
    let index = |name: &str| {
        arguments
            .get(name)
            .and_then(Value::as_u64)
            .and_then(|value| u32::try_from(value).ok())
            .and_then(|value| value.checked_sub(1))
            .ok_or_else(|| CoreError::Policy(format!("{name} must be a positive 1-based position")))
    };
    Ok(LanguagePositionDto {
        line_index: index("line")?,
        column_index: index("column")?,
    })
}

fn symbol_name(arguments: &Value, name: &str) -> Result<String, CoreError> {
    let value = string_arg(arguments, name)?;
    if value.trim().is_empty() || value.len() > 1024 || value.chars().any(char::is_control) {
        return Err(CoreError::Policy(format!(
            "{name} must contain a single non-empty symbol name"
        )));
    }
    Ok(value)
}

fn string_arg(arguments: &Value, name: &str) -> Result<String, CoreError> {
    arguments
        .get(name)
        .and_then(Value::as_str)
        .map(str::to_owned)
        .ok_or_else(|| CoreError::Execution(format!("{name} must be a string")))
}

fn nullable_string(arguments: &Value, name: &str) -> Result<Option<String>, CoreError> {
    match arguments.get(name) {
        Some(Value::Null) | None => Ok(None),
        Some(value) => value
            .as_str()
            .map(|value| Some(value.to_owned()))
            .ok_or_else(|| CoreError::Execution(format!("{name} must be a string or null"))),
    }
}

fn nullable_u64(arguments: &Value, name: &str) -> Result<Option<u64>, CoreError> {
    match arguments.get(name) {
        Some(Value::Null) | None => Ok(None),
        Some(value) => value
            .as_u64()
            .map(Some)
            .ok_or_else(|| CoreError::Execution(format!("{name} must be an integer or null"))),
    }
}

fn nullable_bool(arguments: &Value, name: &str) -> Result<Option<bool>, CoreError> {
    match arguments.get(name) {
        Some(Value::Null) | None => Ok(None),
        Some(value) => value
            .as_bool()
            .map(Some)
            .ok_or_else(|| CoreError::Execution(format!("{name} must be a boolean or null"))),
    }
}

pub(super) fn limit_matches(output: &str, line_limit: usize) -> String {
    let lines = output.lines().collect::<Vec<_>>();
    let total = lines.len();
    let mut result = lines
        .into_iter()
        .take(100)
        .map(|line| {
            if line.chars().count() > line_limit {
                format!(
                    "{} [... line truncated ...]",
                    line.chars().take(line_limit).collect::<String>()
                )
            } else {
                line.to_owned()
            }
        })
        .collect::<Vec<_>>()
        .join("\n");
    if total > 100 {
        result.push_str(&format!("\n[{total} matches, showing first 100]"));
    }
    result
}

async fn read_page(
    call: &ToolCall,
    resolved: &ResolvedFilePath,
    editor: Option<&ConnectionDocuments>,
    baseline: Option<&ReadBaseline>,
    cancellation: &CancellationToken,
) -> Result<(ToolExecutionOutput, ReadBaseline), CoreError> {
    let offset = nullable_u64(&call.arguments, "offset")?.unwrap_or(1);
    let limit = nullable_u64(&call.arguments, "limit")?.unwrap_or(2000);
    if offset == 0 || limit == 0 {
        return Err(CoreError::Execution(
            "offset and limit must be greater than zero".into(),
        ));
    }
    let mut page = ReadOutput::new(offset);
    if let Some(editor) = editor {
        match editor
            .read_range(
                &resolved.absolute,
                &resolved.authorization,
                offset,
                limit,
                cancellation,
            )
            .await
            .map_err(|e| CoreError::Execution(e.to_string()))?
        {
            TextDocumentReadResult::Range {
                version,
                text,
                more,
            } => {
                if version.is_empty()
                    || version.len() > 256
                    || text.len() > MAX_READ_PAGE_BYTES
                    || text.contains('\0')
                {
                    return Err(CoreError::Execution("invalid editor text range".into()));
                }
                let mut more = more;
                for line in text.lines() {
                    if page.shown >= limit {
                        return Err(CoreError::Execution(
                            "document returned more lines than requested".into(),
                        ));
                    }
                    if !page.push(line) {
                        more = true;
                        break;
                    }
                }
                if more && page.shown == 0 {
                    return Err(CoreError::Execution(
                        "empty editor page with continuation".into(),
                    ));
                }
                let end = if more {
                    TextPageEnd::More
                } else {
                    TextPageEnd::Eof
                };
                return Ok((page.finish(end), ReadBaseline::Editor(version)));
            }
            TextDocumentReadResult::Unloaded => {}
            TextDocumentReadResult::Failed { message } => {
                return Err(CoreError::Execution(message));
            }
            _ => {
                return Err(CoreError::Execution(
                    "editor did not return a text range".into(),
                ));
            }
        }
    }
    let previous = match baseline {
        Some(ReadBaseline::Disk(cursor)) => Some(cursor),
        _ => None,
    };
    ash_async_utils::runtime::blocking(|| {
        let relative = resolved
            .root
            .strip_canonical_prefix(&resolved.absolute)
            .map_err(|error| CoreError::Policy(error.to_string()))?;
        let result = LocalFileSystem::from_authorization(resolved.authorization.clone())
            .read_text_page(
                relative,
                TextPageRequest {
                    offset,
                    limit,
                    scan_bytes: MAX_READ_SCAN_BYTES,
                    // Enough for 2000 four-byte scalars, BOM, CRLF and a truncation witness.
                    line_bytes: 4 * (MAX_READ_LINE_CHARS + 1) + 8,
                },
                previous,
                cancellation,
                |raw| {
                    let line = raw
                        .strip_suffix("\r\n")
                        .or_else(|| raw.strip_suffix('\n'))
                        .unwrap_or(raw);
                    page.push(line)
                },
            )
            .map_err(|e| match e {
                FileSystemError::Cancelled => CoreError::Cancelled("file read cancelled".into()),
                FileSystemError::NotFound(_) => {
                    CoreError::Execution(format!("file not found: {}", resolved.absolute.display()))
                }
                other => CoreError::Execution(other.to_string()),
            })?;
        Ok((page.finish(result.end), ReadBaseline::Disk(result.cursor)))
    })
}

/// Apply the same byte budget to numbered disk and editor lines. A rejected
/// line is the next page's first line, including when numbering consumed the space.
struct ReadOutput {
    offset: u64,
    shown: u64,
    text: String,
}

impl ReadOutput {
    fn new(offset: u64) -> Self {
        Self {
            offset,
            shown: 0,
            text: String::new(),
        }
    }

    fn push(&mut self, line: &str) -> bool {
        let before = self.text.len();
        if self.shown > 0 {
            self.text.push('\n');
        }
        write!(self.text, "{:>6}\t", self.offset.saturating_add(self.shown)).unwrap();
        if line.len() > MAX_READ_LINE_CHARS
            && let Some((end, _)) = line.char_indices().nth(MAX_READ_LINE_CHARS)
        {
            self.text.push_str(&line[..end]);
            self.text.push_str(" [... line truncated ...]");
        } else {
            self.text.push_str(line);
        }
        // Leave room for our continuation and the model input layer's 512-byte reserve.
        if self.text.len() > MAX_READ_PAGE_BYTES - 640 {
            self.text.truncate(before);
            return false;
        }
        self.shown += 1;
        true
    }

    fn finish(mut self, end: TextPageEnd) -> ToolExecutionOutput {
        let separator = if self.shown > 0 { "\n" } else { "" };
        match end {
            TextPageEnd::Eof => {
                if self.shown == 0 && self.offset == 1 {
                    self.text.push_str("(file is empty)");
                }
                return ToolExecutionOutput::Success(self.text);
            }
            TextPageEnd::More => write!(self.text, "{separator}[... more lines available"),
            TextPageEnd::LineTail => {
                write!(self.text, "{separator}[... line tail skipped on next read")
            }
            TextPageEnd::ScanLimit { position } => write!(
                self.text,
                "{separator}[... scan limit reached at byte {position}"
            ),
        }
        .unwrap();
        write!(
            self.text,
            ", continue with offset={}]",
            self.offset.saturating_add(self.shown)
        )
        .unwrap();
        ToolExecutionOutput::Success(self.text)
    }
}

fn replace_text(
    path: &str,
    text: &str,
    old: &str,
    new: &str,
    replace_all: bool,
) -> Result<(String, usize), String> {
    let format = TextFileFormat::for_existing(&text);
    let old = format.normalize_fragment(&old);
    let new = format.normalize_fragment(&new);
    if old == new {
        return Err("new_string must differ from old_string".into());
    }
    let matches = TextFileFormat::matching_ranges(&text, &old);
    let count = matches.len();
    if count == 0 {
        return Err(format!(
            "old_string not found in {path}. Re-read the file: the content may differ from what you expect (check whitespace and indentation)"
        ));
    }
    if count > 1 && !replace_all {
        return Err(format!(
            "old_string matches {count} locations in {path}. Extend it with more surrounding context to make it unique, or set replace_all to true"
        ));
    }
    let replacement_line = text[..matches[0].start].lines().count().max(1);
    let mut replaced = String::new();
    let mut cursor = 0;
    for range in matches
        .into_iter()
        .take(if replace_all { count } else { 1 })
    {
        replaced.push_str(&text[cursor..range.start]);
        replaced.push_str(&new);
        cursor = range.end;
    }
    replaced.push_str(&text[cursor..]);
    let replaced = format.finish_edit(replaced);
    Ok((replaced, replacement_line))
}

fn edit_excerpt(text: &str, line: usize) -> String {
    let lines = text.lines().collect::<Vec<_>>();
    let start = line.saturating_sub(5).min(lines.len());
    let end = start.saturating_add(9).min(lines.len());
    lines[start..end]
        .iter()
        .enumerate()
        .map(|(i, line)| format!("{:>6}\t{}", start + i + 1, line))
        .collect::<Vec<_>>()
        .join("\n")
}
