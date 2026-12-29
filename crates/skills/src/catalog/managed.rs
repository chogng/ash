//! Text-only, session-authorized methods. They have no filesystem root or package resources.
use crate::ContentDigest;
use crate::SkillCatalogEntry;
use crate::SkillCompatibility;
use crate::SkillError;
use crate::SkillErrorKind;
use crate::SkillId;
use crate::SkillMetadata;
use crate::SkillName;
use crate::SkillSourceId;
use crate::SkillSourceView;
use sha2::Digest;
use sha2::Sha256;

pub struct ManagedSkill {
    pub(crate) entry: SkillCatalogEntry,
    pub(crate) body: String,
}

impl std::fmt::Debug for ManagedSkill {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ManagedSkill")
            .field("id", self.entry.id())
            .finish_non_exhaustive()
    }
}

impl ManagedSkill {
    pub fn new(
        key: &str,
        name: String,
        description: String,
        body: String,
    ) -> Result<Self, SkillError> {
        let invalid = || SkillError::new(SkillErrorKind::InvalidContent, "Invalid managed Skill");
        if key.is_empty()
            || !key.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
            || body.trim().is_empty()
            || body.len() > 65536
            || body.contains('\0')
            || description.trim().is_empty()
            || description.len() > 1024
            || description.contains(['\r', '\n', '\0'])
        {
            return Err(invalid());
        }
        let source =
            SkillSourceId::new(format!("learning:skill-source:{key}")).map_err(|_| invalid())?;
        let name = SkillName::new(name).map_err(|_| invalid())?;
        let digest = Sha256::digest(format!("{}\0{description}\0{body}", name.as_str()).as_bytes());
        let entry = SkillCatalogEntry::new(
            SkillId::new(source.clone(), name),
            None,
            SkillSourceView::managed(source),
            ContentDigest::new(format!("sha256:{digest:x}")).map_err(|_| invalid())?,
            SkillMetadata::new(description, None, Default::default(), None),
            SkillCompatibility::Compatible,
        );
        Ok(Self { entry, body })
    }

    /// Exact metadata used both when loading a method and when attributing its use.
    pub fn entry(&self) -> &SkillCatalogEntry {
        &self.entry
    }

    pub fn matches(id: &SkillId) -> bool {
        id.source.belongs_to_namespace("learning")
    }
}
