import { VSBuffer } from '../../../../../base/common/buffer.js';
import { ResourceTextEdit, ResourceFileEdit } from '../../../../../editor/browser/services/bulkEditService.js';
import { normalizeTransaction, type BulkEditTransaction, type BulkEditStep } from '../../browser/bulkEditTransaction.js';

export function editsForTransaction(edit: BulkEditTransaction) {
	return normalizeTransaction(edit).entries.flatMap(resourceEdits);
}

function resourceEdits(entry: BulkEditStep): (ResourceTextEdit | ResourceFileEdit)[] {
	switch (entry.kind) {
		case 'textDocument':
			return entry.edits.map(edit => new ResourceTextEdit(entry.resource, edit, entry.version, undefined, entry));
		case 'create':
			return [new ResourceFileEdit(undefined, entry.resource, {
				...(entry.contents !== undefined ? { contents: Promise.resolve(VSBuffer.fromString(entry.contents)) } : {}),
				overwrite: entry.existing === 'overwrite',
				ignoreIfExists: entry.existing === 'ignore',
			})];
		case 'rename':
			return [new ResourceFileEdit(entry.source, entry.target, {
				overwrite: entry.existing === 'overwrite',
				ignoreIfExists: entry.existing === 'ignore',
			})];
		case 'delete':
			return [new ResourceFileEdit(entry.resource, undefined, {
				ignoreIfNotExists: entry.missing === 'ignore',
				recursive: entry.mode === 'recursive',
			})];
	}
}
