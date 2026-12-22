import { localize } from '../../../../../nls.js';
import type { ArtifactTableEdit } from '../../../../services/appTools/common/artifactTools.js';
import { setArtifactTableCells } from '../../common/artifactTableModel.js';
import { deleteLines, isTableRows, maxTableCells, type Worksheet } from '../../common/worksheet.js';

export function tableEdits(source: Worksheet, edits: readonly ArtifactTableEdit[], adjustReferences: boolean): Worksheet {
	const sheet = structuredClone(source);
	const rows = sheet.rows;
	for (const edit of edits) {
		switch (edit.type) {
			case 'cells': {
				const row = edit.row - 1;
				const column = edit.column - 1;
				if (!Number.isSafeInteger(row) || row < 0 || !Number.isSafeInteger(column) || column < 0 || !isTableRows(edit.rows)) throw invalidTableEdit();
				const height = Math.max(rows.length, row + edit.rows.length);
				const width = Math.max(rows[0].length, column + edit.rows[0].length);
				if (height * width > maxTableCells) throw invalidTableEdit();
				setArtifactTableCells(rows, row, column, edit.rows);
				break;
			}
			case 'deleteRows': {
				const row = edit.row - 1;
				if (!isValidDeletion(row, edit.count, rows.length)) throw invalidTableEdit();
				deleteLines(sheet, 'row', row, edit.count, adjustReferences);
				break;
			}
			case 'deleteColumns': {
				const column = edit.column - 1;
				if (!isValidDeletion(column, edit.count, rows[0].length)) throw invalidTableEdit();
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

function invalidTableEdit(): Error {
	return new Error(localize('sessions.artifacts.invalidToolTableEdit', 'Use a valid rectangular cell range and leave at least one row and column.'));
}
