import type { IEditorPart } from '../../../browser/parts/editor/editorPart.js';
import type { IEditorGroupView } from '../../../browser/parts/editor/editor.js';
import type { IResourceEditorInput } from '../../../common/editor.js';

export function getChatWindowEditorTransfers(parts: readonly IEditorPart[], target: (input: IResourceEditorInput) => IEditorGroupView) {
	return parts.flatMap(part => part.groups.flatMap(group => group.inputs.map(input => ({
		group, input, target: target(input),
	}))));
}
