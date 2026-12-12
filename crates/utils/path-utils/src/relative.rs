use std::io;
use std::path::Component;
use std::path::Path;
use std::path::PathBuf;

/// Strips a native root from a resolved path or a filesystem observation without doing I/O.
///
/// Windows may return a verbatim child under an ordinary drive or UNC root as its length grows.
/// Match only those namespace aliases. Keep component spelling, including case, and borrow the
/// original suffix. Callers must still resolve links and check access before using a path for I/O.
pub fn strip_native_prefix<'a>(
    path: &'a Path,
    root: &Path,
) -> Result<&'a Path, std::path::StripPrefixError> {
    let result = path.strip_prefix(root);
    #[cfg(windows)]
    if !matches!(result, Ok(suffix) if !suffix.has_root())
        && path.is_absolute()
        && root.is_absolute()
    {
        use std::path::Prefix;

        let mut child = path.components();
        let mut parent = root.components();
        if let (Some(Component::Prefix(a)), Some(Component::Prefix(b))) =
            (child.next(), parent.next())
        {
            let aliases = match (a.kind(), b.kind()) {
                (Prefix::Disk(a), Prefix::VerbatimDisk(b))
                | (Prefix::VerbatimDisk(a), Prefix::Disk(b)) => a == b,
                (Prefix::UNC(host, share), Prefix::VerbatimUNC(other_host, other_share))
                | (Prefix::VerbatimUNC(host, share), Prefix::UNC(other_host, other_share))
                | (
                    Prefix::VerbatimUNC(host, share),
                    Prefix::VerbatimUNC(other_host, other_share),
                ) => host == other_host && share == other_share,
                _ => false,
            };
            if aliases {
                // A bare verbatim UNC share has no implicit RootDir in std. Consume the
                // separator independently so the suffix cannot reset its destination on join.
                let skip_root = |parts: &mut std::path::Components<'_>| {
                    if parts.clone().next() == Some(Component::RootDir) {
                        parts.next();
                    }
                };
                skip_root(&mut child);
                skip_root(&mut parent);
                if parent.all(|expected| child.next() == Some(expected)) {
                    let suffix = child.as_path();
                    // A slash inside a verbatim name would become a separator when re-parsed.
                    if !a.kind().is_verbatim()
                        || !suffix.as_os_str().as_encoded_bytes().contains(&b'/')
                    {
                        return Ok(suffix);
                    }
                }
            }
        }
    }
    result
}

/// Joins a nonempty relative path without allowing a parent, root, or platform prefix.
///
/// The base must be absolute. OS path bytes are retained without converting through UTF-8.
/// This lexical operation does not inspect symlinks or authorize filesystem access; callers
/// must apply their filesystem containment policy before reading or writing the result.
pub fn join_descendant(base: &Path, relative: &Path) -> io::Result<PathBuf> {
    if !base.is_absolute()
        || relative.as_os_str().is_empty()
        || relative.components().any(|component| {
            matches!(
                component,
                Component::ParentDir | Component::RootDir | Component::Prefix(_)
            )
        })
    {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "expected an absolute base and a nonempty relative path without parent components",
        ));
    }
    Ok(base.join(relative))
}

#[cfg(test)]
#[path = "relative_tests.rs"]
mod tests;
