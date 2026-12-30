import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { setup, suite, teardown, test } from 'mocha';
import { Event } from '../../../../../base/common/event.js';
import type { IDisposable } from '../../../../../base/common/lifecycle.js';
import { installEditorTestDom } from '../../../../../editor/test/browser/editorTestGlobals.js';
import { resetNlsResolver } from '../../../../../nls.js';
import { BrowserContextViewService } from '../../../../../platform/contextview/browser/contextViewService.js';
import { initializeTestLocalization } from '../../../../services/localization/test/common/localizationTestUtils.js';
import { getContextInputBudget, type ChatContextUsage } from '../../../../services/chat/common/chatService.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { ChatContextUsageWidget } from '../../browser/widgetHosts/viewPane/chatContextUsageWidget.js';

suite('Chat context budget', () => {
	let environment: JSDOM;
	let contextViews: BrowserContextViewService;
	let widget: ChatContextUsageWidget;
	let installedGlobals: IDisposable;
	let commands: { id: string; args: unknown[]; }[];

	setup(() => {
		environment = new JSDOM('<!doctype html><body></body>', { pretendToBeVisual: true });
		// jsdom does not implement scrolling used when context views restore focus.
		environment.window.HTMLElement.prototype.scrollTo = () => { };
		installedGlobals = installEditorTestDom(environment, ['Node', 'Element', 'HTMLElement', 'Event', 'KeyboardEvent']);
		initializeTestLocalization('en');
		contextViews = new BrowserContextViewService(environment.window.document.body);
		commands = [];
		const commandService: ICommandService = { _serviceBrand: undefined, onWillExecuteCommand: Event.None, onDidExecuteCommand: Event.None, executeCommand: async <T>(id: string, ...args: readonly unknown[]): Promise<T> => { commands.push({ id, args: [...args] }); return undefined as T; } };
		widget = new ChatContextUsageWidget(environment.window.document.body, 'ring', contextViews, commandService);
		// jsdom has no layout; the focus-restoration guard needs a rendered anchor.
		Object.defineProperty(widget.domNode, 'getClientRects', {
			value: () => [new environment.window.DOMRect(0, 0, 16, 16)],
		});
	});

	teardown(() => {
		widget.dispose();
		contextViews.dispose();
		resetNlsResolver();
		installedGlobals.dispose();
		environment.window.close();
	});

	const usage = (): ChatContextUsage => ({
		estimatedTokens: 450_000, contextWindow: 475_000, autoCompactAt: 450_000,
		categories: [{ category: 'conversation', tokens: 450_000 }],
	});

	for (const locale of ['en', 'zh-CN']) {
		test(`a new or cleared context hides the ring and closes details (${locale})`, () => {
			initializeTestLocalization(locale);
			assert.equal(widget.domNode.hidden, true);
			widget.update(undefined, 1_000);
			assert.equal(widget.domNode.hidden, true);
			assert.equal(widget.showDetails(), false);
			widget.update(usage());
			assert.equal(widget.domNode.hidden, false);
			assert.equal(widget.domNode.disabled, false);
			assert.equal(widget.showDetails(), true);
			widget.update(undefined);
			assert.equal(widget.domNode.hidden, true);
			assert.equal(widget.domNode.hasAttribute('title'), false);
			assert.equal(widget.showDetails(), false);
			assert.equal(environment.window.document.querySelector('.ash-chat-context-details'), null);
		});

		test(`the meter and details reach 100% at Core's compaction boundary (${locale})`, () => {
			initializeTestLocalization(locale);
			widget.update(usage());
			assert.match(widget.domNode.getAttribute('aria-label')!, /100%/u);
			assert.equal(widget.domNode.querySelector('.ash-chat-context-usage-value')?.getAttribute('stroke-dasharray'), '100 0');
			widget.domNode.click();
			const details = environment.window.document.querySelector<HTMLElement>('.ash-chat-context-details')!;
			assert.equal(details.getAttribute('aria-modal'), 'false');
			assert.equal(environment.window.document.querySelector('.ash-context-view-pointer-shield'), null);
			assert.equal(widget.domNode.getAttribute('aria-expanded'), 'true');
			assert.match(details.querySelector('.ash-chat-context-details-summary')!.textContent!, /100%/u);
			assert.equal(details.querySelector('.ash-chat-context-details-notes'), null);
			assert.equal(details.querySelector('.ash-chat-context-details-close'), null);
			assert.doesNotMatch(details.textContent!, /475,000/u);
			assert.match(details.textContent!, locale === 'en' ? /Remaining input budget0/u : /剩余输入预算0/u);
			details.dispatchEvent(new environment.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
			assert.equal(details.isConnected, false);
			assert.equal(widget.domNode.getAttribute('aria-expanded'), 'false');
			assert.equal(environment.window.document.activeElement, widget.domNode);
		});
	}

	for (const locale of ['en', 'zh-CN']) {
		test(`detailed breakdown closes the popup and opens Usage settings (${locale})`, () => {
			initializeTestLocalization(locale);
			widget.update(usage());
			widget.showDetails();
			const details = environment.window.document.querySelector<HTMLElement>('.ash-chat-context-details')!;
			const button = details.querySelector<HTMLButtonElement>('button')!;
			assert.equal(button.textContent, locale === 'en' ? 'See detailed breakdown' : '查看详细明细');
			button.click();
			assert.equal(details.isConnected, false);
			assert.equal(widget.domNode.getAttribute('aria-expanded'), 'false');
			assert.deepEqual(commands, [{ id: 'workbench.action.openManagement', args: ['chat-usage'] }]);
		});
	}

	test('a usable model window can supply a missing capacity but never overrides the input budget', () => {
		const unknown: ChatContextUsage = { estimatedTokens: 40, categories: [] };
		assert.equal(getContextInputBudget(unknown), undefined);
		widget.update(unknown);
		assert.equal(widget.domNode.hidden, true);
		assert.equal(widget.showDetails(), false);
		widget.update(unknown, 1_000);
		assert.equal(widget.domNode.hidden, false);
		assert.match(widget.domNode.getAttribute('aria-label')!, /4%/u);
		widget.update(unknown, 500);
		assert.match(widget.domNode.getAttribute('aria-label')!, /8%/u);
		widget.update({ ...unknown, contextWindow: 200, autoCompactAt: 100 }, 1_000);
		assert.match(widget.domNode.getAttribute('aria-label')!, /40%/u);
	});

	test('invalid input and capacity are hidden, while a measured zero is valid', () => {
		for (const value of [NaN, Infinity, -1]) {
			widget.update({ ...usage(), estimatedTokens: value });
			assert.equal(widget.domNode.hidden, true);
			widget.update({ estimatedTokens: 1, categories: [], contextWindow: value });
			assert.equal(widget.domNode.hidden, true);
		}
		widget.update({ estimatedTokens: 0, categories: [], contextWindow: 100 });
		assert.equal(widget.domNode.hidden, false);
		assert.equal(widget.domNode.textContent, '0%');
	});

	test('context warnings follow the unrounded percentage and reset when usage drops', () => {
		for (const [tokens, level] of [[749, 'normal'], [750, 'warning'], [899, 'warning'], [900, 'error'], [100, 'normal']] as const) {
			widget.update({ estimatedTokens: tokens, contextWindow: 1000, categories: [] });
			assert.equal(widget.domNode.classList.contains('warning'), level === 'warning');
			assert.equal(widget.domNode.classList.contains('error'), level === 'error');
		}
	});
});
