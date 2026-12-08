use super::RpcError;
use ash_app_server_protocol::protocol::environment::PermissionDto;
use ash_app_server_protocol::protocol::error::AppServerErrorName;
use ash_file_access::Permissions;

pub(super) fn decode_permissions(values: Vec<PermissionDto>) -> Result<Permissions, RpcError> {
    let count = values.len();
    let permissions = Permissions::new(values.into_iter().map(Into::into));
    // The RPC rejects duplicates even though the domain represents permissions as a set.
    if permissions.entries().len() != count {
        return Err(RpcError::new(-32602, AppServerErrorName::InvalidParams));
    }
    Ok(permissions)
}

pub(super) fn encode_permissions(permissions: &Permissions) -> Vec<PermissionDto> {
    permissions.entries().map(Into::into).collect()
}
