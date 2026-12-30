//! Local reader operations run against private copies of already-open snapshots.
//! No file grant, path from the client or agent authorization enters this route.

use super::file_tools::staged_output;
use super::file_tools::staging_directory;
use crate::host_runtime::blocking;
use ash_app_server_protocol::protocol::pdf::*;
use ash_async_utils::CancellationToken;
use ash_mcp_extension::PluginTool;
use ash_pdf::PdfError;
use ash_pdf::PdfRevision;
use ash_pdf::PdfService;
use serde_json::Value;
use serde_json::json;
use sha2::Digest;
use std::collections::BTreeMap;
use std::collections::BTreeSet;
use std::sync::Arc;

type Catalog = Arc<BTreeMap<String, PluginTool>>;
const MAX_PAGES: u32 = 2000;

fn valid_pages(pages: &[u32], limit: usize) -> bool {
    pages.len() <= limit
        && pages.iter().all(|p| (1..=MAX_PAGES).contains(p))
        && pages.iter().collect::<BTreeSet<_>>().len() == pages.len()
}

fn valid_bounds(area: &ash_pdf::PdfRect) -> bool {
    let ash_pdf::PdfRect {
        x,
        y,
        width,
        height,
    } = *area;
    x >= 0.0
        && y >= 0.0
        && width > 0.0
        && height > 0.0
        && x < 1.0
        && y < 1.0
        && x + width <= 1.0
        && y + height <= 1.0
}

fn valid_plan(pages: &[PdfPlanPage], sources: usize) -> bool {
    if !(1..=32).contains(&sources) || !(1..=MAX_PAGES as usize).contains(&pages.len()) {
        return false;
    }
    let mut used = BTreeSet::new();
    pages.iter().all(|p| match p {
        PdfPlanPage::Page {
            source,
            page,
            rotation,
        } => {
            used.insert(source);
            (1..=sources as u32).contains(source)
                && (1..=MAX_PAGES).contains(page)
                && matches!(rotation, 0 | 90 | 180 | 270)
        }
        PdfPlanPage::Blank { width, height } => {
            (1..=14400).contains(width) && (1..=14400).contains(height)
        }
    }) && used.len() == sources
}

struct Task {
    name: &'static str,
    arguments: Value,
    write: bool,
}

impl Task {
    fn new(operation: PdfProcessOperation, sources: usize) -> Result<Self, PdfError> {
        use PdfProcessOperation::*;
        let (name, write, arguments) = match operation {
            Compare { offset } if sources == 2 && offset <= 10_000 => {
                ("compare", false, json!({ "offset": offset }))
            }
            FormFields { offset } if sources == 1 && offset <= 10_000 => {
                ("form_fields", false, json!({ "offset": offset }))
            }
            FillForm { fields }
                if sources == 1
                    && (1..=500).contains(&fields.len())
                    && fields
                        .iter()
                        .map(|f| &f.name)
                        .collect::<BTreeSet<_>>()
                        .len()
                        == fields.len()
                    && fields.iter().all(|f| {
                        !f.name.is_empty()
                            && f.name.chars().count() <= 512
                            && f.value.chars().count() <= 4096
                    }) =>
            {
                ("fill_form", true, json!({ "fields": fields }))
            }
            MakeSearchable {
                pages,
                language,
                include_mixed,
            } if sources == 1 && valid_pages(&pages, 100) => (
                "make_searchable",
                true,
                json!({ "pages": pages, "language": language, "include_mixed": include_mixed }),
            ),
            Organize { pages, attachments } if valid_plan(&pages, sources) => (
                "organize",
                true,
                json!({ "pages": pages, "attachments": attachments }),
            ),
            InspectPrivacy if sources == 1 => ("inspect", false, json!({})),
            Compress {
                target_bytes,
                allow_lossy,
            } if sources == 1 && target_bytes as usize <= ash_pdf::MAX_FILE_BYTES => (
                "compress",
                true,
                json!({ "target_bytes":target_bytes, "allow_lossy":allow_lossy }),
            ),
            Crop {
                pages,
                bounds,
                padding,
            } if sources == 1
                && valid_pages(&pages, MAX_PAGES as usize)
                && padding <= 144
                && bounds
                    .as_ref()
                    .is_none_or(|area| padding == 0 && valid_bounds(area)) =>
            {
                (
                    "crop",
                    true,
                    json!({ "pages":pages, "bounds":bounds, "padding":padding }),
                )
            }
            Redact { regions }
                if sources == 1
                    && (1..=1000).contains(&regions.len())
                    && regions
                        .iter()
                        .all(|r| (1..=MAX_PAGES).contains(&r.page) && valid_bounds(&r.bounds)) =>
            {
                ("redact", true, json!({ "regions":regions }))
            }
            Sanitize { remove }
                if sources == 1
                    && (1..=5).contains(&remove.len())
                    && remove.iter().collect::<BTreeSet<_>>().len() == remove.len() =>
            {
                ("sanitize", true, json!({ "remove":remove }))
            }
            _ => return Err(PdfError::Invalid),
        };
        Ok(Self {
            name,
            arguments,
            write,
        })
    }

    // Bind the operation summary to the reviewed request before opening any
    // output. A digest alone does not say which pages or categories were used.
    fn verified(
        &self,
        proof: &PdfCopyVerification,
        input: usize,
        output: usize,
        pages: u32,
    ) -> bool {
        let args = &self.arguments;
        let reports = [
            proof.compression.is_some(),
            proof.crop.is_some(),
            proof.redaction.is_some(),
            proof.cleanup.is_some(),
        ];
        if !(1..=MAX_PAGES).contains(&pages)
            || reports.into_iter().filter(|present| *present).count()
                != usize::from(self.preserves_all_pages())
        {
            return false;
        }
        match self.name {
            "compress" => proof.compression.as_ref().is_some_and(|r| {
                r.input_bytes as usize == input
                    && r.output_bytes as usize == output
                    && output <= input
                    && (1..=5).contains(&r.attempts)
                    && (args["allow_lossy"] == true || r.attempts == 1)
                    && args["target_bytes"] == r.target_bytes
                    && (!r.lossy || (args["allow_lossy"] == true && r.images > 0 && output < input))
            }),
            "crop" => proof.crop.as_ref().is_some_and(|r| {
                let requested = args["pages"].as_array().expect("validated pages");
                r.selected
                    == if requested.is_empty() {
                        pages
                    } else {
                        requested.len() as u32
                    }
                    && r.changed <= r.selected
                    && r.selected <= pages
                    && requested
                        .iter()
                        .all(|n| n.as_u64().is_some_and(|n| n <= u64::from(pages)))
                    && (args["bounds"].is_null() || r.blank.is_empty())
                    && valid_pages(&r.blank, (r.selected - r.changed) as usize)
                    && r.blank.iter().all(|&page| {
                        page <= pages && (requested.is_empty() || requested.contains(&json!(page)))
                    })
            }),
            "redact" => proof.redaction.as_ref().is_some_and(|r| {
                let requested = args["regions"].as_array().expect("validated regions");
                let expected: BTreeSet<_> = requested
                    .iter()
                    .map(|region| region["page"].as_u64().expect("validated page") as u32)
                    .collect();
                r.regions as usize == requested.len()
                    && r.pages.iter().all(|&n| n <= pages)
                    && r.pages.iter().copied().eq(expected)
            }),
            "sanitize" => proof.cleanup.as_ref().is_some_and(|r| {
                let counts = json!(r.after);
                if r.after.metadata > r.before.metadata
                    || r.after.attachments > r.before.attachments
                    || r.after.actions > r.before.actions
                    || r.after.links > r.before.links
                    || r.after.annotations > r.before.annotations
                {
                    return false;
                }
                args["remove"]
                    .as_array()
                    .expect("validated cleanup options")
                    .iter()
                    .all(|item| counts[item.as_str().expect("validated cleanup item")] == 0)
            }),
            _ => true,
        }
    }

    fn preserves_all_pages(&self) -> bool {
        matches!(self.name, "compress" | "crop" | "redact" | "sanitize")
    }

    fn stage(
        &mut self,
        pdf: &PdfService,
        owner: u64,
        sources: Vec<PdfSource>,
        token: &CancellationToken,
    ) -> Result<Stage, PdfError> {
        let directory = staging_directory().map_err(failed)?;
        let mut remaining = ash_pdf::MAX_FILE_BYTES;
        let mut revisions = Vec::new();
        let mut hashes = Vec::new();
        let mut extra = Vec::new();
        let mut input_pages = None;
        for source in sources {
            check(token)?;
            let (guard, bytes) =
                pdf.snapshot(owner, &source.document_id, source.revision, remaining)?;
            if self.preserves_all_pages() {
                let info =
                    pdf.document_info(owner, &source.document_id, &|| token.is_cancelled())?;
                guard.check()?;
                input_pages = Some(info.page_count);
            }
            remaining -= bytes.len();
            let sha = format!("{:x}", sha2::Sha256::digest(&bytes));
            let slot = if self.write || !revisions.is_empty() {
                let slot = format!("input-{}", extra.len());
                extra.push(json!({"path":slot, "expected_sha256":sha}));
                slot
            } else {
                self.arguments["expected_sha256"] = json!(sha);
                "input".to_owned()
            };
            std::fs::write(directory.path().join(slot), bytes).map_err(failed)?;
            revisions.push(guard);
            hashes.push(sha);
        }
        // The file mediator replaces these slot names with its own private paths.
        self.arguments["path"] = json!(if self.write { "output" } else { "input" });
        if !extra.is_empty() {
            self.arguments["source_files"] = Value::Array(extra);
        }
        Ok(Stage {
            directory,
            revisions,
            hashes,
            input_bytes: ash_pdf::MAX_FILE_BYTES - remaining,
            input_pages,
        })
    }
}

struct Stage {
    directory: tempfile::TempDir,
    revisions: Vec<PdfRevision>,
    hashes: Vec<String>,
    input_bytes: usize,
    input_pages: Option<u32>,
}

impl Stage {
    fn check(&self, token: &CancellationToken) -> Result<(), PdfError> {
        check(token)?;
        self.revisions.iter().try_for_each(PdfRevision::check)
    }

    fn read_result(&self, name: &str, mut value: Value) -> Result<PdfProcessResult, PdfError> {
        if value.get("sha256").and_then(Value::as_str) != Some(&self.hashes[0])
            || value.get("revision_sha256").and_then(Value::as_str)
                != self.hashes.get(1).map(String::as_str)
        {
            return Err(PdfError::Conflict);
        }
        value["kind"] = json!(match name {
            "compare" => "comparison",
            "form_fields" => "fields",
            "inspect" if value.get("privacy").is_some() => "privacy",
            "inspect" => return Ok(PdfProcessResult::Unavailable),
            _ => return Err(PdfError::Invalid),
        });
        serde_json::from_value(value).map_err(failed)
    }

    fn open_copy(
        &self,
        pdf: &PdfService,
        owner: u64,
        task: &Task,
        value: Value,
    ) -> Result<PdfProcessResult, PdfError> {
        #[derive(serde::Deserialize)]
        struct Export {
            page_count: u32,
            bytes: usize,
            sha256: String,
            verification: PdfCopyVerification,
        }

        let export: Export = serde_json::from_value(value).map_err(failed)?;
        if self
            .input_pages
            .is_some_and(|count| count != export.page_count)
            || (task.name == "compress"
                && export.bytes == self.input_bytes
                && export.sha256 != self.hashes[0])
        {
            return Err(PdfError::Invalid);
        }
        if !task.verified(
            &export.verification,
            self.input_bytes,
            export.bytes,
            export.page_count,
        ) {
            return Err(PdfError::Invalid);
        }
        let output = staged_output(self.directory.path()).map_err(failed)?;
        let file = output.content();
        if export.bytes != file.bytes.len()
            || export.sha256 != file.revision
            || !file.bytes.starts_with(b"%PDF-")
            || export.page_count == 0
        {
            return Err(PdfError::Invalid);
        }
        let mut nonce = [0; 16];
        getrandom::getrandom(&mut nonce).map_err(failed)?;
        let document_id = format!("copy-{:032x}", u128::from_be_bytes(nonce));
        pdf.open_from_reader(owner, &document_id, export.bytes, &file.bytes[..])?;
        Ok(PdfProcessResult::Copy {
            document_id,
            bytes: export.bytes,
            sha256: export.sha256,
            page_count: export.page_count,
            verification: export.verification,
        })
    }
}

pub(crate) async fn process(
    pdf: &PdfService,
    owner: u64,
    params: PdfProcessParams,
    current: impl Fn() -> Catalog,
    cancellation: &CancellationToken,
) -> Result<PdfProcessResult, PdfError> {
    check(cancellation)?;
    if !(1..=128).contains(&params.operation_id.len()) {
        return Err(PdfError::Invalid);
    }
    let mut task = Task::new(params.operation, params.additional.len() + 1)?;
    let catalog = current();
    let name = format!("mcp_ash_pdf_{}", task.name);
    let Some(tool) = catalog.get(&name).filter(|tool| tool.is_enabled()) else {
        return Ok(PdfProcessResult::Unavailable);
    };
    let mut sources = params.additional;
    sources.insert(
        0,
        PdfSource {
            document_id: params.document_id,
            revision: params.revision,
        },
    );
    let stage = blocking(|| task.stage(pdf, owner, sources, cancellation))?;
    stage.check(cancellation)?;
    let root = stage.directory.path();
    let output = task.write.then(|| root.join("output"));
    let reply = tool
        .process_pdf_snapshots(
            task.arguments.clone(),
            &root.join("input"),
            output.as_deref(),
            cancellation,
        )
        .await;
    blocking(|| {
        stage.check(cancellation)?;
        let active = || {
            current()
                .get(&name)
                .is_some_and(|live| tool.same_enabled_file_tool(live))
        };
        if !active() {
            return Ok(PdfProcessResult::Unavailable);
        }
        let value = match reply {
            None => return Ok(PdfProcessResult::Unavailable),
            Some(Err(message)) => return Ok(PdfProcessResult::Rejected { message }),
            Some(Ok(value)) => value,
        };
        let result = if task.write {
            stage.open_copy(pdf, owner, &task, value)?
        } else {
            stage.read_result(task.name, value)?
        };
        let validity = stage.check(cancellation);
        if validity.is_err() || !active() {
            if let PdfProcessResult::Copy { document_id, .. } = &result {
                pdf.close(owner, document_id);
            }
            validity?;
            return Ok(PdfProcessResult::Unavailable);
        }
        Ok(result)
    })
}

fn check(token: &CancellationToken) -> Result<(), PdfError> {
    if token.is_cancelled() {
        Err(PdfError::Cancelled)
    } else {
        Ok(())
    }
}

fn failed(error: impl std::fmt::Display) -> PdfError {
    PdfError::Failed(error.to_string())
}

#[cfg(test)]
#[path = "pdf_editor_tests.rs"]
mod tests;
