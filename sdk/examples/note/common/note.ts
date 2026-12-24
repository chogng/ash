import { TextModel } from 'ash:editor/editor/common/model/textModel.js';
import type { DocumentNode } from 'ash:editor/workbench/services/documentEditor/common/documentCodec.js';

export function note(text: string): DocumentNode {
	return { id: 'body', type: 'text', text, attrs: {}, marks: [], content: [] };
}

export class NoteModel extends TextModel {
	readonly documentType = 'note';
	readonly onDidChangeBlocks = this.onDidChangeContent;
	get document() { return note(this.getValue()); }
	resetBlocks(document: DocumentNode) { this.setValue(document.text ?? ''); }
}
