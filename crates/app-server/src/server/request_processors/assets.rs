use super::ConnectionState;
use super::RpcError;
use super::decode;
use super::result;
use ash_app_server_protocol::protocol::assets::AssetCatalogEntry;
use ash_app_server_protocol::protocol::assets::AssetCatalogParams;
use ash_app_server_protocol::protocol::assets::AssetCatalogResult;
use ash_app_server_protocol::protocol::assets::AssetCatalogUpdateParams;
use ash_app_server_protocol::protocol::assets::AssetCollection;
use ash_app_server_protocol::protocol::assets::AssetCollectionDeleteParams;
use ash_app_server_protocol::protocol::assets::AssetImageType;
use ash_app_server_protocol::protocol::assets::AssetImportParams;
use ash_app_server_protocol::protocol::assets::AssetImportStartParams;
use ash_app_server_protocol::protocol::assets::AssetImportStartResult;
use ash_app_server_protocol::protocol::assets::AssetImportWriteParams;
use ash_app_server_protocol::protocol::assets::AssetImportWriteResult;
use ash_app_server_protocol::protocol::assets::AssetReadParams;
use ash_app_server_protocol::protocol::assets::AssetReadResult;
use ash_app_server_protocol::protocol::assets::AssetVersionParams;
use ash_app_server_protocol::protocol::assets::AssetVersionResult;
use ash_app_server_protocol::protocol::error::AppServerErrorName;
use assets::AssetError;
use assets::AssetVersion;
use assets::ImageType;
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde_json::Value;

/// Owns asset RPCs and connection-scoped imports over the persistent asset service.
#[derive(Default)]
pub(super) struct AssetsRequestProcessor {
    assets: Option<std::sync::Arc<assets::Assets>>,
}

impl AssetsRequestProcessor {
    pub(super) fn new(assets: std::sync::Arc<assets::Assets>) -> Self {
        Self {
            assets: Some(assets),
        }
    }
    pub(super) fn is_available(&self) -> bool {
        self.assets.is_some()
    }
    pub(super) fn connection_closed(&self, owner: u64) {
        if let Some(assets) = &self.assets {
            assets.close_owner(owner);
        }
    }

    fn asset_service(&self) -> Result<&assets::Assets, RpcError> {
        self.assets
            .as_deref()
            .ok_or_else(|| RpcError::new(-32130, AppServerErrorName::AssetsUnavailable))
    }

    pub(super) async fn asset_catalog(&self, params: &Value) -> Result<Value, RpcError> {
        let _: AssetCatalogParams = decode(params)?;
        let catalog = self.asset_service()?.catalog().await.map_err(error)?;
        result(&AssetCatalogResult {
            entries: catalog
                .entries
                .into_iter()
                .map(|entry| AssetCatalogEntry {
                    version: version_result(entry.version),
                    added_at: entry.added_at,
                    favorite: entry.favorite,
                    collection_ids: entry.collection_ids,
                })
                .collect(),
            collections: catalog
                .collections
                .into_iter()
                .map(|collection| AssetCollection {
                    id: collection.id,
                    name: collection.name,
                })
                .collect(),
        })
    }

    pub(super) async fn asset_catalog_update(&self, params: &Value) -> Result<Value, RpcError> {
        let params: AssetCatalogUpdateParams = decode(params)?;
        self.asset_service()?
            .update_entry(&params.asset_id, params.favorite, &params.collection_ids)
            .await
            .map_err(error)?;
        result(&())
    }

    pub(super) async fn asset_collection_create(&self, params: &Value) -> Result<Value, RpcError> {
        let params: AssetCollection = decode(params)?;
        self.asset_service()?
            .create_collection(&assets::Collection {
                id: params.id,
                name: params.name,
            })
            .await
            .map_err(error)?;
        result(&())
    }

    pub(super) async fn asset_collection_delete(&self, params: &Value) -> Result<Value, RpcError> {
        let params: AssetCollectionDeleteParams = decode(params)?;
        self.asset_service()?
            .delete_collection(&params.id)
            .await
            .map_err(error)?;
        result(&())
    }

    pub(super) fn asset_import_start(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: AssetImportStartParams = decode(params)?;
        self.asset_service()?
            .start(
                connection.connection_id,
                assets::ImportRequest {
                    asset_id: params.asset_id,
                    version_id: params.version_id,
                    name: params.name,
                    source: params.source,
                    size: params.size,
                },
            )
            .map_err(error)?;
        result(&AssetImportStartResult {
            max_chunk_bytes: assets::MAX_CHUNK_BYTES,
        })
    }

    pub(super) fn asset_import_write(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: AssetImportWriteParams = decode(params)?;
        if params.data_base64.len() > assets::MAX_CHUNK_BYTES * 4 / 3 {
            return Err(error(AssetError::Invalid));
        }
        let bytes = STANDARD
            .decode(params.data_base64)
            .map_err(|_| error(AssetError::Invalid))?;
        let next_offset = self
            .asset_service()?
            .write(
                connection.connection_id,
                &params.version_id,
                params.offset,
                &bytes,
            )
            .map_err(error)?;
        result(&AssetImportWriteResult { next_offset })
    }

    pub(super) async fn asset_import_finish(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: AssetImportParams = decode(params)?;
        result(&version_result(
            self.asset_service()?
                .finish(connection.connection_id, &params.version_id)
                .await
                .map_err(error)?,
        ))
    }

    pub(super) fn asset_import_cancel(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: AssetImportParams = decode(params)?;
        self.asset_service()?
            .cancel(connection.connection_id, &params.version_id)
            .map_err(error)?;
        result(&())
    }

    pub(super) async fn asset_version(&self, params: &Value) -> Result<Value, RpcError> {
        let params: AssetVersionParams = decode(params)?;
        result(&version_result(
            self.asset_service()?
                .get(&params.asset_id, &params.version_id)
                .await
                .map_err(error)?,
        ))
    }

    pub(super) async fn asset_read(&self, params: &Value) -> Result<Value, RpcError> {
        let params: AssetReadParams = decode(params)?;
        let service = self.asset_service()?;
        let version = service
            .get(&params.asset_id, &params.version_id)
            .await
            .map_err(error)?;
        let bytes = service
            .read(
                &params.asset_id,
                &params.version_id,
                params.offset,
                params.max_bytes,
            )
            .await
            .map_err(error)?;
        result(&AssetReadResult {
            offset: params.offset,
            decoded_length: bytes.len(),
            eof: params.offset + bytes.len() == version.size,
            data_base64: STANDARD.encode(bytes),
        })
    }
}

fn version_result(version: AssetVersion) -> AssetVersionResult {
    AssetVersionResult {
        asset_id: version.asset_id,
        version_id: version.version_id,
        name: version.name,
        source: version.source,
        sha256: version.sha256,
        media_type: match version.media_type {
            ImageType::Png => AssetImageType::Png,
            ImageType::Jpeg => AssetImageType::Jpeg,
            ImageType::Webp => AssetImageType::Webp,
        },
        size: version.size,
        width: version.width,
        height: version.height,
    }
}

fn error(error: AssetError) -> RpcError {
    let name = match error {
        AssetError::Invalid => AppServerErrorName::AssetInvalid,
        AssetError::InvalidImage => AppServerErrorName::AssetInvalidImage,
        AssetError::NotFound => AppServerErrorName::AssetNotFound,
        AssetError::Conflict => AppServerErrorName::AssetConflict,
        AssetError::Capacity => AppServerErrorName::AssetCapacity,
        AssetError::Storage(_) => AppServerErrorName::AssetOperationFailed,
    };
    RpcError::new(-32130, name)
}
