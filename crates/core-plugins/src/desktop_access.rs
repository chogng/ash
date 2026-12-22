//! The product chooses an application and a native interface, independently of the
//! signed plugin release. Installation and live session checks still use the
//! exact package digest.
use crate::CapabilityKind;
use crate::PackageRef;
use ash_plugin::DesktopAccess;
use serde::Deserialize;
use serde::Serialize;
use std::sync::LazyLock;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DesktopGrant {
    package_id: String,
    server: String,
    application: String,
    target: WindowsTarget,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct WindowsTarget {
    publisher_name: String,
    product_name: String,
    binary_name: String,
    window_class: String,
    interface: String,
}

static POLICIES: LazyLock<Vec<DesktopGrant>> = LazyLock::new(|| {
    serde_json::from_str(include_str!("desktop-grants.json")).expect("invalid desktop policy")
});

impl DesktopGrant {
    pub fn find(package: &PackageRef, server: &str) -> Option<&'static Self> {
        POLICIES
            .iter()
            .find(|policy| policy.package_id == package.id && policy.server == server)
    }

    pub fn target_json(&self) -> String {
        serde_json::to_string(&self.target).expect("desktop target contains only strings")
    }

    pub fn authorize<'a>(&self, request: Option<&'a DesktopAccess>) -> Option<&'a DesktopAccess> {
        request.filter(|request| request.application == self.application)
    }
}

pub(crate) fn add_review_permission(
    package: &PackageRef,
    kind: CapabilityKind,
    server: &str,
    permissions: &mut Vec<String>,
) {
    permissions.retain(|permission| !permission.starts_with("desktop:"));
    if kind == CapabilityKind::Mcp
        && let Some(grant) = DesktopGrant::find(package, server)
    {
        permissions.push(format!("desktop:{}", grant.application));
    }
}

#[cfg(test)]
#[path = "desktop_access_tests.rs"]
mod tests;
