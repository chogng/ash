import { localize } from '../../../../../nls.js';
import type { ArtifactSheetEdit } from '../../../../../platform/agentHost/common/appServerApi.js';
import { setTableCells } from '../../common/sheetCells.js';
import { canDeleteLines, deleteLines, isProtected, isSheetRows, maxSheetCells, type Worksheet } from '../../common/worksheet.js';

export function worksheetEdits(source: Worksheet, edits: readonly ArtifactSheetEdit[], adjustReferences: boolean): Worksheet {
	const sheet = structuredClone(source);
	const rows = sheet.rows;
	for (const edit of edits) {
		switch (edit.type) {
			case 'cells': {
				const row = edit.row - 1;
				const column = edit.column - 1;
				if (!Number.isSafeInteger(row) || row < 0 || !Number.isSafeInteger(column) || column < 0 || !isSheetRows(edit.rows)) throw invalidWorksheetEdit();
				const height = Math.max(rows.length, row + edit.rows.length);
				const width = Math.max(rows[0].length, column + edit.rows[0].length);
				if (height * width > maxSheetCells) throw invalidWorksheetEdit();
				if (isProtected(sheet, { top: row, left: column, bottom: row + edit.rows.length - 1, right: column + edit.rows[0].length - 1 })) throw protectedCells();
				setTableCells(rows, row, column, edit.rows);
				break;
			}
			case 'deleteRows': {
				const row = edit.row - 1;
				if (!isValidDeletion(row, edit.count, rows.length)) throw invalidWorksheetEdit();
				if (!canDeleteLines(sheet, 'row', row, edit.count)) throw protectedCells();
				deleteLines(sheet, 'row', row, edit.count, adjustReferences);
				break;
			}
			case 'deleteColumns': {
				const column = edit.column - 1;
				if (!isValidDeletion(column, edit.count, rows[0].length)) throw invalidWorksheetEdit();
				if (!canDeleteLines(sheet, 'column', column, edit.count)) throw protectedCells();
				deleteLines(sheet, 'column', column, edit.count, adjustReferences);
				break;
			}
		}
	}
	return sheet;
}

function isValidDeletion(index: number, count: number, length: number): boolean {
	return Number.isSafeInteger(index) && index >= 0 && Number.isSafeInteger(count) && count > 0
		&& index + count <= length && count < length;
}

function protectedCells(): Error {
	return new Error(localize({ bundle: 'ash.artifacts', key: 'protectedCells' }, 'Unprotect the selected cells before editing them.'));
}

function invalidWorksheetEdit(): Error {
	return new Error(localize('sessions.artifacts.invalidWorksheetEdit', 'Use a valid rectangular cell range and leave at least one row and column.'));
}
