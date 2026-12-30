//! Product-owned public page reader. No model connection or interactive browser is required.

mod dns;
mod pdf;
mod policy;
mod research;
mod transport;
mod verification;

use std::collections::BTreeMap;
use std::sync::Arc;
use std::sync::Mutex;

use ash_action_policy::ActionReviewRequest;
use ash_async_utils::CancellationToken;
use ash_core::ToolAuthorization;
use ash_core::ToolExecutionFacts;
use ash_core::ToolInteractionService;
use ash_core::ToolService;
use ash_core::ToolServiceFuture;
use ash_http_client::OutboundNetworkPolicy;
use ash_protocol::CapabilitySupport;
use ash_protocol::ThreadId;
use ash_protocol::ToolActivity;
use ash_protocol::ToolCall;
use ash_protocol::ToolCategory;
use ash_protocol::ToolDefinition;
use ash_protocol::ToolExecutionOutput;
use ash_protocol::ToolName;
use ash_protocol::ToolSourceProvenance;
use ash_protocol::TurnId;
use ash_web_search_extension::read;
use ash_web_search_extension::read::Read;
use ash_web_search_extension::read::Snapshot;
use ash_web_search_extension::read::Target;
use ash_web_search_extension::search;
use ash_web_search_extension::search::Search;
use core_api::CoreError;
use url::Url;

use crate::tool_composition::ToolSource;
use dns::PageClient;
use transport::public_client;

const MAX_PAGES: usize = 16;
const IMAGE_OMISSION: &str = "The current model connection cannot inspect tool images. If asked to inspect an image, explicitly state that you cannot see it. Use only text and source links. Do not infer visual details.";
type Turn = (ThreadId, TurnId);

pub(crate) fn source(policy: OutboundNetworkPolicy) -> ToolSource {
    Reader::new(Arc::new(public_client(policy))).source()
}

struct Reader {
    client: Arc<dyn PageClient>,
    pdf: Arc<ash_pdf::PdfService>,
    turns: Mutex<BTreeMap<Turn, Snapshots>>,
}

#[derive(Default)]
struct Snapshots {
    pages: Vec<Arc<Page>>,
    paper_titles: BTreeMap<Url, String>,
}

struct Page {
    id: String,
    requested: Url,
    snapshot: Document,
}

enum Document {
    Web(Snapshot),
    Pdf(Box<pdf::Pdf>),
}

impl Document {
    fn url(&self) -> &Url {
        match self {
            Self::Web(page) => page.url(),
            Self::Pdf(pdf) => &pdf.url,
        }
    }

    fn link(&self, id: usize) -> Option<&Url> {
        match self {
            Self::Web(page) => page.link(id),
            Self::Pdf(_) => None,
        }
    }
}

fn new_id() -> Result<String, CoreError> {
    let mut random = [0_u8; 8];
    getrandom::getrandom(&mut random).map_err(|e| CoreError::Execution(e.to_string()))?;
    Ok(format!("page_{:016x}", u64::from_be_bytes(random)))
}

enum Action {
    Fetch(Url),
    Cached(Arc<Page>),
}

impl Action {
    fn review(&self, call: &ToolCall) -> ActionReviewRequest {
        policy::review(
            call,
            match self {
                Self::Fetch(url) => Some(url),
                Self::Cached(_) => None,
            },
        )
    }
}

fn resolve(pages: &[Arc<Page>], target: &Target) -> Result<(Action, Option<String>), CoreError> {
    let url = match target {
        Target::Url(url) => url,
        Target::Reference { id, link } => {
            let page = pages.iter().find(|p| p.id == *id).ok_or_else(|| {
                CoreError::Policy("Unknown or expired web_read ref_id. Open the URL again.".into())
            })?;
            let Some(link) = link else {
                return Ok((Action::Cached(page.clone()), None));
            };
            page.snapshot
                .link(*link)
                .ok_or_else(|| CoreError::Policy("Unknown web_read link_id".into()))?
        }
    };
    // A fragment selects a location within a snapshot, never a new network destination.
    let fragment = url.fragment().map(str::to_owned);
    let mut url = url.clone();
    url.set_fragment(None);
    if let Some(page) = pages
        .iter()
        .find(|p| p.requested == url || p.snapshot.url() == &url)
    {
        return Ok((Action::Cached(page.clone()), fragment));
    }
    if pages.len() >= MAX_PAGES {
        return Err(CoreError::Policy(
            "Page snapshot limit reached for this turn".into(),
        ));
    }
    Ok((Action::Fetch(url), fragment))
}

fn turn(facts: &ToolExecutionFacts) -> Result<Turn, CoreError> {
    let identity = facts
        .execution_identity()
        .ok_or_else(|| CoreError::Policy("web_read requires a turn identity".into()))?;
    Ok((identity.thread_id().clone(), identity.turn_id().clone()))
}

impl Reader {
    fn new(client: Arc<dyn PageClient>) -> Self {
        Self {
            client,
            pdf: Arc::new(ash_pdf::PdfService::installed()),
            turns: Mutex::default(),
        }
    }

    fn source(self) -> ToolSource {
        ToolSource::host(Arc::new(self), Arc::new(policy::Policy))
            .expect("valid web_read tool definition")
    }

    fn remember(
        &self,
        key: &Turn,
        requested: Url,
        mut snapshot: Document,
    ) -> Result<Arc<Page>, CoreError> {
        let id = new_id()?;
        let mut turns = self
            .turns
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        // A late response must not recreate a completed or interrupted turn.
        let snapshots = turns
            .get_mut(key)
            .ok_or_else(|| CoreError::Cancelled("Page turn expired".into()))?;
        if let (Action::Cached(page), _) =
            resolve(&snapshots.pages, &Target::Url(requested.clone()))?
        {
            return Ok(page);
        }
        if let Document::Pdf(pdf) = &mut snapshot
            && let Some(title) = snapshots.paper_titles.get(&pdf.url)
        {
            pdf.title.clone_from(title);
        }
        let page = Arc::new(Page {
            id,
            requested,
            snapshot,
        });
        snapshots.pages.push(page.clone());
        Ok(page)
    }
}

impl ToolService for Reader {
    fn answer_review(
        &self,
        results: &[ash_core::ToolActivationResult<'_>],
        query: &str,
    ) -> Option<Box<dyn ash_core::AnswerReview>> {
        verification::review(results, query)
    }

    fn definitions(&self) -> Vec<ToolDefinition> {
        let mut tools = vec![read::definition()];
        tools.extend(search::definitions());
        tools
    }

    fn tool_set(&self, _: &ToolName) -> Option<&'static str> {
        Some("core.web")
    }

    fn tool_category(&self, _: &ToolName) -> Option<ToolCategory> {
        Some(ToolCategory::Web)
    }

    fn source_provenance(&self, _: &ToolName) -> Vec<ToolSourceProvenance> {
        vec![ToolSourceProvenance::Product {
            component: verification::COMPONENT.into(),
        }]
    }

    fn activity(&self, call: &ToolCall) -> Option<ToolActivity> {
        if matches!(call.name.as_str(), search::IMAGES | search::LITERATURE) {
            return Some(ToolActivity::Search {
                target: if call.name.as_str() == search::IMAGES {
                    "images"
                } else {
                    "literature"
                }
                .into(),
            });
        }
        Some(ToolActivity::Read {
            target: call.arguments["url"]
                .as_str()
                .and_then(|url| Url::parse(url).ok())
                .and_then(|url| url.host_str().map(str::to_owned))
                .unwrap_or_else(|| "web page".into()),
        })
    }

    fn finish_turn(&self, thread: &ThreadId, turn: &TurnId) {
        let removed = self
            .turns
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .remove(&(thread.clone(), turn.clone()));
        crate::host_runtime::blocking(|| drop(removed));
    }

    fn prepare_with_facts<'a>(
        &'a self,
        call: &'a ToolCall,
        facts: &'a ToolExecutionFacts,
    ) -> ToolServiceFuture<'a, ActionReviewRequest> {
        Box::pin(async move {
            if call.name.as_str() != read::NAME {
                let search = Search::parse(call.name.as_str(), &call.arguments)
                    .map_err(CoreError::Policy)?;
                self.turns
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner)
                    .entry(turn(facts)?)
                    .or_default();
                return Ok(policy::review(call, Some(&search.url)));
            }
            let read = Read::parse(&call.arguments).map_err(CoreError::Policy)?;
            let mut turns = self
                .turns
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let (action, _) = resolve(&turns.entry(turn(facts)?).or_default().pages, &read.target)?;
            Ok(action.review(call))
        })
    }

    fn execute_async<'a>(
        &'a self,
        call: &'a ToolCall,
        _: &'a ToolAuthorization,
        cancel: &'a CancellationToken,
        facts: &'a ToolExecutionFacts,
        interactions: Arc<dyn ToolInteractionService>,
        _: &'a mut dyn ash_core::ToolOutputSink,
    ) -> ToolServiceFuture<'a> {
        Box::pin(async move {
            cancel
                .check()
                .map_err(|s| CoreError::Cancelled(s.to_string()))?;
            let key = turn(facts)?;
            let image_input = facts
                .execution_identity()
                .map_or(CapabilitySupport::Unknown, |identity| {
                    identity.image_input()
                });
            if call.name.as_str() != read::NAME {
                let search = Search::parse(call.name.as_str(), &call.arguments)
                    .map_err(CoreError::Policy)?;
                let review = policy::review(call, Some(&search.url));
                if facts.reviewed_action() != Some((review.action().digest(), None)) {
                    return Err(CoreError::Policy(
                        "Search target changed after review".into(),
                    ));
                }
                return match self
                    .search(
                        call,
                        &key,
                        &search,
                        image_input,
                        interactions.as_ref(),
                        cancel,
                    )
                    .await
                {
                    Err(CoreError::Execution(message) | CoreError::Policy(message)) => {
                        Ok(ToolExecutionOutput::Failure(message))
                    }
                    result => result,
                };
            }
            let read = Read::parse(&call.arguments).map_err(CoreError::Policy)?;
            let (action, fragment) = {
                let turns = self
                    .turns
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
                let snapshots = turns
                    .get(&key)
                    .ok_or_else(|| CoreError::Policy("Page turn expired".into()))?;
                resolve(&snapshots.pages, &read.target)?
            };
            if facts.reviewed_action() != Some((action.review(call).action().digest(), None)) {
                return Err(CoreError::Policy("Page target changed after review".into()));
            }
            let page = match action {
                Action::Cached(page) => page,
                Action::Fetch(requested) => {
                    let result = self
                        .fetch(call, requested.clone(), interactions.as_ref(), cancel)
                        .await;
                    cancel
                        .check()
                        .map_err(|s| CoreError::Cancelled(s.to_string()))?;
                    let snapshot = match result {
                        Ok(page) => page,
                        Err(CoreError::Execution(message) | CoreError::Policy(message)) => {
                            return Ok(ToolExecutionOutput::Failure(message));
                        }
                        Err(error) => return Err(error),
                    };
                    self.remember(&key, requested, snapshot)?
                }
            };
            let output = match &page.snapshot {
                Document::Web(snapshot) => snapshot
                    .excerpt(&page.id, &read, fragment.as_deref())
                    .map(ToolExecutionOutput::Success)
                    .map_err(CoreError::Execution),
                Document::Pdf(pdf) => crate::host_runtime::blocking(|| {
                    pdf.excerpt(&page.id, &read, fragment.as_deref(), image_input, cancel)
                }),
            };
            cancel
                .check()
                .map_err(|s| CoreError::Cancelled(s.to_string()))?;
            match output {
                Err(CoreError::Execution(message)) => Ok(ToolExecutionOutput::Failure(message)),
                result => result,
            }
        })
    }
}

#[cfg(test)]
#[path = "web_read_tests.rs"]
mod tests;
