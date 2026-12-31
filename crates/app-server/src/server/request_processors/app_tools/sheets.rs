use ash_app_server_protocol::protocol::app_tools::ArtifactSheetEdit;
use core_api::CoreError;

const CELL_LIMIT: u64 = 262_144;

fn dimensions(rows: &[Vec<String>]) -> Result<(u64, u64), CoreError> {
    let width = rows.first().map_or(0, Vec::len);
    if width == 0 || rows.iter().any(|row| row.len() != width) {
        return Err(CoreError::InvalidInput(
            "Expected a nonempty rectangular cell block".into(),
        ));
    }
    Ok((rows.len() as u64, width as u64))
}

fn check_size(height: u64, width: u64) -> Result<(), CoreError> {
    if height.saturating_mul(width) > CELL_LIMIT {
        return Err(CoreError::InvalidInput(format!(
            "A worksheet may contain at most {CELL_LIMIT} cells"
        )));
    }
    Ok(())
}

pub(super) fn validate_creation(rows: &[Vec<String>]) -> Result<(), CoreError> {
    let (height, width) = dimensions(rows)?;
    check_size(height, width)
}

fn offset(position: u32) -> Result<u64, CoreError> {
    position
        .checked_sub(1)
        .map(u64::from)
        .ok_or_else(|| CoreError::InvalidInput("Worksheet rows and columns start at 1".into()))
}

// The window owns the live dimensions, protection and revision. Track the
// smallest grid that could satisfy this batch so impossible requests never
// cross the host boundary. A deletion needs at least one surviving line.
pub(super) fn validate_edits(edits: &[ArtifactSheetEdit]) -> Result<(), CoreError> {
    let (mut height, mut width) = (1, 1);
    for edit in edits {
        match edit {
            ArtifactSheetEdit::Cells { row, column, rows } => {
                let (h, w) = dimensions(rows)?;
                height = height.max(offset(*row)? + h);
                width = width.max(offset(*column)? + w);
                check_size(height, width)?;
            }
            ArtifactSheetEdit::DeleteRows { row, count } => {
                height = after_deletion(height, width, *row, *count)?;
            }
            ArtifactSheetEdit::DeleteColumns { column, count } => {
                width = after_deletion(width, height, *column, *count)?;
            }
        }
    }
    Ok(())
}

fn after_deletion(length: u64, other: u64, position: u32, count: u32) -> Result<u64, CoreError> {
    if count == 0 {
        return Err(CoreError::InvalidInput(
            "Delete at least one worksheet row or column".into(),
        ));
    }
    let count = u64::from(count);
    let required = length.max(offset(position)?.max(1) + count);
    check_size(required, other)?;
    Ok(required - count)
}

#[cfg(test)]
#[path = "sheets_tests.rs"]
mod tests;
