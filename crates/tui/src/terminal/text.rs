use ratatui::buffer::Buffer;
use ratatui::layout::Position;
use ratatui::layout::Rect;
use std::ops::Range;
use std::ops::RangeInclusive;
use unicode_width::UnicodeWidthStr;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct ScreenSelectionRange {
    pub(crate) start: Position,
    pub(crate) end: Position,
}

impl ScreenSelectionRange {
    pub(crate) fn new(anchor: Position, focus: Position) -> Self {
        let (start, end) = if position_index(anchor) <= position_index(focus) {
            (anchor, focus)
        } else {
            (focus, anchor)
        };
        Self { start, end }
    }

    pub(crate) fn rows_in(self, area: Rect) -> Range<u16> {
        self.start.y.max(area.y)..area.bottom().min(self.end.y.saturating_add(1))
    }

    /// Clips a selected row to its text, including indentation and complete wide glyphs.
    pub(crate) fn selected_columns(
        self,
        buffer: &Buffer,
        area: Rect,
        row: u16,
    ) -> Option<RangeInclusive<u16>> {
        let left = if row == self.start.y {
            self.start.x
        } else {
            area.x
        };
        let right = if row == self.end.y {
            self.end.x
        } else {
            area.right()
        };
        let mut first_text = None;
        let mut last_text = None;
        let mut first_selected = None;
        let mut last_selected = None;
        for unit in row_units(buffer, row, area.x..area.right()) {
            if unit.class != TextClass::Whitespace {
                first_text.get_or_insert(unit.start);
                last_text = Some(unit.end);
            }
            if unit.end >= left && unit.start <= right {
                first_selected.get_or_insert(unit.start);
                last_selected = Some(unit.end);
            }
        }
        let start = first_selected?;
        let end = last_selected?.min(last_text?);
        (start <= end && first_text? <= end).then_some(start..=end)
    }
}

pub(crate) fn token_range_at(buffer: &Buffer, position: Position) -> Option<ScreenSelectionRange> {
    let area = buffer.area;
    if !area.contains(position) {
        return None;
    }
    let units = row_units(buffer, position.y, area.x..area.right()).collect::<Vec<_>>();
    let selected = units
        .iter()
        .position(|unit| unit.start <= position.x && position.x <= unit.end)?;
    let class = units[selected].class;
    let mut first = selected;
    while first > 0 && units[first - 1].class == class {
        first -= 1;
    }
    let mut last = selected;
    while last + 1 < units.len() && units[last + 1].class == class {
        last += 1;
    }
    let range = ScreenSelectionRange::new(
        Position::new(units[first].start, position.y),
        Position::new(units[last].end, position.y),
    );
    range
        .selected_columns(buffer, area, position.y)
        .map(|_| range)
}

pub(crate) fn line_range_at(buffer: &Buffer, position: Position) -> Option<ScreenSelectionRange> {
    let area = buffer.area;
    if !area.contains(position) || area.is_empty() {
        return None;
    }
    let range = ScreenSelectionRange::new(
        Position::new(area.x, position.y),
        Position::new(area.right().saturating_sub(1), position.y),
    );
    text_in_range(buffer, range).map(|_| range)
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum TextClass {
    Whitespace,
    Word,
    Symbol,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct RowUnit<'a> {
    start: u16,
    end: u16,
    class: TextClass,
    symbol: &'a str,
}

fn row_units(buffer: &Buffer, row: u16, columns: Range<u16>) -> impl Iterator<Item = RowUnit<'_>> {
    let mut column = columns.start;
    std::iter::from_fn(move || {
        if column >= columns.end {
            return None;
        }
        let cell = buffer.cell(Position::new(column, row))?;
        let symbol = cell.symbol();
        let width = u16::try_from(symbol.width().max(1)).unwrap_or(u16::MAX);
        let end = column
            .saturating_add(width.saturating_sub(1))
            .min(columns.end - 1);
        let unit = RowUnit {
            start: column,
            end,
            class: text_class(symbol),
            symbol,
        };
        column = end + 1;
        Some(unit)
    })
}

pub(crate) fn text_class(symbol: &str) -> TextClass {
    if symbol.chars().all(char::is_whitespace) {
        TextClass::Whitespace
    } else if symbol
        .chars()
        .any(|character| character.is_alphanumeric() || character == '_')
    {
        TextClass::Word
    } else {
        TextClass::Symbol
    }
}

pub(crate) fn text_in_range(buffer: &Buffer, range: ScreenSelectionRange) -> Option<String> {
    text_in_range_in_area(buffer, range, buffer.area)
}

pub(crate) fn text_in_range_in_area(
    buffer: &Buffer,
    range: ScreenSelectionRange,
    clip: Rect,
) -> Option<String> {
    let area = buffer.area.intersection(clip);
    let mut text = String::new();
    let mut previous_row = None;
    for row in range.rows_in(area) {
        let Some(columns) = range.selected_columns(buffer, area, row) else {
            continue;
        };
        if let Some(previous) = previous_row {
            text.extend(std::iter::repeat_n('\n', usize::from(row - previous)));
        }
        text.extend(
            row_units(buffer, row, *columns.start()..*columns.end() + 1).map(|unit| unit.symbol),
        );
        previous_row = Some(row);
    }
    previous_row.map(|_| text)
}

const fn position_index(position: Position) -> u32 {
    (position.y as u32) << 16 | position.x as u32
}

#[cfg(test)]
#[path = "text_tests.rs"]
mod tests;
