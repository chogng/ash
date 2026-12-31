use super::Frame;
use super::Sheet;
use super::State;
use crate::Area;
use crate::LIMIT;
use crate::Result;
use crate::Value;
use crate::formula::Expr;
use crate::functions::Arg;
use crate::functions::Range;
use std::rc::Rc;

const MIN_CELLS: usize = 256;
const MAX_RANGES: usize = 16;

impl Area {
    pub(super) fn size(self) -> usize {
        (self.bottom - self.top + 1).saturating_mul(self.right - self.left + 1)
    }
}

impl Sheet {
    // Only ready, successful, physical cells participate. A dirty formula,
    // spill, cycle or error takes the ordinary ordered read path.
    fn snapshot(&mut self, area: Area) -> Option<Rc<Range>> {
        if area.bottom >= self.rows || area.right >= self.cols {
            return None;
        }
        if let Some((_, data)) = self.ranges.iter().find(|(a, _)| *a == area) {
            return Some(data.clone());
        }
        if self.footprints.values().any(|a| a.intersects(area)) {
            return None;
        }
        let width = area.right - area.left + 1;
        let mut values = Vec::with_capacity(area.size());
        for r in area.top..=area.bottom {
            let start = r * self.cols + area.left;
            for cell in &self.cells[start..start + width] {
                if cell.state != State::Ready {
                    return None;
                }
                values.push(match &cell.value {
                    Some(Ok(value)) => value.clone(),
                    Some(Err(_)) => return None,
                    None => Value::Empty,
                });
            }
        }
        let data = Rc::new(Range::new(values, width));
        let mut size = area.size() + self.ranges.iter().map(|(a, _)| a.size()).sum::<usize>();
        while self.ranges.len() >= MAX_RANGES || size > LIMIT * 2 {
            size -= self.ranges.remove(0).0.size();
        }
        self.ranges.push((area, data.clone()));
        Some(data)
    }

    pub(super) fn update_ranges(&mut self, key: usize, row: usize, col: usize) {
        let cell = &self.cells[key];
        self.ranges.retain_mut(|(area, data)| {
            if !area.intersects(Area::point(row, col)) {
                return true;
            }
            // A formula may have become dirty through an indirect dependency.
            // Drop its snapshot before the next evaluation or spill retry.
            let (None, Some(Ok(value)), Some(range)) =
                (&cell.formula, &cell.value, Rc::get_mut(data))
            else {
                return false;
            };
            let i = (row - area.top) * (area.right - area.left + 1) + col - area.left;
            range.update(i, value.clone());
            true
        });
    }
}

impl Frame<'_> {
    pub(super) fn argument(&mut self, expr: &Expr) -> Result<Arg> {
        if self.sheet.input.is_none()
            && let Expr::Read(area) = expr
            && (MIN_CELLS..=self.sheet.budget).contains(&area.size())
            && self.sheet.depth < 128
            && self.sheet.expression_depth < 384
            && let Some(data) = self.sheet.snapshot(self.area(*area))
        {
            self.reads.push(self.area(*area));
            self.sheet.budget -= area.size();
            return Ok(Arg::Range(data));
        }
        self.eval(expr).map(Arg::Value)
    }
}
