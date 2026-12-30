import { DisposableStore, type IDisposable } from '../../../../base/common/lifecycle.js';
import type { IEditorPart } from '../../../browser/parts/editor/editorPart.js';
import type { IResourceEditorInput } from '../../../common/editor.js';
import type { IAuxiliaryWindow } from '../../auxiliaryWindow/browser/auxiliaryWindowService.js';
import type { IEditorGroup } from '../common/editorGroupsService.js';
import type { EditorIdentifier } from '../common/editorState.js';

interface EditorMoveVeto {
	readonly part: IEditorPart;
	readonly editor: EditorIdentifier;
	readonly reason: string;
}

export function getEditorMoveVeto(parts: readonly IEditorPart[], destination: (input: IResourceEditorInput) => IEditorGroup): EditorMoveVeto | undefined {
	for (const part of parts) {
		for (const group of part.groups) {
			for (const editor of group.editors) {
				const input = editor.input;
				const reason = input.canMove?.(group.id, destination(input).id);
				if (typeof reason === 'string') return { part, editor, reason };
			}
		}
	}
	return undefined;
}

interface EditorPartWindowBinding {
	shouldPrepareClose(): boolean;
	getMoveVeto(): EditorMoveVeto | undefined;
	prepareClose(): Promise<boolean>;
	onDidClose(): void;
}

/** Participate in the window's close transaction before returning editors to their owner. */
export function bindEditorPartsToWindow(window: IAuxiliaryWindow, binding: EditorPartWindowBinding): IDisposable {
	const store = new DisposableStore();
	store.add(window.onBeforeUnload(event => {
		if (!binding.shouldPrepareClose()) return;
		const veto = binding.getMoveVeto();
		if (veto) {
			event.veto(veto.reason);
			if (!veto.part.isModalEditorVisible) veto.part.activateEditorIdentifier(veto.editor);
			return;
		}
		event.join(() => binding.prepareClose());
	}));
	store.add(window.onDidClose(() => {
		store.dispose();
		binding.onDidClose();
	}));
	return store;
}
