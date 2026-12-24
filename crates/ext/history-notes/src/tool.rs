use crate::NotesStore;
use ash_core::ThreadController;
use async_utils::CancellationToken;
use serde_json::Value;
use serde_json::json;
use std::sync::Arc;
use std::sync::Weak;
use tools::ToolContent;
use tools::ToolDefinition;
use tools::ToolExecutionFuture;
use tools::ToolExecutionOutcome;
use tools::ToolExecutor;
use tools::ToolInputSchema;
use tools::ToolInvocation;
use tools::ToolLoading;
use tools::ToolName;
use tools::ToolOutput;
use tools::ToolOutputSchema;
use tools::ToolPayload;
use tools::ToolSchemaMode;
use tools::ToolStartFailure;

const MAX_QUERY_BYTES: usize = 2048;
const LIST_LIMIT: usize = 100;
const SEARCH_LIMIT: usize = 50;
const EXCERPT_CHARS: usize = 1000;

pub(crate) struct HistoryTool {
    name: &'static str,
    threads: Weak<ThreadController>,
    notes: Arc<NotesStore>,
}
impl HistoryTool {
    pub(crate) fn new(
        name: &'static str,
        threads: Weak<ThreadController>,
        notes: Arc<NotesStore>,
    ) -> Self {
        Self {
            name,
            threads,
            notes,
        }
    }
    async fn run(&self, invocation: &ToolInvocation) -> Result<Value, String> {
        let cancellation = invocation.context().cancellation();
        cancellation.check().map_err(|e| e.reason().to_string())?;
        let session = invocation
            .context()
            .session_id()
            .ok_or("History requires a bound Session")?;
        let thread = invocation
            .context()
            .thread_id()
            .ok_or("History requires a bound Thread")?;
        let threads = self.threads.upgrade().ok_or("Thread owner has stopped")?;
        let snapshot = threads
            .read_thread(thread)
            .await
            .map_err(|e| e.to_string())?;
        if &snapshot.session_id != session
            || !snapshot
                .turns
                .iter()
                .any(|turn| turn.turn_id.as_str() == invocation.turn_id().as_str())
        {
            return Err("History caller does not own this Thread/Turn".into());
        }
        let ToolPayload::FunctionArguments(value) = invocation.payload() else {
            return Err("History requires function arguments".into());
        };
        let args = value
            .as_object()
            .ok_or("History arguments must be an object")?;
        let allowed: &[&str] = match self.name {
            "history_list" | "notes_list" => &["offset"],
            "history_read" => &["item_id", "offset"],
            "history_search" | "notes_search" => &["query", "offset"],
            "notes_read" => &["path", "offset"],
            "notes_write" => &["path", "body", "expected_revision"],
            _ => return Err("Unknown history operation".into()),
        };
        if args.keys().any(|key| !allowed.contains(&key.as_str())) {
            return Err("Unknown history argument".into());
        }
        let string = |key: &str| {
            args.get(key)
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| format!("{key} must be non-empty text"))
        };
        let offset = match args.get("offset") {
            Some(value) => usize::try_from(
                value
                    .as_u64()
                    .ok_or("offset must be a non-negative integer")?,
            )
            .map_err(|_| "offset exceeds the platform limit")?,
            None => 0,
        };
        let query = || {
            let query = string("query")?;
            if query.len() > MAX_QUERY_BYTES {
                return Err(format!("query exceeds {MAX_QUERY_BYTES} bytes"));
            }
            Ok(query)
        };
        let result = match self.name {
            "history_list" => {
                let (items, next_offset) = list_page(
                    &snapshot.items,
                    offset,
                    |item| json!({"item_id":item.item_id(),"turn_id":item.turn_id()}),
                );
                json!({"items":items,"next_offset":next_offset})
            }
            "history_read" => {
                let id = string("item_id")?;
                let item = snapshot
                    .items
                    .iter()
                    .find(|item| item.item_id().as_str() == id)
                    .ok_or("History item was not found")?;
                page(
                    &serde_json::to_string(item).map_err(|e| e.to_string())?,
                    offset,
                )?
            }
            "history_search" => {
                let query = query()?;
                let (items, next_offset) =
                    search_page(&snapshot.items, offset, cancellation, |item| {
                        let text = serde_json::to_string(item).map_err(|e| e.to_string())?;
                        let Some((start, excerpt)) = match_excerpt(&text, query) else {
                            return Ok(None);
                        };
                        Ok(Some(json!({
                            "item_id": item.item_id(),
                            "excerpt": excerpt,
                            "excerpt_offset": start,
                        })))
                    })?;
                json!({"items":items,"next_offset":next_offset})
            }
            "notes_write" => {
                let note = self
                    .notes
                    .write(
                        session,
                        thread,
                        string("path")?,
                        string("body")?,
                        args.get("expected_revision")
                            .and_then(Value::as_i64)
                            .ok_or("expected_revision must be a non-negative integer")?,
                        cancellation,
                    )
                    .await?;
                // The transaction has committed. A late cancellation cannot undo this revision.
                return Ok(json!({"path":note.path,"revision":note.revision}));
            }
            name => {
                let notes = self.notes.list(session, thread).await?;
                match name {
                    "notes_list" => {
                        let (notes, next_offset) = list_page(
                            &notes,
                            offset,
                            |note| json!({"path":note.path,"revision":note.revision}),
                        );
                        json!({"notes":notes,"next_offset":next_offset})
                    }
                    "notes_read" => {
                        let path = string("path")?;
                        let note = notes
                            .iter()
                            .find(|note| note.path == path)
                            .ok_or("Note was not found")?;
                        json!({"path":note.path,"revision":note.revision,"page":page(&note.body,offset)?})
                    }
                    "notes_search" => {
                        let query = query()?;
                        let (notes, next_offset) =
                            search_page(&notes, offset, cancellation, |note| {
                                Ok(note_hit(note, query))
                            })?;
                        json!({"notes":notes,"next_offset":next_offset})
                    }
                    _ => return Err("Unknown note operation".into()),
                }
            }
        };
        cancellation.check().map_err(|e| e.reason().to_string())?;
        if serde_json::to_vec(&result)
            .map_err(|e| e.to_string())?
            .len()
            > tools::DEFAULT_TOOL_OUTPUT_MAX_BYTES
        {
            return Err("History result exceeds its read limit".into());
        }
        Ok(result)
    }
}
impl ToolExecutor for HistoryTool {
    fn tool_set(&self) -> Option<&'static str> {
        Some("core.memory")
    }

    fn category(&self) -> Option<protocol::ToolCategory> {
        Some(protocol::ToolCategory::Memory)
    }

    fn activity(&self, _call: &tools::ToolCall) -> Option<tools::ToolActivity> {
        use tools::ToolActivity;
        match self.name {
            "history_list" => Some(ToolActivity::List {
                target: "history".into(),
            }),
            "history_read" => Some(ToolActivity::Read {
                target: "history".into(),
            }),
            "history_search" => Some(ToolActivity::Search {
                target: "history".into(),
            }),
            "notes_read" => Some(ToolActivity::Read {
                target: "notes".into(),
            }),
            "notes_list" => Some(ToolActivity::List {
                target: "notes".into(),
            }),
            "notes_search" => Some(ToolActivity::Search {
                target: "notes".into(),
            }),
            "notes_write" => Some(ToolActivity::Edit {
                target: "notes".into(),
            }),
            _ => None,
        }
    }

    fn definition(&self) -> ToolDefinition {
        let description = match self.name {
            "history_list" => crate::tool_descriptions::HISTORY_LIST,
            "history_read" => crate::tool_descriptions::HISTORY_READ,
            "history_search" => crate::tool_descriptions::HISTORY_SEARCH,
            "notes_list" => crate::tool_descriptions::NOTES_LIST,
            "notes_read" => crate::tool_descriptions::NOTES_READ,
            "notes_search" => crate::tool_descriptions::NOTES_SEARCH,
            "notes_write" => crate::tool_descriptions::NOTES_WRITE,
            _ => unreachable!("registered history and note tool"),
        };
        let offset = json!({"type":"integer","minimum":0});
        let path = json!({"type":"string","minLength":1,"maxLength":256});
        let properties = match self.name {
            "history_list" | "notes_list" => json!({"offset":offset}),
            "history_read" => {
                json!({"item_id":{"type":"string","minLength":1},"offset":offset})
            }
            "history_search" | "notes_search" => {
                json!({"query":{"type":"string","minLength":1,"maxLength":MAX_QUERY_BYTES},"offset":offset})
            }
            "notes_read" => {
                json!({"path":path,"offset":offset})
            }
            "notes_write" => {
                json!({"path":path,"body":{"type":"string","minLength":1},"expected_revision":{"type":"integer","minimum":0}})
            }
            _ => unreachable!("registered history and note tool"),
        };
        let required = properties
            .as_object()
            .unwrap()
            .keys()
            .cloned()
            .collect::<Vec<_>>();
        let schema = json!({
            "type":"object", "properties":properties, "required":required, "additionalProperties":false
        });
        ToolDefinition::function(
            ToolName::new(self.name).unwrap(),
            description,
            ToolInputSchema::parse(schema).unwrap(),
            ToolOutputSchema::Unspecified,
            ToolSchemaMode::Strict,
            ToolLoading::Eager,
        )
        .expect("valid history tool definition")
    }
    fn execute(&self, invocation: ToolInvocation) -> ToolExecutionFuture<'_> {
        Box::pin(async move {
            if invocation.binding().exposed_name().as_str() != self.name {
                return ToolExecutionOutcome::NotStarted(ToolStartFailure::new(
                    "History tool binding mismatch",
                ));
            }
            match self.run(&invocation).await {
                Ok(value) => {
                    ToolExecutionOutcome::Returned(ToolOutput::success(vec![ToolContent::Text(
                        value.to_string(),
                    )]))
                }
                Err(error) => {
                    ToolExecutionOutcome::Returned(ToolOutput::error(vec![ToolContent::Text(
                        error,
                    )]))
                }
            }
        })
    }
}

fn page(text: &str, offset: usize) -> Result<Value, String> {
    let count = text.chars().count();
    if offset > count {
        return Err("read offset exceeds content length".into());
    }
    let content = text.chars().skip(offset).take(16_000).collect::<String>();
    let next = offset + content.chars().count();
    Ok(json!({"content":content,"next_offset":(next<count).then_some(next)}))
}

fn list_page<T>(
    entries: &[T],
    offset: usize,
    summary: impl Fn(&T) -> Value,
) -> (Vec<Value>, Option<usize>) {
    let items = entries
        .iter()
        .skip(offset)
        .take(LIST_LIMIT)
        .map(summary)
        .collect();
    let next = offset.saturating_add(LIST_LIMIT);
    (items, (next < entries.len()).then_some(next))
}

// Resume at the first unreturned matching source entry. A sparse search can skip
// earlier items without serializing them again, and a full final page has no cursor.
fn search_page<T>(
    entries: &[T],
    offset: usize,
    cancellation: &CancellationToken,
    hit: impl Fn(&T) -> Result<Option<Value>, String>,
) -> Result<(Vec<Value>, Option<usize>), String> {
    let mut results = Vec::new();
    for (index, entry) in entries.iter().enumerate().skip(offset) {
        cancellation.check().map_err(|e| e.reason().to_string())?;
        if let Some(value) = hit(entry)? {
            if results.len() == SEARCH_LIMIT {
                return Ok((results, Some(index)));
            }
            results.push(value);
        }
    }
    Ok((results, None))
}

// The search and read tools share Unicode scalar offsets. Keep the complete
// match even when a long query leaves no space for surrounding text.
fn match_excerpt(text: &str, query: &str) -> Option<(usize, String)> {
    let hit = text.find(query)?;
    let length = query.chars().count();
    let before = EXCERPT_CHARS.saturating_sub(length) / 2;
    let start = text[..hit].chars().count().saturating_sub(before);
    let excerpt = text
        .chars()
        .skip(start)
        .take(EXCERPT_CHARS.max(length))
        .collect();
    Some((start, excerpt))
}

fn note_hit(note: &crate::Note, query: &str) -> Option<Value> {
    if let Some((start, excerpt)) = match_excerpt(&note.body, query) {
        Some(
            json!({"path":note.path,"revision":note.revision,"matched_in":"body",
            "excerpt":excerpt,"excerpt_offset":start}),
        )
    } else {
        note.path.contains(query).then(|| {
            json!({"path":note.path,"revision":note.revision,
            "matched_in":"path","excerpt":note.path})
        })
    }
}

#[cfg(test)]
#[path = "tool_tests.rs"]
mod tests;
