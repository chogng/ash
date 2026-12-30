//! Searches share the reader's public, unauthenticated transport and approval path.
use std::path::Path;
use std::time::Duration;

use ash_async_utils::CancellationToken;
use ash_core::ToolInteractionService;
use ash_protocol::CapabilitySupport;
use ash_protocol::ContentPart;
use ash_protocol::ImageDetail;
use ash_protocol::ToolCall;
use ash_protocol::ToolExecutionOutput;
use ash_utils_image::ImageMetadataPolicy;
use ash_utils_image::ImageSafetyLimits;
use ash_utils_image::PromptImageMode;
use ash_utils_image::PromptImagePolicy;
use ash_utils_image::PromptImageResizeLimits;
use ash_utils_image::load_for_prompt_bytes;
use ash_web_search_extension::read;
use ash_web_search_extension::search::Provider;
use ash_web_search_extension::search::Search;
use ash_web_search_extension::search::SearchError;
use core_api::CoreError;
use serde_json::json;
use tokio::sync::Mutex;
use tokio::time::Instant;
use url::Url;

use super::MAX_PAGES;
use super::Reader;
use super::Turn;
use super::policy;
use super::transport::Resource;

// arXiv's legacy API permits one connection and one request per three seconds.
// Share the queue across sessions and catalog reloads, without delaying other providers.
static ARXIV: Mutex<Option<Instant>> = Mutex::const_new(None);

impl Reader {
    pub(super) async fn search(
        &self,
        call: &ToolCall,
        key: &Turn,
        search: &Search,
        image_input: CapabilitySupport,
        interactions: &dyn ToolInteractionService,
        cancel: &CancellationToken,
    ) -> Result<ToolExecutionOutput, CoreError> {
        let mut data = self.lookup(call, search, interactions, cancel).await?;
        if let Some(keywords) = search.keyword_fallback(&data) {
            let review = policy::keyword_review(call, &keywords.url);
            if policy::approved(interactions.approve_network_async(&review, cancel).await?) {
                data = self.lookup(call, &keywords, interactions, cancel).await?;
            } else {
                data["note"] = json!("No title matches. Keyword search was declined.");
            }
        }
        if matches!(search.provider, Provider::Arxiv | Provider::Crossref) {
            if data["results"][0].is_object() {
                data["verification"] = json!(
                    "Index records only. For page or figure claims, call web_read on pdf_url (or url if absent). Cite only the returned citation.url, never a guessed page."
                );
            }
            let mut turns = self
                .turns
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let snapshots = turns
                .get_mut(key)
                .ok_or_else(|| CoreError::Cancelled("Search turn expired".into()))?;
            // Only exact, versioned destinations can supply a later PDF citation.
            for result in data["results"].as_array().into_iter().flatten() {
                if snapshots.paper_titles.len() >= MAX_PAGES * 10 {
                    break;
                }
                if let Some(url) = result["pdf_url"].as_str().and_then(|s| Url::parse(s).ok())
                    && let Some(title) = result["title"].as_str().filter(|s| !s.is_empty())
                {
                    snapshots
                        .paper_titles
                        .entry(url)
                        .or_insert_with(|| title.into());
                }
            }
        } else if data["results"][0].is_object() {
            data["verification"] = json!(
                "For attribution or license claims, call web_read on the file page in results[].url and cite its citation.url. The article and thumbnail are not file pages."
            );
        }
        let mut previews = Vec::new();
        if search.previews > 0 && image_input == CapabilitySupport::Unsupported {
            data["previews_omitted"] = json!(super::IMAGE_OMISSION);
        } else if search.previews > 0
            && let Some(rows) = data["results"].as_array_mut()
        {
            for row in rows.iter_mut().take(search.previews) {
                let Some(url) = row["thumbnail_url"]
                    .as_str()
                    .and_then(|s| Url::parse(s).ok())
                else {
                    continue;
                };
                match self.thumbnail(call, &url, interactions, cancel).await {
                    Ok(image) => {
                        previews.push(image);
                        row["preview_index"] = json!(previews.len());
                    }
                    Err(CoreError::Policy(_)) => {
                        row["preview_error"] = json!("Preview access was denied.");
                        break;
                    }
                    Err(CoreError::Execution(message)) => row["preview_error"] = json!(message),
                    Err(error) => return Err(error),
                }
            }
        }
        cancel
            .check()
            .map_err(|s| CoreError::Cancelled(s.to_string()))?;
        if previews.is_empty() {
            return Ok(ToolExecutionOutput::Success(data.to_string()));
        }
        previews.insert(0, ContentPart::Text(data.to_string()));
        Ok(ToolExecutionOutput::SuccessContent(previews))
    }

    async fn lookup(
        &self,
        call: &ToolCall,
        search: &Search,
        interactions: &dyn ToolInteractionService,
        cancel: &CancellationToken,
    ) -> Result<serde_json::Value, CoreError> {
        let request = || {
            self.request(
                call,
                &search.url,
                Resource::Data(search.provider.accept()),
                interactions,
                cancel,
            )
        };
        let response = if search.provider == Provider::Arxiv {
            let mut next = tokio::select! {
                _ = cancel.cancelled() => return Err(CoreError::Cancelled("Search cancelled".into())),
                guard = ARXIV.lock() => guard,
            };
            if let Some(when) = *next {
                tokio::select! {
                    _ = cancel.cancelled() => return Err(CoreError::Cancelled("Search cancelled".into())),
                    _ = tokio::time::sleep_until(when) => {}
                }
            }
            let response = request().await;
            *next = Some(Instant::now() + Duration::from_secs(3));
            response?
        } else {
            request().await?
        };
        let decoded = crate::host_runtime::blocking(|| search.decode(response.body()));
        // Commons may return a transient search-capacity error in a successful HTTP response.
        // Retry the identical GET once. Throttles and explicit retry deadlines are final.
        match decoded {
            Err(SearchError::Busy) if response.retry_after().is_none() => {
                tokio::select! {
                    _ = cancel.cancelled() => return Err(CoreError::Cancelled("Search cancelled".into())),
                    _ = tokio::time::sleep(Duration::from_secs(2)) => {}
                }
                let response = request().await?;
                crate::host_runtime::blocking(|| search.decode(response.body()))
            }
            result => result,
        }.map_err(|error| CoreError::Execution(error.to_string()))
    }

    async fn thumbnail(
        &self,
        call: &ToolCall,
        url: &Url,
        interactions: &dyn ToolInteractionService,
        cancel: &CancellationToken,
    ) -> Result<ContentPart, CoreError> {
        let review = policy::review(call, Some(url));
        if !policy::approved(interactions.approve_network_async(&review, cancel).await?) {
            return Err(CoreError::Policy("Preview access was denied".into()));
        }
        let response = self
            .request(
                call,
                url,
                Resource::Data("image/png,image/jpeg,image/webp,image/gif"),
                interactions,
                cancel,
            )
            .await?;
        crate::host_runtime::blocking(|| thumbnail(response.body()))
    }
}

fn thumbnail(bytes: &[u8]) -> Result<ContentPart, CoreError> {
    let policy = PromptImagePolicy {
        metadata_policy: ImageMetadataPolicy::Strip,
        safety_limits: ImageSafetyLimits {
            max_input_bytes: read::MAX_PAGE_BYTES,
            max_output_bytes: 1024 * 1024,
            max_dimension: 4096,
            max_pixels: 4_000_000,
            max_decoded_bytes: 32 * 1024 * 1024,
            max_frames: 1,
        },
        ..PromptImagePolicy::for_mode(PromptImageMode::ResizeWithLimits(
            PromptImageResizeLimits::new(640, 400),
        ))
    };
    let image =
        load_for_prompt_bytes(Path::new("thumbnail"), bytes.to_vec(), policy).map_err(|_| {
            CoreError::Execution("Invalid, unsupported or oversized image preview.".into())
        })?;
    Ok(ContentPart::ImageUrl {
        url: image.into_data_url(),
        detail: ImageDetail::Auto,
    })
}
