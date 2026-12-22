import assert from 'node:assert/strict';
import { suite, suiteSetup, test } from 'mocha';
import { getWindows } from '../../../../../../../base/browser/window.js';
import { DisposableStore } from '../../../../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../../base/test/common/utils.js';
import { createCodeEditorServices } from '../../../../../../../editor/test/browser/testCodeEditor.js';
import { createTestEditorServices } from '../../../../../../test/common/testEditorServices.js';
import { ChatTextEditContentPart } from '../../../../browser/widget/chatContentParts/chatTextEditContentPart.js';
import { browserEnvironment } from '../../../../../../../editor/test/browser/testEditorDom.js';
import { bindChatDisclosure, installChatDisclosureListeners, setChatDisclosureExpanded } from '../../../../browser/widget/chatContentParts/chatDisclosure.js';
import { openAncestorDisclosures } from '../../../../browser/widget/chatFind/chatFindWidget.js';

suite('Chat disclosure', () => {
	suiteSetup(() => { getWindows(); });
	ensureNoDisposablesAreLeakedInTestSuite();
	const { document, Event } = browserEnvironment.window;

	test('click, find and native reveals share one transition and dispose with the row', () => {
		using transcript = new DisposableStore();
		using lifetime = new DisposableStore();
		const root = document.createElement('div');
		const details = document.createElement('details');
		const summary = document.createElement('summary');
		const button = document.createElement('button');
		const content = document.createElement('p');
		summary.append(button);
		details.append(summary, content);
		root.append(details);
		const changes: boolean[] = [];
		installChatDisclosureListeners(transcript, root);
		bindChatDisclosure(lifetime, details, open => {
			assert.equal(details.open, open);
			changes.push(open);
		});
		button.click();
		assert.deepEqual(changes, []);
		summary.click();
		assert.deepEqual(changes, [true]);
		details.dispatchEvent(new Event('toggle'));
		setChatDisclosureExpanded(details, true);
		assert.deepEqual(changes, [true]);
		details.open = false;
		details.dispatchEvent(new Event('toggle'));
		assert.equal(openAncestorDisclosures(root, content), true);
		assert.deepEqual(changes, [true, false, true]);
		lifetime.clear();
		setChatDisclosureExpanded(details, false);
		details.dispatchEvent(new Event('toggle'));
		assert.equal(details.open, false);
		assert.deepEqual(changes, [true, false, true]);
	});

	test('collapsing a file preview cancels its read and updates the accessible state', () => {
		using resources = new DisposableStore();
		const services = resources.add(createTestEditorServices(undefined, createCodeEditorServices(resources)));
		const row = document.createElement('div');
		const actions = document.createElement('div');
		row.append(actions);
		const reads: AbortSignal[] = [];
		resources.add(services.createInstance(ChatTextEditContentPart, actions, row, {
			id: 'file', path: 'file.ts', additions: 1, deletions: 0, review() { },
			preview: {
				revision: 1, read: async (signal: AbortSignal) => {
					reads.push(signal);
					return { beforeContent: '', afterContent: 'text' };
				}
			},
		}, () => { }));
		const button = actions.querySelector('button')!;
		const panel = row.querySelector<HTMLElement>('.ash-chat-edit-preview')!;
		assert.equal(reads.length, 0);
		button.click();
		assert.equal(button.getAttribute('aria-expanded'), 'true');
		assert.equal(panel.hidden, false);
		button.click();
		assert.equal(button.getAttribute('aria-expanded'), 'false');
		assert.equal(panel.hidden, true);
		assert.equal(reads[0].aborted, true);
	});
});
