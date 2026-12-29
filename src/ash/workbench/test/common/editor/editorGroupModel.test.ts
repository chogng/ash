import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { URI } from '../../../../base/common/uri.js';
import { EditorGroupModel } from '../../../common/editor/editorGroupModel.js';

suite('EditorGroupModel split focus', () => {
	const first = { resource: URI.file('/first') };
	const active = { resource: URI.file('/active') };
	const adjacent = { resource: URI.file('/adjacent') };
	const other = { resource: URI.file('/other') };

	test('a projection follows the configured focus order without changing the source', () => {
		const model = new EditorGroupModel();
		const inputs = [first, active, adjacent, other];
		for (const input of inputs) model.openEditor(input);
		model.setActive(first);
		model.setActive(other);
		model.setActive(active);

		assert.equal(model.getActiveEditorIn(inputs, true), active);
		assert.equal(model.getActiveEditorIn([first, adjacent, other], true), other);
		assert.equal(model.getActiveEditorIn([first, adjacent, other], false), adjacent);
		assert.equal(model.getActiveEditorIn([first, adjacent], true), first);
		assert.equal(model.getActiveEditorIn([], true), undefined);
		assert.deepEqual(model.getEditors(), inputs);
		assert.equal(model.activeEditor, active);
		assert.deepEqual(model.selectedEditors, [active]);
		assert.equal(model.closeEditor(active), other);
	});

	test('the left neighbor takes focus when the last tabs leave the group', () => {
		const model = new EditorGroupModel();
		for (const input of [first, adjacent, active]) model.openEditor(input);
		model.setActive(first);
		model.setActive(active);
		assert.equal(model.getActiveEditorIn([first, adjacent], false), adjacent);
		assert.equal(model.closeEditor(active, false), adjacent);
	});
});
