import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { DeferredPromise } from '../../../../../../base/common/async.js';
import { Event } from '../../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { browserEnvironment } from '../../../../../../editor/test/browser/testEditorDom.js';
import { TestNotificationService } from '../../../../../services/notification/test/common/testNotificationService.js';
import { InlineEditInputBox, inlineRenameOptions } from '../../inlineEditInputBox.js';

suite('InlineEditInputBox', () => {
	ensureNoDisposablesAreLeakedInTestSuite();
	const { document, KeyboardEvent } = browserEnvironment.window;

	function beginEdit(store: DisposableStore, keepDraftOnBlurAfterError = false) {
		const notifications = store.add(new TestNotificationService());
		const saves: DeferredPromise<void>[] = [];
		const finished: { value: string; success: boolean; restoreFocus: boolean; }[] = [];
		const editor = store.add(new InlineEditInputBox(document.body, {
			startingValue: 'Original',
			validationMessage: () => null,
			save: () => {
				const pending = new DeferredPromise<void>();
				saves.push(pending);
				return pending.p;
			},
			onFinish: (value, success, restoreFocus) => { finished.push({ value, success, restoreFocus }); },
		}, { ...inlineRenameOptions, ariaLabel: 'Name', keepDraftOnBlurAfterError }, {
			_serviceBrand: undefined,
			contextMenuStyle: 'custom',
			onDidShowContextMenu: Event.None,
			onDidHideContextMenu: Event.None,
			showContextMenu() { },
			hideContextMenu() { },
		}, notifications));
		const input = editor.inputBox.inputElement;
		const press = (key: string, isComposing = false) => input.dispatchEvent(new KeyboardEvent('keydown', { key, isComposing, bubbles: true, cancelable: true }));
		return { editor, input, press, saves, finished, notifications };
	}

	test('ignores composition and repeated submit, then lets the user retry a failed save', async () => {
		using store = new DisposableStore();
		const { input, press, saves, finished, notifications } = beginEdit(store);
		input.value = 'Draft';
		press('Enter', true);
		assert.equal(saves.length, 0);
		press('Enter');
		assert.equal(input.readOnly, true);
		press('Enter');
		press('Escape');
		assert.equal(saves.length, 1);
		assert.equal(finished.length, 0);
		await saves[0].error(new Error('Save failed'));
		assert.deepEqual(notifications.model.getNotifications().map(item => item.message), ['Save failed']);
		assert.equal(input.readOnly, false);
		assert.equal(input.value, 'Draft');
		assert.equal(document.activeElement, input);
		input.value = 'Revised';
		press('Enter');
		await saves[1].complete();
		assert.deepEqual(finished, [{ value: 'Revised', success: true, restoreFocus: true }]);
		assert.equal(input.isConnected, false);
	});

	test('a pending save cannot finish an edit after the target changes', async () => {
		using store = new DisposableStore();
		const previous = beginEdit(store);
		previous.press('Enter');
		previous.editor.dispose();
		const current = beginEdit(store);
		await previous.saves[0].complete();
		assert.deepEqual(previous.finished, []);
		assert.equal(document.activeElement, current.input);
	});

	test('saving after focus moves leaves focus with the new target', async () => {
		using store = new DisposableStore();
		const previous = beginEdit(store);
		previous.press('Enter');
		const current = beginEdit(store);
		assert.equal(previous.finished.length, 0);
		await previous.saves[0].complete();
		assert.deepEqual(previous.finished, [{ value: 'Original', success: true, restoreFocus: false }]);
		assert.equal(document.activeElement, current.input);
	});

	test('a failed save while suspended keeps the draft until the user moves focus elsewhere', async () => {
		using store = new DisposableStore();
		const row = beginEdit(store);
		row.input.value = 'Draft';
		row.press('Enter');
		row.editor.suspend();
		assert.equal(row.input.isConnected, false);
		await row.saves[0].error(new Error('Retry'));
		assert.deepEqual(row.finished, []);
		row.editor.resume();
		assert.equal(document.activeElement, row.input);
		assert.equal(row.input.value, 'Draft');
		assert.equal(row.input.readOnly, false);

		row.press('Enter');
		row.editor.suspend();
		const next = beginEdit(store);
		assert.equal(document.activeElement, next.input);
		await row.saves[1].error(new Error('Save failed'));
		row.editor.resume();
		assert.deepEqual(row.finished, [{ value: 'Draft', success: false, restoreFocus: false }]);
		assert.equal(document.activeElement, next.input);
	});

	test('an unfocused failed rename closes unless the owner keeps the draft', async () => {
		using store = new DisposableStore();
		const row = beginEdit(store);
		row.press('Enter');
		const title = beginEdit(store, true);
		title.press('Enter');
		title.input.blur();
		await row.saves[0].error(new Error('Row failed'));
		await title.saves[0].error(new Error('Title failed'));
		assert.deepEqual(row.finished, [{ value: 'Original', success: false, restoreFocus: false }]);
		assert.deepEqual(title.finished, []);
		assert.equal(title.input.isConnected, true);
		assert.equal(title.input.readOnly, false);
	});
});
