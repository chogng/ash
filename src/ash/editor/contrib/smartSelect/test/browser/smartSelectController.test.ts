import assert from 'node:assert/strict';
import { suiteTeardown, test } from 'mocha';
import { DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { Event } from '../../../../../base/common/event.js';
import { isMacintosh } from '../../../../../base/common/platform.js';
import { Position } from '../../../../common/core/position.js';
import { Range } from '../../../../common/core/range.js';
import { Selection } from '../../../../common/core/selection.js';
import { TextModel } from '../../../../common/model/textModel.js';
import { LanguageFeaturesService } from '../../../../common/services/languageFeaturesService.js';
import { browserEnvironment } from '../../../../test/browser/testEditorDom.js';

const { registerTestCodeEditorFeatures } = await import('../../../../../../../test/fixtures/codeEditorFeatures.js');
const { createTestCodeEditor } = await import('../../../../test/browser/testCodeEditor.js');
const features = registerTestCodeEditorFeatures(['editor.contrib.smartSelect']);
suiteTeardown(() => features.dispose());

test('Smart select ignores redundant expansions in shrink history', () => {
	using resources = new DisposableStore();
	const { editor, press } = createEditor(resources, 'first\nsecond');
	const caret = Selection.fromPositions(new Position(1, 2));
	editor.setSelection(caret);

	press('ArrowRight');
	const word = new Selection(1, 1, 1, 6);
	assert.deepEqual(editor.getSelection(), word);
	press('ArrowRight');
	press('ArrowRight');
	assert.deepEqual(editor.getSelection(), new Selection(1, 1, 2, 7));

	press('ArrowLeft');
	assert.deepEqual(editor.getSelection(), word);
	press('ArrowLeft');
	assert.deepEqual(editor.getSelection(), caret);
});

test('Smart select requests syntax ranges for a caret outside a word', async () => {
	using resources = new DisposableStore();
	const { editor, languageFeatures, press } = createEditor(resources, 'prefix <one | two> suffix');
	const caret = Selection.fromPositions(new Position(1, 13));
	const scope = new Range(1, 8, 1, 19);
	let requested: readonly Position[] | undefined;
	resources.add(languageFeatures.selectionRangeProvider.register('*', {
		provideSelectionRanges(document, positions, token) {
			requested = positions;
			return [[{ range: scope }]];
		},
	}));
	editor.setSelection(caret);

	const changed = new Promise<void>(resolve => {
		Event.once(editor.onDidChangeCursorSelection)(() => resolve(), undefined, resources);
	});
	press('ArrowRight');
	await changed;

	assert.deepEqual(requested, [caret.getPosition()]);
	assert.deepEqual(editor.getSelection(), new Selection(1, 8, 1, 19));
});

test('Smart select respects the subword option and expands a subword to the full word', () => {
	using resources = new DisposableStore();
	const { editor, press } = createEditor(resources, 'let someCamelCase = 1;');
	const caret = new Position(1, 11);
	const word = new Selection(1, 5, 1, 18);
	editor.updateOptions({ smartSelect: { selectSubwords: true } });
	editor.setPosition(caret);

	press('ArrowRight');
	assert.deepEqual(editor.getSelection(), new Selection(1, 9, 1, 14));
	press('ArrowRight');
	assert.deepEqual(editor.getSelection(), word);

	editor.updateOptions({ smartSelect: { selectSubwords: false } });
	editor.setPosition(caret);
	press('ArrowRight');
	assert.deepEqual(editor.getSelection(), word);
});

function createEditor(resources: DisposableStore, text: string) {
	const { window } = browserEnvironment;
	const container = window.document.createElement('main');
	window.document.body.append(container);
	resources.add(toDisposable(() => container.remove()));
	const model = resources.add(new TextModel(text));
	const languageFeatures = resources.add(new LanguageFeaturesService());
	const editor = resources.add(createTestCodeEditor({ container, model, languageFeaturesService: languageFeatures, lineHeight: 20 }));
	editor.focus();
	const input = window.document.activeElement;
	assert.ok(input && container.contains(input));
	return {
		editor,
		languageFeatures,
		press(key: 'ArrowLeft' | 'ArrowRight'): void {
			const event = new window.KeyboardEvent('keydown', {
				key,
				ctrlKey: !isMacintosh,
				metaKey: isMacintosh,
				shiftKey: true,
				bubbles: true,
				cancelable: true,
			});
			assert.equal(input.dispatchEvent(event), false);
		},
	};
}
