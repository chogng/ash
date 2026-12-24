import type { EditorProfile, DocumentEditorWidget } from 'ash:editor/workbench/services/documentEditor/browser/documentEditorProfile.js';
import type { DocumentTextModel } from 'ash:editor/workbench/services/documentEditor/common/documentCodec.js';
import { NoteModel, note } from '../common/note.js';
import './editor.css';

export const packageId = 'ash.note';
export const packageVersion = '1.0.0';

function unsupported(): never { throw new Error('Notes do not support collaboration'); }

class NoteWidget implements DocumentEditorWidget {
	isDisposed = false;
	private input!: HTMLTextAreaElement;
	private model?: DocumentTextModel;
	private subscription?: { dispose(): void };
	create(parent: HTMLElement) {
		this.input = parent.ownerDocument.createElement('textarea');
		this.input.className = 'note-input';
		this.input.setAttribute('aria-label', 'Note');
		this.input.oninput = () => this.model?.setValue(this.input.value);
		parent.append(this.input);
	}
	setModel(model: DocumentTextModel, input: { readOnly?: boolean }) {
		this.clearInput();
		this.model = model;
		this.setReadOnly(!!input.readOnly);
		const update = () => {
			const text = model.getValue();
			if (this.input.value !== text) this.input.value = text;
		};
		update();
		this.subscription = model.onDidChangeContent(update);
	}
	setReadOnly(value: boolean) { this.input.readOnly = value; }
	clearInput() {
		this.subscription?.dispose();
		this.model = undefined;
		this.input.value = '';
	}
	layout() {}
	focus() { this.input.focus(); }
	getDocument() { return note(this.input.value); }
	getDocumentSelection() { return undefined; }
	getOutline() { return []; }
	clearCollaboration() {}
	setCollaborationConnection = unsupported;
	[Symbol.dispose]() { this.dispose(); }
	dispose() {
		this.isDisposed = true;
		this.clearInput();
		this.input.remove();
	}
}

export function getEditorProfile(id: string): EditorProfile {
	if (id !== 'sample.note') throw new Error('Unknown editor');
	return {
		id: 'note', editorId: id, contentType: 'text/x-note',
		create: () => ({
			widget: NoteWidget, createEmptyDocument: () => note(''),
			importText: note, exportText: value => value.text ?? '',
			codec: {
				documentType: 'note', createModel: value => new NoteModel(value.text),
				parse: note, serialize: value => value.text ?? '', toPlainText: value => value.text ?? '',
				deserialize(value) {
					if (typeof value !== 'string') throw new TypeError('Expected note text');
					return note(value);
				},
				validate(value) {
					if (value.type !== 'text' || typeof value.text !== 'string') throw new TypeError('Invalid note');
				},
				serializeTransaction: unsupported, deserializeTransaction: unsupported,
			},
		}),
	};
}
