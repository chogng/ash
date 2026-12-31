//! Stateful, bounded worksheet evaluator. Coordinates are zero based. The
//! browser retains the editable strings, while this crate owns calculation.
#[cfg(all(feature = "wasm", target_arch = "wasm32"))]
mod browser;
mod formula;
mod functions;
mod graph;
mod sheet;
#[cfg(test)]
mod tests;
mod value;
pub mod view;
mod wire;

pub use sheet::Sheet;
use std::rc::Rc;
pub use value::Value;

const LIMIT: usize = 262_144;
pub type Result<T> = std::result::Result<T, Rc<str>>;

/// The embedding application supplies signatures and can register extra functions.
pub trait Functions {
    fn currency(&self) -> Option<&str> {
        None
    }
    fn validate(&self, name: &str, count: usize) -> Result<()>;
    fn call(&self, _name: &str, _args: &[Value]) -> Result<Value> {
        Err("#VALUE!".into())
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct Area {
    pub top: usize,
    pub left: usize,
    pub bottom: usize,
    pub right: usize,
}

impl Area {
    fn point(row: usize, col: usize) -> Self {
        Self {
            top: row,
            bottom: row,
            left: col,
            right: col,
        }
    }

    fn single(self) -> bool {
        self.top == self.bottom && self.left == self.right
    }

    fn intersects(self, other: Self) -> bool {
        self.top <= other.bottom
            && self.bottom >= other.top
            && self.left <= other.right
            && self.right >= other.left
    }
}
