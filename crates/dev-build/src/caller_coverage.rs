//! Ask rustc to prove which compiled targets can call a dependency helper.
//! An extra, uninferable const parameter is supplied only inside the registered
//! entry. An alias, a function pointer, or a macro-generated second caller then
//! fails type checking in the target where it actually occurs.

use crate::function::Snapshot;
use crate::reload::digest;
use quote::ToTokens;
use serde::Serialize;
use std::collections::BTreeMap;
use std::path::Path;
use std::path::PathBuf;
use syn2::Item;
use syn2::spanned::Spanned;
use syn2::visit::Visit;

const ADAPTER: &str = "crates/app-server-diff/src/lib.rs";
pub(crate) const DEPENDENCY: &str = "crates/diff/src/lib.rs";

#[derive(Serialize)]
pub(crate) struct Guard {
    pub key: String,
    pub helper: String,
    pub wrapper: PathBuf,
    pub inputs: PathBuf,
}

const LIVE: &str = "crates/app-server-diff-live/src/lib.rs";
const HOST: &str = "crates/app-server-host/src/live_diff.rs";
const HOST_ROOT: &str = "crates/app-server-host/src/lib.rs";
const GENERIC: &str = "<const __ASH_REGISTERED_CALL: bool>";
const WITNESS: &str = "::<false>";

#[derive(Default)]
struct Calls {
    paths: Vec<(String, usize)>,
    macros: bool,
}

impl<'a> Visit<'a> for Calls {
    fn visit_expr_call(&mut self, call: &'a syn2::ExprCall) {
        if let syn2::Expr::Path(path) = &*call.func
            && path.qself.is_none()
            && path
                .path
                .segments
                .iter()
                .all(|segment| segment.arguments.is_empty())
            && let Some(last) = path.path.segments.last()
        {
            let name = path
                .path
                .segments
                .iter()
                .map(|s| s.ident.to_string())
                .collect::<Vec<_>>()
                .join("::");
            self.paths.push((name, last.ident.span().byte_range().end));
        }
        syn2::visit::visit_expr_call(self, call);
    }

    fn visit_macro(&mut self, _: &'a syn2::Macro) {
        self.macros = true;
    }
}

impl Calls {
    fn sole(&self, path: &str) -> Option<usize> {
        let mut offsets = self.paths.iter().filter(|(name, _)| name == path);
        let offset = offsets.next()?.1;
        offsets.next().is_none().then_some(offset)
    }

    fn in_function(function: &syn2::ItemFn) -> Self {
        let mut calls = Self::default();
        calls.visit_block(&function.block);
        calls
    }
}

fn function<'a>(file: &'a syn2::File, name: &str) -> Option<&'a syn2::ItemFn> {
    let mut found = file.items.iter().filter_map(|item| match item {
        Item::Fn(f) if f.sig.ident == name => Some(f),
        _ => None,
    });
    let function = found.next()?;
    found.next().is_none().then_some(function)
}

fn insertions(text: &str, mut edits: Vec<(usize, &str)>) -> String {
    let mut result = text.to_owned();
    edits.sort_by_key(|(offset, _)| *offset);
    for (offset, insert) in edits.into_iter().rev() {
        result.insert_str(offset, insert);
    }
    result
}

fn guarded_sources(files: &BTreeMap<String, String>) -> Option<(String, BTreeMap<String, String>)> {
    let adapter = files.get(ADAPTER)?;
    let file = syn2::parse_file(adapter).ok()?;
    let entry = function(&file, "zero_based_line_index")?;
    let dispatch = function(&file, "compute_with_line_index")?;
    let native = function(&file, "compute")?;
    let expected: syn2::Stmt = syn2::parse_quote! {
        let line_index = |value| line_index(value).unwrap_or_else(|| zero_based_line_index(value));
    };
    let expected = expected.to_token_stream().to_string();
    let stmt = dispatch
        .block
        .stmts
        .iter()
        .find(|stmt| stmt.to_token_stream().to_string() == expected)?;
    let mut fallback = Calls::default();
    fallback.visit_stmt(stmt);
    let mut edits = vec![
        (entry.sig.ident.span().byte_range().end, GENERIC),
        (dispatch.sig.ident.span().byte_range().end, GENERIC),
        (native.sig.ident.span().byte_range().end, GENERIC),
        (fallback.sole("zero_based_line_index")?, WITNESS),
        (
            Calls::in_function(native).sole("compute_with_line_index")?,
            WITNESS,
        ),
    ];
    let calls = Calls::in_function(entry);
    let mut dependency_calls = calls
        .paths
        .iter()
        .filter_map(|(path, offset)| Some((path.strip_prefix("ash_diff::")?, *offset)));
    let (name, offset) = dependency_calls.next()?;
    edits.push((offset, WITNESS));
    for (other, offset) in dependency_calls {
        if other != name {
            return None;
        }
        edits.push((offset, WITNESS));
    }
    let dependency = files.get(DEPENDENCY)?;
    let file = syn2::parse_file(dependency).ok()?;
    let helper = function(&file, name)?;
    if !helper.sig.generics.params.is_empty()
        || !matches!(helper.vis, syn2::Visibility::Public(_))
        || helper.attrs.iter().any(|attr| !attr.path().is_ident("doc"))
        || helper.sig.constness.is_some()
        || helper.sig.abi.is_some()
        || helper.sig.unsafety.is_some()
        || dependency.contains("__ASH_REGISTERED_CALL")
        || adapter.contains("__ASH_REGISTERED_CALL")
        || calls.macros
        || Calls::in_function(helper).macros
    {
        return None;
    }
    let mut changed = BTreeMap::from([
        (ADAPTER.to_owned(), insertions(adapter, edits)),
        (
            DEPENDENCY.to_owned(),
            insertions(
                dependency,
                vec![(helper.sig.ident.span().byte_range().end, GENERIC)],
            ),
        ),
    ]);
    // Close public ingress as well: a native caller could bypass the JIT by
    // requesting an ordinary compute() without naming the helper at all.
    for (path, approved) in [
        (HOST, &["ash_app_server_diff::compute"][..]),
        (
            LIVE,
            &[
                "ash_app_server_diff::compute_with_line_index",
                "ash_app_server_diff::compute",
            ][..],
        ),
    ] {
        let text = files.get(path)?;
        let file = syn2::parse_file(text).ok()?;
        let calls = Calls::in_function(function(&file, "compute")?);
        let edits = approved
            .iter()
            .map(|name| Some((calls.sole(name)?, WITNESS)))
            .collect::<Option<Vec<_>>>()?;
        changed.insert(path.to_owned(), insertions(text, edits));
    }
    Some((name.to_owned(), changed))
}

fn write(path: &Path, bytes: &[u8]) -> Result<(), String> {
    match std::fs::read(path) {
        Ok(old) if old == bytes => return Ok(()),
        Ok(_) => return Err("immutable caller-coverage input differs".into()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(error.to_string()),
    }
    let temporary = path.with_extension("tmp");
    std::fs::create_dir_all(path.parent().ok_or("missing coverage directory")?)
        .and_then(|()| std::fs::write(&temporary, bytes))
        .and_then(|()| std::fs::rename(temporary, path))
        .map_err(|error| error.to_string())
}

pub(crate) fn prepare(
    repository: &Path,
    directory: &Path,
    source: &Snapshot,
) -> Result<Option<Guard>, String> {
    if source.analysis_input.is_none() {
        return Ok(None);
    }
    let Some((helper, mut changed)) = guarded_sources(&source.files) else {
        return Ok(None);
    };
    let repository = repository
        .canonicalize()
        .map_err(|error| error.to_string())?;
    let key =
        digest(format!("native-caller-v3:{}:{}", repository.display(), source.full).as_bytes());
    // The linker carries the actual dependency identity into the adapter. A
    // wrapper that failed to substitute either root cannot certify a host.
    let adapter = changed.get_mut(ADAPTER).expect("prepared adapter");
    let file = syn2::parse_file(adapter).map_err(|error| error.to_string())?;
    let Some(initializer) = file.items.iter().find_map(|item| match item {
        Item::Const(item)
            if item.ident == "NATIVE_CALLER_COVERAGE"
                && matches!(&*item.expr, syn2::Expr::Path(path) if path.path.is_ident("None")) =>
        {
            Some(item.expr.span().byte_range())
        }
        _ => None,
    }) else {
        return Ok(None);
    };
    adapter.replace_range(initializer, "Some(ash_diff::__ASH_DIFF_CALLER_COVERAGE)");
    changed.get_mut(DEPENDENCY).expect("prepared dependency").push_str("\n#[doc(hidden)] pub const __ASH_DIFF_CALLER_COVERAGE: &str = env!(\"ASH_DIFF_GUARD_KEY\");\n");
    let store = directory.join("caller-coverage");
    std::fs::create_dir_all(&store).map_err(|error| error.to_string())?;
    let lock = std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(store.join("prepare.lock"))
        .map_err(|error| error.to_string())?;
    lock.lock().map_err(|error| error.to_string())?;
    let directory = store.join(&key);
    for (name, original) in &source.files {
        if [
            "crates/diff/src/",
            "crates/app-server-diff/src/",
            "crates/app-server-diff-live/src/",
            "crates/app-server-host/src/",
        ]
        .iter()
        .any(|prefix| name.starts_with(prefix))
        {
            write(
                &directory.join(name),
                changed.get(name).unwrap_or(original).as_bytes(),
            )?;
        }
    }
    write(
        &directory.join("repository"),
        repository.to_str().ok_or("non-UTF-8 workspace")?.as_bytes(),
    )?;
    let tool = std::env::current_exe().map_err(|error| error.to_string())?;
    // A stable wrapper preserves unrelated Cargo units across full publications.
    // env! in the guarded dependency makes Cargo invalidate the affected graph.
    let tool_bytes = std::fs::read(&tool).map_err(|error| error.to_string())?;
    let tools = store.join("tools").join(digest(&tool_bytes));
    std::fs::create_dir_all(&tools).map_err(|error| error.to_string())?;
    let wrapper = tools.join(format!("ash-caller-guard{}", std::env::consts::EXE_SUFFIX));
    if !wrapper.exists() {
        let temporary = tools.join("wrapper.tmp");
        std::fs::copy(&tool, &temporary)
            .and_then(|_| std::fs::rename(temporary, &wrapper))
            .map_err(|error| error.to_string())?;
    }
    Ok(Some(Guard {
        key,
        helper,
        wrapper,
        inputs: directory,
    }))
}

pub fn prepare_diff_guard(repository: &Path, directory: &Path) -> Result<(), String> {
    let repository = repository
        .canonicalize()
        .map_err(|error| error.to_string())?;
    let guard = if crate::function::native_configuration() {
        prepare(
            &repository,
            directory,
            &crate::function::snapshot(&repository)?,
        )?
    } else {
        None
    };
    println!(
        "{}",
        serde_json::to_string(&guard).map_err(|error| error.to_string())?
    );
    Ok(())
}

/// Cargo hashes the workspace wrapper path into the crate identity. Only the
/// registered library roots are replaced. All externs, features and build scripts
/// are still selected by the original Cargo invocation.
pub fn guarded_rustc(arguments: &[std::ffi::OsString]) -> Result<i32, String> {
    let (rustc, arguments) = arguments.split_first().ok_or("missing compiler")?;
    let directory = PathBuf::from(
        std::env::var_os("ASH_DIFF_GUARD_INPUTS").ok_or("missing native caller inputs")?,
    );
    let repository = PathBuf::from(
        std::fs::read_to_string(directory.join("repository")).map_err(|error| error.to_string())?,
    );
    let mut command = std::process::Command::new(rustc);
    for argument in arguments {
        let path = Path::new(argument);
        if path.extension().is_some_and(|extension| extension == "rs")
            && let Ok(path) = path.canonicalize()
            && let Ok(relative) = path.strip_prefix(&repository)
            && [ADAPTER, DEPENDENCY, LIVE, HOST_ROOT]
                .iter()
                .any(|name| Path::new(name) == relative)
        {
            let guarded = directory.join(relative);
            command.arg(&guarded);
            // Preserve Cargo's original spelling (often workspace-relative) in
            // file!(), source locations and diagnostics for sibling modules.
            let original = Path::new(argument)
                .parent()
                .ok_or("missing original source directory")?;
            let generated = guarded.parent().ok_or("missing guarded source directory")?;
            command.arg(format!(
                "--remap-path-prefix={}={}",
                generated.display(),
                original.display()
            ));
        } else {
            command.arg(argument);
        }
    }
    Ok(command
        .status()
        .map_err(|error| error.to_string())?
        .code()
        .unwrap_or(1))
}

#[cfg(test)]
#[path = "caller_coverage_tests.rs"]
mod tests;
