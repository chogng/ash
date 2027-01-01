//! Transaction owner for a complete working copy. The host may attach an immutable
//! projection to each root. It never has to replay edits to inspect undo history.

mod charts;
mod codec;
mod command;
pub use command::command;
pub use command::transform;
mod file;
mod links;
pub use links::invalid_links;
mod path;
mod properties;
mod schema;
pub use schema::{
    assets, link_slot, mode, read_interactions, valid_gradient_handles, valid_record,
    validate_properties,
};
#[cfg(test)]
mod tests;
pub mod text;
mod tools;
mod transaction;
pub use transaction::EditorResolution;
pub use transaction::TextMeasure;
pub use transaction::variable_values;

use std::sync::Arc;
use std::sync::Mutex;
use std::sync::atomic::AtomicUsize;
use std::sync::atomic::Ordering;

use crate::Error;
use crate::scene::FrameTree;
use file::Root;

pub use charts::chart_updates;
pub use file::binary::Archive;
pub use file::encode_projection;
pub(crate) use file::valid_color;
pub use links::copy_links;
pub(crate) use path::Geometry;
pub use properties::{group_size, manual_size, translate_motion};
pub use text::replace_text_runs;
pub use tools::ToolError;
pub use tools::plan_tools;

#[cfg(all(target_arch = "wasm32", feature = "wasm"))]
pub(crate) fn resolve_libraries(file: &mut serde_json::Value) -> Result<(), Error> {
    Root::resolve_libraries(file, true)
}

fn validate_id(value: &str) -> Result<(), Error> {
    if value.len() != 36 || uuid::Uuid::try_parse(value).is_err() {
        return Err(Error::InvalidId);
    }
    Ok(())
}

fn invalid() -> Error {
    Error::InvalidDocument
}

fn epoch() -> usize {
    static NEXT: AtomicUsize = AtomicUsize::new(1);
    NEXT.fetch_add(1, Ordering::Relaxed)
}

struct State<T> {
    root: Arc<Root>,
    projection: T,
}

/// A saved file owns one immutable root, independent of undo grouping,
/// asynchronous saves and replacements of the live working copy.
#[derive(Clone)]
pub struct Checkpoint(Arc<Root>);

pub struct Prepared<T> {
    base: String,
    next: State<T>,
}

impl<T> Prepared<T> {
    pub fn projection(&self) -> &T {
        &self.next.projection
    }
}

pub struct Store<T> {
    encoded: Mutex<file::TableCache>,
    current: State<T>,
    undo: Vec<State<T>>,
    redo: Vec<State<T>>,
    epoch: usize,
    revision: u64,
    group: Option<String>,
}

impl<T> Store<T> {
    pub fn open(input: &str, projection: T) -> Result<Self, Error> {
        Ok(Self::from_root(Root::new(input, None)?, projection))
    }

    fn from_root(root: Root, projection: T) -> Self {
        Self::from_shared(Arc::new(root), projection)
    }

    fn from_shared(root: Arc<Root>, projection: T) -> Self {
        Self {
            encoded: Mutex::default(),
            current: State { root, projection },
            undo: Vec::new(),
            redo: Vec::new(),
            epoch: epoch(),
            revision: 0,
            group: None,
        }
    }

    pub fn version(&self) -> String {
        format!(
            "{}:{}:{}",
            self.current.root.id(),
            self.epoch,
            self.revision
        )
    }

    fn check(&self, base: &str) -> Result<(), Error> {
        if self.version() != base {
            return Err(Error::StaleVersion);
        }
        Ok(())
    }

    pub fn retain_selection(&self, selection: &mut crate::scene::Selection) -> bool {
        selection.retain(|id| self.current.root.contains(id))
    }

    /// Include the target except when the command explicitly unlocks it.
    pub fn locked(&self, id: &str, include_self: bool) -> bool {
        self.current.root.locked(id, include_self)
    }

    /// Plan against this exact root, before asynchronous archival. Returns a JSON
    /// array of replacement leaves, a set of removed IDs or the full v2 manifest.
    pub fn plan_tools(
        &self,
        base: &str,
        kind: &str,
        edits: &str,
        images: &str,
        resources: Option<&str>,
    ) -> Result<String, Error> {
        self.check(base)?;
        tools::plan_live(&self.current.root, kind, edits, images, resources)
    }

    pub fn checkpoint(&self) -> Checkpoint {
        Checkpoint(Arc::clone(&self.current.root))
    }

    pub fn matches(&self, saved: &Checkpoint) -> bool {
        Arc::ptr_eq(&self.current.root, &saved.0) || self.current.root.same_file(&saved.0)
    }

    pub fn serialized(&self) -> String {
        self.current
            .root
            .encode(Some(&mut self.encoded.lock().unwrap()))
    }
    pub fn can_undo(&self) -> bool {
        !self.undo.is_empty()
    }
    pub fn can_redo(&self) -> bool {
        !self.redo.is_empty()
    }

    pub fn replace(&mut self, base: &str, input: &str, projection: T) -> Result<(), Error> {
        self.check(base)?;
        *self = Self::open(input, projection)?;
        Ok(())
    }

    pub fn replace_frames(
        &mut self,
        base: &str,
        input: &str,
        frames: &FrameTree,
        projection: T,
    ) -> Result<(), Error> {
        self.check(base)?;
        *self = Self::from_root(Root::from_frames(input, frames, &[])?, projection);
        Ok(())
    }

    /// Reopen a validated immutable root in a fresh editing session. Never
    /// inherit the prior writer's epoch, history, pending writes or export cache.
    pub fn reopen(
        &mut self,
        base: &str,
        saved: &Checkpoint,
        frames: &mut FrameTree,
        projection: T,
    ) -> Result<(), Error> {
        self.restore(base, saved, projection)?;
        frames.paths = saved.0.shared_paths();
        Ok(())
    }

    pub fn restore(&mut self, base: &str, saved: &Checkpoint, projection: T) -> Result<(), Error> {
        self.check(base)?;
        *self = Self::from_shared(Arc::clone(&saved.0), projection);
        Ok(())
    }

    pub fn replace_geometry(
        &mut self,
        base: &str,
        input: &str,
        frames: &mut FrameTree,
        controls: &[f64],
        projection: T,
    ) -> Result<(), Error> {
        self.check(base)?;
        let root = Root::from_frames(input, frames, controls)?;
        frames.paths = if controls.is_empty() {
            Vec::new()
        } else {
            root.shared_paths()
        };
        *self = Self::from_root(root, projection);
        Ok(())
    }

    /// A prepared root cannot be committed to another document or reused after an intervening edit.
    pub fn prepare(&self, base: &str, input: &str, projection: T) -> Result<Prepared<T>, Error> {
        self.check(base)?;
        let old = &self.current.root;
        let root = Root::new(input, Some(old))?;
        if root.id() != old.id() || root.artifact() != old.artifact() {
            return Err(invalid());
        }
        Ok(Prepared {
            base: base.into(),
            next: State {
                root: Arc::new(root),
                projection,
            },
        })
    }

    pub fn prepare_layers(
        &self,
        base: &str,
        input: &str,
        projection: T,
    ) -> Result<Prepared<T>, Error> {
        self.check(base)?;
        let root = self.current.root.with_layers(input)?;
        Ok(Prepared {
            base: base.into(),
            next: State {
                root: Arc::new(root),
                projection,
            },
        })
    }

    pub fn commit(&mut self, edit: Prepared<T>, group: Option<String>) -> Result<bool, Error> {
        self.check(&edit.base)?;
        if self.current.root == edit.next.root {
            return Ok(false);
        }
        let previous = std::mem::replace(&mut self.current, edit.next);
        if group.is_none() || self.group != group {
            self.undo.push(previous);
        }
        self.group = group;
        self.redo.clear();
        self.revision += 1;
        Ok(true)
    }

    pub fn undo(&mut self, base: &str) -> Result<bool, Error> {
        self.check(base)?;
        self.group = None;
        let Some(previous) = self.undo.pop() else {
            return Ok(false);
        };
        self.redo
            .push(std::mem::replace(&mut self.current, previous));
        self.revision += 1;
        Ok(true)
    }

    pub fn redo(&mut self, base: &str) -> Result<bool, Error> {
        self.check(base)?;
        self.group = None;
        let Some(next) = self.redo.pop() else {
            return Ok(false);
        };
        self.undo.push(std::mem::replace(&mut self.current, next));
        self.revision += 1;
        Ok(true)
    }

    fn states(&self) -> impl Iterator<Item = &State<T>> {
        std::iter::once(&self.current)
            .chain(&self.undo)
            .chain(&self.redo)
    }

    pub fn projection(&self, index: usize) -> Option<&T> {
        let state = match index {
            0 => &self.current,
            i if i <= self.undo.len() => self.undo.get(i - 1)?,
            i => self.redo.get(i - 1 - self.undo.len())?,
        };
        Some(&state.projection)
    }

    pub fn pending_pages(&self, history: bool) -> Vec<u32> {
        let mut pages: Vec<_> = self
            .states()
            .take(if history { usize::MAX } else { 1 })
            .flat_map(|s| s.root.pages())
            .collect();
        pages.sort_unstable();
        pages.dedup();
        pages
    }

    /// Expand the same newly loaded ranges across the live root and both
    /// history stacks. Publish nothing if any projection is incompatible.
    pub fn expand(
        &mut self,
        base: &str,
        disk: &Checkpoint,
        saved: &Checkpoint,
        mut order: &[u32],
        views: Vec<T>,
    ) -> Result<(), Error> {
        self.check(base)?;
        let mut roots = Vec::new();
        for state in self.states() {
            let count = *order.split_off_first().ok_or_else(invalid)? as usize;
            let plan = order.split_off(..count).ok_or_else(invalid)?;
            roots.push(Arc::new(state.root.expand(&disk.0, plan, &saved.0)?));
        }
        if !order.is_empty() || roots.len() != views.len() {
            return Err(invalid());
        }
        let states = std::iter::once(&mut self.current)
            .chain(&mut self.undo)
            .chain(&mut self.redo);
        for ((state, root), projection) in states.zip(roots).zip(views) {
            *state = State { root, projection };
        }
        self.revision += 1;
        Ok(())
    }

    /// Stage font reflow, page hydration or Save As for all affected roots before publishing any.
    pub fn rewrite(
        &mut self,
        base: &str,
        identity: Option<String>,
        changes: Vec<(usize, String, T)>,
    ) -> Result<bool, Error> {
        self.check(base)?;
        let mut staged = Vec::with_capacity(changes.len());
        let mut updates = changes.into_iter().peekable();
        for (index, state) in self.states().enumerate() {
            if updates.peek().is_some_and(|item| item.0 == index) {
                let (_, input, projection) = updates.next().unwrap();
                let root = Root::new(&input, Some(&state.root))?;
                if root.id() != identity.as_deref().unwrap_or(state.root.id())
                    || root.artifact() != state.root.artifact()
                {
                    return Err(invalid());
                }
                staged.push((root != *state.root).then_some(State {
                    root: Arc::new(root),
                    projection,
                }));
            } else if identity.is_some() {
                return Err(invalid());
            } else {
                staged.push(None);
            }
        }
        if updates.next().is_some() {
            return Err(invalid());
        }
        let changed = staged[0].is_some() || identity.is_some();
        let states = std::iter::once(&mut self.current)
            .chain(&mut self.undo)
            .chain(&mut self.redo);
        for (slot, replacement) in states.zip(staged) {
            if let Some(next) = replacement {
                *slot = next;
            }
        }
        if identity.is_some() {
            self.epoch = epoch();
            self.revision = 0;
            self.group = None;
        } else if changed {
            self.revision += 1;
        }
        Ok(changed)
    }
}
