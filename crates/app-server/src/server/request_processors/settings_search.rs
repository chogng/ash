use std::collections::HashMap;
use std::collections::HashSet;
use std::sync::Arc;
use std::time::Duration;

use ash_app_server_protocol::protocol::config::SettingsSearchParams;
use ash_app_server_protocol::protocol::config::SettingsSearchResult;
use ash_app_server_protocol::protocol::error::AppServerErrorName;
use ash_async_utils::CancellationToken;
use ash_config::ConfigStore;
use ash_model_provider::SemanticModelProvider;
use ash_semantic_model::EmbeddingRequest;
use ash_semantic_model::EmbeddingVector;
use ash_semantic_model::RerankRequest;
use ash_semantic_model::cosine_similarity;
use serde_json::Value;

use super::RpcError;
use super::decode;
use super::result;
use super::semantic_models::ResolvedSemanticModelInvokers;
use super::semantic_models::resolve_semantic_model_invokers;

const MAX_DOCUMENTS: usize = 4096;
const MAX_DOCUMENT_BYTES: usize = 4096;
const MAX_CATALOG_BYTES: usize = 2 * 1024 * 1024;
const BATCH_SIZE: usize = 64;
const CANDIDATES: usize = 25;
const PICKS: usize = 5;

#[derive(Default)]
struct SettingsIndex {
    identity: String,
    // The text includes the setting ID and localized metadata. Queries are never cached.
    vectors: HashMap<String, EmbeddingVector>,
}

/// One bounded, in-memory catalog per server, independent of the active directory.
#[derive(Default)]
pub(super) struct SettingsSearch {
    index: async_lock::Mutex<SettingsIndex>,
}

impl SettingsSearch {
    pub(super) async fn search(
        &self,
        params: &Value,
        config: Option<&ConfigStore>,
        provider: Option<&Arc<dyn SemanticModelProvider>>,
        cancellation: &CancellationToken,
    ) -> Result<Value, RpcError> {
        let params: SettingsSearchParams = decode(params)?;
        let mut ids = HashSet::new();
        if params.query.trim().is_empty()
            || params.query.len() > 2048
            || params.documents.len() > MAX_DOCUMENTS
            || params.documents.iter().any(|doc| {
                doc.id.trim().is_empty()
                    || doc.id.len() > 512
                    || !ids.insert(&doc.id)
                    || doc.text.trim().is_empty()
                    || doc.text.len() > MAX_DOCUMENT_BYTES
            })
            || params
                .documents
                .iter()
                .map(|doc| doc.text.len())
                .sum::<usize>()
                > MAX_CATALOG_BYTES
        {
            return Err(RpcError::new(-32602, AppServerErrorName::InvalidParams));
        }

        let models = config.zip(provider).and_then(|(config, provider)| {
            let snapshot = config.committed_snapshot();
            resolve_semantic_model_invokers(
                provider,
                snapshot.values.semantic.as_ref()?,
                &snapshot.values.providers,
            )
            .ok()
        });
        let ids = match models {
            Some(models) if !params.documents.is_empty() => tokio::time::timeout(
                Duration::from_secs(15),
                self.rank(&params, &models, cancellation),
            )
            .await
            .ok()
            .flatten()
            .unwrap_or_default(),
            _ => Vec::new(),
        };
        result(&SettingsSearchResult { ids })
    }

    async fn rank(
        &self,
        params: &SettingsSearchParams,
        models: &ResolvedSemanticModelInvokers,
        cancellation: &CancellationToken,
    ) -> Option<Vec<String>> {
        cancellation.check().ok()?;
        let query = EmbeddingRequest::new(vec![params.query.clone()]).ok()?;
        let response = models.embedding.embed(&query, cancellation).await.ok()?;
        let [query] = response.vectors() else {
            return None;
        };
        // Serialize cold builds so concurrent panes can reuse each completed batch.
        let mut index = self.index.lock().await;
        cancellation.check().ok()?;
        if index.identity != models.embedding_identity.as_str() {
            index.identity = models.embedding_identity.as_str().to_owned();
            index.vectors.clear();
        }
        let missing = params
            .documents
            .iter()
            .filter(|doc| !index.vectors.contains_key(&doc.text))
            .collect::<Vec<_>>();
        if index.vectors.len() + missing.len() > MAX_DOCUMENTS {
            let current = params
                .documents
                .iter()
                .map(|doc| &doc.text)
                .collect::<HashSet<_>>();
            index.vectors.retain(|text, _| current.contains(text));
        }
        for batch in missing.chunks(BATCH_SIZE) {
            cancellation.check().ok()?;
            let inputs = batch.iter().map(|doc| doc.text.clone()).collect();
            let request = EmbeddingRequest::new(inputs).ok()?;
            let vectors = models
                .embedding
                .embed(&request, cancellation)
                .await
                .ok()?
                .into_vectors();
            if vectors.len() != batch.len() {
                return None;
            }
            for (doc, vector) in batch.iter().zip(vectors) {
                if vector.values().len() > 8192 {
                    return None;
                }
                cosine_similarity(query.values(), vector.values()).ok()?;
                index.vectors.insert(doc.text.clone(), vector);
            }
        }
        let mut ranked = Vec::with_capacity(params.documents.len());
        for doc in &params.documents {
            let vector = index.vectors.get(&doc.text)?;
            let score = cosine_similarity(query.values(), vector.values()).ok()?;
            ranked.push((doc, score));
        }
        drop(index);
        ranked.sort_by(|a, b| b.1.total_cmp(&a.1));
        ranked.truncate(CANDIDATES);
        cancellation.check().ok()?;
        if let Ok(Some(rerank)) = &models.rerank {
            let texts = ranked.iter().map(|(doc, _)| doc.text.clone()).collect();
            let request = RerankRequest::new(&params.query, texts).ok()?;
            if let Ok(Ok(response)) = tokio::time::timeout(
                Duration::from_secs(3),
                rerank.rerank(&request, cancellation),
            )
            .await
                && response.scores().len() == ranked.len()
            {
                for ((_, score), reranked) in ranked.iter_mut().zip(response.scores()) {
                    *score = *reranked;
                }
                ranked.sort_by(|a, b| b.1.total_cmp(&a.1));
            }
        }
        cancellation.check().ok()?;
        Some(
            ranked
                .into_iter()
                .take(PICKS)
                .map(|(doc, _)| doc.id.clone())
                .collect(),
        )
    }
}

#[cfg(test)]
#[path = "settings_search_tests.rs"]
mod tests;
