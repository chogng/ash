import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { test } from 'mocha';
import { ActionBar } from '../../../base/browser/ui/actionbar/actionbar.js';
import { Action } from '../../../base/common/actions.js';
import { DisposableStore, toDisposable } from '../../../base/common/lifecycle.js';
import { observableValue } from '../../../base/common/observable.js';
import { AccessibilityService } from '../../../platform/accessibility/browser/accessibilityService.js';
import { IAccessibilityService } from '../../../platform/accessibility/common/accessibility.js';
import { InMemoryConfigurationService } from '../../../platform/configuration/common/inMemoryConfigurationService.js';
import { ContextKeyService } from '../../../platform/contextkey/browser/contextKeyService.js';
import { InstantiationService } from '../../../platform/instantiation/common/instantiationService.js';
import { ChatChangesPillActionViewItem, EMPTY_CHAT_CHANGES_STATS } from '../../browser/chatChangesPill.js';
import { ChatPillsWidget, createChatPillButton } from '../../browser/chatPills.js';

test('Chat pills follow the toolbar runner, focus and action state without replacing their counters', () => {
	const { window } = new JSDOM('<body><main></main></body>');
	using windowLifetime = toDisposable(() => window.close());
	const root = window.document.querySelector('main')!;
	using contextKeyService = new ContextKeyService();
	using configurationService = new InMemoryConfigurationService();
	using services = new InstantiationService();
	services.registerSingleton(IAccessibilityService, () => new AccessibilityService({ root, contextKeyService, configurationService }));
	const stats = observableValue('changes', EMPTY_CHAT_CHANGES_STATS);
	const opened: unknown[] = [];
	using changes = new Action('changes', 'Session changes', '', true, context => opened.push(context));
	using next = new Action('next', 'Next');
	using bar = new ActionBar(root, {
		actions: [changes, next],
		actionViewItemProvider: (action, options) => action === changes
			? services.createInstance(ChatChangesPillActionViewItem, action, options, stats) : undefined,
	});
	const item = bar.viewItems[0];
	assert.ok(item instanceof ChatChangesPillActionViewItem);
	const button = item.buttonElement!;
	const counters = [...button.querySelectorAll('.ash-animated-counter')];
	assert.equal(counters.length, 2);
	assert.ok(item.element?.classList.contains('ash-chat-pill-item'));
	assert.ok(button.classList.contains('ash-chat-pill-button'));
	bar.focus(1);
	assert.equal(button.tabIndex, -1);
	window.document.activeElement!.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
	assert.equal(item.isFocused(), true);
	assert.equal(button.tabIndex, 0);
	stats.set({ files: 2, insertions: 11, deletions: 3 });
	changes.label = 'Branch changes';
	assert.equal(button.title, 'Branch changes: 2 files, 11 lines added, 3 lines removed');
	changes.tooltip = 'Review this branch';
	assert.equal(button.getAttribute('aria-label'), 'Branch changes: 2 files, 11 lines added, 3 lines removed');
	assert.equal(button.title, 'Review this branch');
	assert.equal(button.textContent, '2 files+11 −3');
	assert.equal(button.querySelector('.ash-changes-stats-files')?.tagName, 'SPAN');
	stats.set({ files: 1, insertions: 1, deletions: 0 });
	assert.equal(button.getAttribute('aria-label'), 'Branch changes: 1 file, 1 line added, 0 lines removed');
	assert.equal(button.title, 'Review this branch');
	assert.ok(counters.every(counter => button.contains(counter)));
	assert.equal(item.isFocused(), true);
	item.blur();
	assert.equal(button.tabIndex, -1);
	assert.equal(item.isFocused(), false);
	item.focus();
	assert.equal(item.isFocused(), true);

	const runs: string[] = [];
	using listener = bar.onWillRun(event => runs.push(event.action.id));
	bar.context = { revision: 'latest' };
	changes.checked = true;
	assert.equal(button.getAttribute('aria-pressed'), 'true');
	changes.checked = undefined;
	assert.equal(button.hasAttribute('aria-pressed'), false);
	changes.enabled = false;
	assert.equal(button.disabled, true);
	button.click();
	changes.enabled = true;
	button.click();
	assert.deepEqual(runs, ['changes']);
	assert.deepEqual(opened, [bar.context]);

	bar.pull(0);
	assert.equal(button.isConnected, false);
	assert.equal(item.buttonElement, undefined);
	const name = button.getAttribute('aria-label');
	stats.set(EMPTY_CHAT_CHANGES_STATS);
	changes.enabled = false;
	assert.equal(button.getAttribute('aria-label'), name);
	assert.equal(button.disabled, false);
});

test('Chat pills release their trigger if the counter service is missing', () => {
	const { window } = new JSDOM('<body><main class="host"></main></body>');
	using windowLifetime = toDisposable(() => window.close());
	using services = new InstantiationService();
	using action = new Action('changes', 'Changes');
	const stats = observableValue('changes', EMPTY_CHAT_CHANGES_STATS);
	using item = services.createInstance(ChatChangesPillActionViewItem, action, {}, stats);
	const host = window.document.querySelector('main')!;
	assert.throws(() => item.render(host), /Unknown service: accessibilityService/);
	assert.equal(host.childElementCount, 0);
	assert.equal(host.className, 'host');
});

test('Chat pills preserve focused entries when reordered and release them on removal', () => {
	const { window } = new JSDOM('<body><textarea></textarea><div><span></span><footer></footer></div></body>');
	using windowLifetime = toDisposable(() => window.close());
	const { document } = window;
	const composer = document.querySelector('textarea')!;
	const container = document.querySelector('div')!;
	const before = document.querySelector('footer')!;
	const disposed: string[] = [];
	type Entry = { id: string; label: string; };
	using pills = new ChatPillsWidget<Entry>(container, {
		getId: entry => entry.id,
		before,
		onRemoveFocused: () => composer.focus(),
		create: entry => {
			const resources = new DisposableStore();
			const element = document.createElement('div');
			const button = resources.add(createChatPillButton(element, { label: entry.label }));
			resources.add(toDisposable(() => {
				element.remove();
				disposed.push(entry.id);
			}));
			return Object.assign(resources, {
				element,
				update: (next: Entry) => { button.label = next.label; },
			});
		},
	});
	const a = { id: 'a', label: 'First' };
	const b = { id: 'b', label: 'Second' };
	pills.update([a, b]);
	const [first] = container.querySelectorAll('button');
	first!.focus();

	pills.update([b, { ...a, label: 'Updated' }]);
	assert.equal(document.activeElement, first);
	assert.deepEqual([...container.children].map(child => child.tagName), ['SPAN', 'DIV', 'DIV', 'FOOTER']);
	assert.deepEqual([...container.querySelectorAll('button')].map(button => button.textContent), ['Second', 'Updated']);

	pills.update([b]);
	assert.equal(document.activeElement, composer);
	assert.deepEqual(disposed, ['a']);
	assert.equal(pills.size, 1);
});
