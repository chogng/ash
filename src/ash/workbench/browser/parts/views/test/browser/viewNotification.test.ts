import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { browserEnvironment } from '../../../../../../editor/test/browser/testEditorDom.js';
import { getHoverDelegate } from '../../../../../../base/browser/ui/hover/hoverDelegate.js';
import { toDisposable } from '../../../../../../base/common/lifecycle.js';
import Severity from '../../../../../../base/common/severity.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import type { IHoverService } from '../../../../../../platform/hover/browser/hoverService.js';
import type { IOpenerService } from '../../../../../../platform/opener/common/opener.js';
import { TestNotificationService } from '../../../../../services/notification/test/common/testNotificationService.js';
import { isolatedOpener } from '../../../../../test/browser/componentFixtures/fixtureServices.js';
import { ViewNotification } from '../../viewNotification.js';

suite('ViewNotification', () => {
	ensureNoDisposablesAreLeakedInTestSuite();
	const { document, KeyboardEvent, MouseEvent } = browserEnvironment.window;
	const hoverService = getHoverDelegate() as IHoverService;

	test('actions keep mouse and keyboard events inside the view and report failures', async () => {
		const parent = document.createElement('div');
		const container = document.createElement('section');
		parent.append(container);
		document.body.append(parent);
		using cleanup = toDisposable(() => parent.remove());
		const calls: string[] = [];
		for (const type of ['mousedown', 'click', 'keydown']) parent.addEventListener(type, () => calls.push(type));
		using notifications = new TestNotificationService();
		using view = new ViewNotification(container, {
			message: 'Review <changes>', severity: Severity.Warning,
			action: { label: 'Retry', ariaLabel: 'Retry operation', run: () => { calls.push('retry'); throw new Error('Retry failed'); } },
			secondaryAction: { label: 'Show', run: () => { calls.push('show'); } },
			dismiss: { label: 'Hide', run: async () => { calls.push('hide'); throw new Error('Dismiss failed'); } },
		}, isolatedOpener, notifications, hoverService);
		assert.equal(container.querySelector('.message')!.textContent, 'Review <changes>');
		assert.equal(container.querySelector('.ash-icon-warning')!.getAttribute('aria-hidden'), 'true');
		assert.equal(view.getFocusedAction(), undefined);
		view.focusAction('primary');
		assert.equal(view.getFocusedAction(), 'primary');
		const button = container.querySelector('button')!;
		assert.equal(button.getAttribute('aria-label'), 'Retry operation');
		button.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
		button.click();
		view.focusAction('secondary');
		assert.equal(view.getFocusedAction(), 'secondary');
		const show = container.querySelector<HTMLElement>('.message-text-action')!;
		show.click();
		assert.equal(show.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })), false);
		view.focusAction('dismiss');
		assert.equal(view.getFocusedAction(), 'dismiss');
		const dismiss = container.querySelector<HTMLElement>('.dismiss-action')!;
		assert.equal(dismiss.getAttribute('aria-label'), 'Hide');
		assert.equal(dismiss.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })), false);
		await Promise.resolve();
		assert.deepEqual(calls, ['retry', 'show', 'show', 'hide']);
		assert.deepEqual(notifications.model.getNotifications().map(item => item.message).sort(), ['Dismiss failed', 'Retry failed']);
	});

	test('Markdown only opens allowed commands and exposes the plain message to assistive technology', () => {
		const container = document.createElement('section');
		const opened: unknown[] = [];
		const opener: IOpenerService = {
			...isolatedOpener,
			async open(resource, options) {
				opened.push([resource, options?.allowCommands]);
				return true;
			},
		};
		using notifications = new TestNotificationService();
		using view = new ViewNotification(container, {
			message: { value: '**Review** [Open](command:view.open) [Other](command:view.other)', isTrusted: { enabledCommands: ['view.open'] } },
			severity: Severity.Info, dismiss: { run() { } },
		}, opener, notifications, hoverService);
		assert.equal(container.getAttribute('aria-label'), 'Review Open Other');
		assert.equal(container.querySelector('.notification-actions'), null);
		assert.equal(container.querySelectorAll('a[href]').length, 1);
		const link = container.querySelector<HTMLAnchorElement>('a[href]')!;
		link.click();
		assert.deepEqual(opened, [['command:view.open', ['view.open']]]);
		view.dispose();
		assert.equal(container.hasAttribute('aria-label'), false);
		assert.equal(container.classList.contains('view-notification'), false);
		assert.equal(container.childElementCount, 0);
		link.dispatchEvent(new browserEnvironment.window.Event('click', { bubbles: true }));
		assert.equal(opened.length, 1);
	});
});
