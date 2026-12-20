//! Read access derived from explicit, still-visible desktop attachments in one Thread.
use ash_core::ThreadCommandResult;
use ash_core::ThreadSnapshot;
use ash_file_access::Authorization;
use ash_file_access::Dir;
use ash_file_access::Grant;
use ash_file_access::GrantSource;
use ash_file_access::PathAccessPolicy;
use ash_file_access::Permission;
use ash_file_access::Permissions;
use ash_protocol::LocalAttachment;
use ash_protocol::LocalAttachmentKind;
use ash_protocol::ThreadCommand;
use ash_protocol::ThreadItem;
use ash_protocol::UserInput;
use ash_utils_absolute_path::canonicalize_native;
use ash_utils_path::strip_native_prefix;
use ash_utils_path_uri::PathUri;
use std::path::Component;
use std::path::Path;
use std::path::PathBuf;

pub(crate) fn local_path(uri: &str) -> Option<PathBuf> {
    let uri = PathUri::parse(uri).ok()?;
    if uri.to_url().host_str().is_some() || uri.is_opaque() {
        return None;
    }
    Some(uri.to_host_path().ok()?.to_path_buf())
}

/// Preserve the selected spelling for the prompt and pin the resolved path for later reads.
pub(crate) fn input(uri: String, kind: LocalAttachmentKind) -> Option<UserInput> {
    let path = local_path(&uri)?;
    let canonical_path = canonicalize_native(&path).ok()?;
    let metadata = canonical_path.metadata().ok()?;
    let label = match kind {
        LocalAttachmentKind::File if metadata.is_file() => "File",
        LocalAttachmentKind::Directory if metadata.is_dir() => "Directory",
        _ => return None,
    };
    let name = path
        .file_name()
        .unwrap_or(path.as_os_str())
        .to_str()?
        .to_owned();
    Some(UserInput::Context {
        name,
        content: format!("{label}: {uri}"),
        source_url: None,
        local_attachment: Some(LocalAttachment {
            kind,
            path,
            canonical_path,
        }),
    })
}

/// Command receipts are local to a Thread but survive undo. Intersect them with the
/// current transcript so forks, removed messages and context text cannot grant access.
pub(crate) fn authorize(
    snapshot: &ThreadSnapshot,
    target: &Path,
    permission: Permission,
) -> Option<(Authorization, PathBuf)> {
    if !matches!(
        permission,
        Permission::ReadFiles | Permission::BrowseFiles | Permission::SearchFiles
    ) || !target.is_absolute()
        || target.components().any(|part| part == Component::ParentDir)
    {
        return None;
    }
    for command in snapshot.commands.iter().rev() {
        let (input, turn) = match (&command.receipt.command, &command.result) {
            (
                ThreadCommand::StartTurn { input, .. },
                ThreadCommandResult::TurnAccepted { turn_id },
            )
            | (
                ThreadCommand::SteerTurn { input, .. },
                ThreadCommandResult::TurnSteered { turn_id },
            ) => (input, turn_id),
            _ => continue,
        };
        for item in input {
            let UserInput::Context {
                name,
                content,
                local_attachment: Some(attachment),
                ..
            } = item
            else {
                continue;
            };
            let Ok(suffix) = strip_native_prefix(target, &attachment.path)
                .or_else(|_| strip_native_prefix(target, &attachment.canonical_path))
            else {
                continue;
            };
            if !snapshot.items.iter().rev().any(|item| {
                matches!(item,
                    ThreadItem::UserContext {
                        client_id: Some(id), turn_id, name: label, content: text, ..
                    }
                        if id == &command.receipt.command_id && turn_id == turn
                            && name == label && content == text
                )
            }) {
                continue;
            }
            if let Some(access) = authorize_path(snapshot, attachment, suffix, permission) {
                return Some(access);
            }
        }
    }
    None
}

fn authorize_path(
    snapshot: &ThreadSnapshot,
    attachment: &LocalAttachment,
    suffix: &Path,
    permission: Permission,
) -> Option<(Authorization, PathBuf)> {
    let canonical = &attachment.canonical_path;
    let (dir, root, relative, policy) = match attachment.kind {
        LocalAttachmentKind::File => {
            if permission != Permission::ReadFiles
                || !suffix.as_os_str().is_empty()
                || canonicalize_native(&attachment.path).ok()? != *canonical
                || !canonical.is_file()
            {
                return None;
            }
            let name = Path::new(canonical.file_name()?);
            let parent = canonical.parent()?;
            (
                Dir::open_local(parent).ok()?,
                parent,
                name,
                PathAccessPolicy::for_exact_file(name).ok()?,
            )
        }
        // Opening the selected path resolves it again. Check that binding against the original.
        LocalAttachmentKind::Directory => (
            Dir::open_local(&attachment.path).ok()?,
            canonical.as_path(),
            suffix,
            PathAccessPolicy::default(),
        ),
    };
    if dir.canonical_path() != root {
        return None;
    }
    let grant = Grant::for_thread(
        snapshot.thread_id.clone(),
        dir,
        GrantSource::ExplicitUser,
        Permissions::new([permission]),
    )
    .with_path_policy(policy);
    Some((grant.authorize(permission).ok()?, relative.to_path_buf()))
}
