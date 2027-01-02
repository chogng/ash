import type { IDelayedHoverOptions } from '../../browser/ui/hover/hover.js';
import { HoverPosition } from '../../browser/ui/hover/hoverWidget.js';
import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { expect } from '@playwright/test';
import { useBrowserTests } from '../../../../../test/unit/browser/context.js';
import { JSDOM } from 'jsdom';
import type { IContextMenuDelegate, IContextMenuProvider } from '../../browser/contextmenu.js';
import { setHoverDelegate, type IManagedHover } from '../../browser/ui/hover/hoverDelegate.js';
import { ToolBar } from '../../browser/ui/toolbar/toolbar.js';
import { DropdownMenu } from '../../browser/ui/dropdown/dropdown.js';
import { DropdownMenuActionViewItem } from '../../browser/ui/dropdown/dropdownMenuActionViewItem.js';
import { DeferredPromise } from '../../common/async.js';
import type { CancellationToken } from '../../common/cancellation.js';
import { resetNlsResolver, setNlsMessages } from '../../../nls.js';
import type { IAction } from '../../common/actions.js';
import { ActionRunner, Separator, SubmenuAction } from '../../common/actions.js';
import { AnchorPosition } from '../../common/layout.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../common/utils.js';

ensureNoDisposablesAreLeakedInTestSuite();

test('dropdown menu shortcuts open the menu while vertical arrows stay with the toolbar', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		const provider = new TestContextMenuProvider();
		using toolbar = new ToolBar(dom.window.document.body, { contextMenuProvider: provider, orientation: 'vertical' });
		toolbar.setActions([new SubmenuAction('tools', 'Tools', [action('rename')])]);
		const button = toolbar.getActionAnchor('tools')!;
		const press = (key: string, shiftKey = false) => button.dispatchEvent(new dom.window.KeyboardEvent('keydown', {
			key, shiftKey, bubbles: true, cancelable: true,
		}));
		press('ArrowDown');
		press('F10');
		assert.equal(button.getAttribute('aria-expanded'), 'false');
		for (const key of ['ContextMenu', 'F10']) {
			assert.equal(press(key, key === 'F10'), false);
			assert.equal(provider.lastOptions?.getActions()[0]?.id, 'rename');
			assert.equal(provider.lastOptions?.autoSelectItem, true);
			assert.equal(button.getAttribute('aria-expanded'), 'true');
			provider.lastOptions?.onHide?.(true);
			assert.equal(button.getAttribute('aria-expanded'), 'false');
		}
	} finally { dom.window.close(); }
});

test('command buttons keep primary activation and open their dropdown with the menu shortcut', () => {
	const dom = new JSDOM('<!doctype html><body><button></button></body>');
	try {
		const button = dom.window.document.querySelector('button')!;
		const provider = new TestContextMenuProvider();
		using menu = new DropdownMenu(button, [action('settings')], provider, undefined, 'command');
		button.click();
		button.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowDown' }));
		assert.equal(provider.lastOptions, undefined);
		button.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ContextMenu' }));
		assert.equal(button.getAttribute('aria-expanded'), 'true');
	} finally { dom.window.close(); }
});

test('only an opt-in dropdown runs the first displayed action on a second click', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		for (const defaultAction of [false, true]) {
			const provider = new TestContextMenuProvider();
			const host = dom.window.document.createElement('div');
			dom.window.document.body.append(host);
			const calls: unknown[] = [];
			const first = { ...action('first'), run: (context: unknown) => calls.push(context) };
			using item = new DropdownMenuActionViewItem(action('add'), [first, action('second')], provider, {
				defaultAction, actionContext: { groupId: 5 },
			});
			item.render(host);
			const trigger = host.querySelector('button')!;
			const click = () => trigger.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, detail: 1 }));
			click();
			assert.equal(provider.lastOptions?.autoSelectItem, defaultAction);
			const token = provider.lastOptions?.cancellationToken;
			click();
			assert.equal(token?.isCancellationRequested, true);
			assert.deepEqual(calls, defaultAction ? [{ groupId: 5 }] : []);
			provider.lastOptions?.onHide?.(true);
			host.remove();
		}
	} finally { dom.window.close(); }
});

test('a second click cancels pending dropdown actions without disturbing a later menu', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		const provider = new TestContextMenuProvider();
		const pending = new DeferredPromise<IAction[]>();
		let first: CancellationToken | undefined;
		using item = new DropdownMenuActionViewItem(action('more'), token => {
			if (first) return [action('current')];
			first = token;
			return pending.p;
		}, provider);
		item.render(dom.window.document.body);
		const button = dom.window.document.querySelector('button')!;
		button.click();
		button.click();
		assert.equal(first?.isCancellationRequested, true);
		assert.equal(button.getAttribute('aria-expanded'), 'false');
		button.click();
		await pending.complete([action('stale')]);
		assert.equal(provider.lastOptions?.getActions()[0]?.id, 'current');
		assert.equal(button.getAttribute('aria-expanded'), 'true');
		provider.lastOptions?.onHide?.(true);
	} finally { dom.window.close(); }
});

test('ToolBar shares a borrowed runner while an open menu retains its captured context', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		const provider = new TestContextMenuProvider();
		using runner = new ActionRunner();
		const calls: unknown[] = [];
		const operation = { ...action('operation'), run(context: unknown) { calls.push(context); } };
		using toolbar = new ToolBar(dom.window.document.body, { contextMenuProvider: provider, actionRunner: runner });
		toolbar.context = 'first';
		toolbar.setActions([operation], [operation]);
		toolbar.element.querySelector<HTMLButtonElement>('[data-action-id="operation"] button')!.click();
		using listener = toolbar.onDidChangeDropdownVisibility(visible => {
			if (visible) toolbar.context = 'changed during opening';
		});
		toolbar.element.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!.click();
		toolbar.context = 'second';
		const menu = provider.lastOptions!;
		assert.equal(menu.actionRunner, runner);
		await menu.actionRunner!.run(menu.getActions()[0]!, menu.getActionsContext?.());
		assert.deepEqual(calls, ['first', 'first']);
		menu.onHide?.(false);
		toolbar.dispose();
		await runner.run(operation, 'after disposal');
		assert.deepEqual(calls, ['first', 'first', 'after disposal'], 'The supplied runner remains owned by its caller');
	} finally { dom.window.close(); }
});

test('ToolBar preserves focusability across action replacement and reports its rendered actions', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		using toolbar = new ToolBar(dom.window.document.body, { contextMenuProvider: new TestContextMenuProvider() });
		toolbar.setFocusable(false);
		toolbar.setActions([action('first'), action('second')]);
		assert.deepEqual([...toolbar.element.querySelectorAll('button')].map(button => button.tabIndex), [-1, -1]);
		toolbar.focus(1);
		const focused = dom.window.document.activeElement as HTMLElement;
		assert.equal(toolbar.getItemAction(focused)?.id, 'second');
		toolbar.setActions([action('first'), action('second'), action('third')]);
		assert.deepEqual([...toolbar.element.querySelectorAll('button')].map(button => button.tabIndex), [-1, -1, -1]);
		toolbar.setFocusable(true);
		assert.equal(dom.window.document.activeElement?.getAttribute('tabindex'), '0');
		assert.equal(toolbar.getItemsLength(), 3);
	} finally { dom.window.close(); }
});

test('ToolBar updates presentation classes independently of action identity and separator placement', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		const first = action('first');
		const second = action('second');
		let compact = true;
		using toolbar = new ToolBar(dom.window.document.body, {
			contextMenuProvider: new TestContextMenuProvider(),
			getActionClassName: item => item === first && compact ? 'compact' : undefined,
			getSeparatorClassName: next => next === second ? 'before-second' : undefined,
		});
		const separator = new Separator();
		toolbar.setActions([first, separator, second]);
		const slot = toolbar.getItemElement(0)!;
		assert.ok(slot.classList.contains('compact'));
		assert.ok(toolbar.getItemElement(1)!.classList.contains('before-second'));
		compact = false;
		toolbar.setActions([second, separator, first]);
		assert.equal(toolbar.getItemElement(2), slot);
		assert.equal(slot.dataset.actionId, first.id);
		assert.ok(!slot.classList.contains('compact'));
		assert.ok(!toolbar.getItemElement(1)!.classList.contains('before-second'));
	} finally { dom.window.close(); }
});

test('ToolBar reports menu visibility once per presentation and drops removed item listeners', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		const provider = new TestContextMenuProvider();
		using toolbar = new ToolBar(dom.window.document.body, { contextMenuProvider: provider });
		const visibility: boolean[] = [];
		using listener = toolbar.onDidChangeDropdownVisibility(value => visibility.push(value));
		toolbar.setActions([], [action('secondary')]);
		toolbar.element.querySelector('button')!.click();
		const menu = provider.lastOptions!;
		assert.equal(toolbar.element.classList.contains('ash-toolbar-menu-visible'), true);
		toolbar.setActions([action('replacement')]);
		assert.deepEqual(visibility, [true]);
		menu.onHide?.(true);
		await Promise.resolve();
		assert.deepEqual(visibility, [true, false]);
		assert.equal(toolbar.element.classList.contains('ash-toolbar-menu-visible'), false);
		assert.equal(toolbar.getItemAction(0)?.id, 'replacement');
		menu.onHide?.(true);
		assert.deepEqual(visibility, [true, false]);
	} finally { dom.window.close(); }
});

test('ToolBar repeated actions keep DOM and Tab stops unchanged while enabled-state changes still move the stop', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		using toolbar = new ToolBar(dom.window.document.body, { contextMenuProvider: new TestContextMenuProvider() });
		let enabled = true;
		const primary = { ...action('primary'), get enabled() { return enabled; } };
		const secondary = action('secondary');
		toolbar.setActions([primary], [secondary]);
		const first = toolbar.element.querySelector<HTMLButtonElement>('[data-action-id="primary"] button')!;
		const more = toolbar.element.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!;
		first.focus();
		const observer = new dom.window.MutationObserver(() => { });
		observer.observe(toolbar.element, { subtree: true, childList: true, attributes: true });
		try {
			for (let iteration = 0; iteration < 20; iteration++) toolbar.setActions([primary], [secondary]);
			assert.equal(observer.takeRecords().length, 0, 'identical action updates must not mutate the toolbar');
			assert.equal(dom.window.document.activeElement, first);
			enabled = false;
			toolbar.setActions([primary], [secondary]);
			assert.equal(first.tabIndex, -1);
			assert.equal(more.tabIndex, 0);
			toolbar.setActions([primary, action('added')], [secondary]);
			assert.equal(toolbar.element.querySelector('[data-action-id="primary"] button'), first);
			assert.equal(toolbar.element.querySelector('[aria-haspopup="menu"]'), more);
			assert.equal(toolbar.element.querySelector<HTMLButtonElement>('[data-action-id="added"] button')!.tabIndex, -1);
		} finally { observer.disconnect(); }
	} finally { dom.window.close(); }
});

test('ToolBar renders primary actions and trails More Actions', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const contextMenuProvider = new TestContextMenuProvider();
	const toolbar = new ToolBar(dom.window.document.body, {
		contextMenuProvider,
		ariaLabel: 'Test actions',
	});
	toolbar.setActions(
		[action('primary')],
		[action('secondary')],
	);
	dom.window.document.body.append(toolbar.element);

	const buttons = toolbar.element.querySelectorAll('button');
	assert.equal(toolbar.element.getAttribute('role'), 'toolbar');
	assert.equal(toolbar.element.getAttribute('aria-label'), 'Test actions');
	assert.equal(toolbar.element.classList.contains('ash-toolbar-default'), true);
	assert.equal(buttons.length, 2);
	assert.equal(buttons[0]?.textContent, 'primary');
	assert.equal(buttons[0]?.getAttribute('aria-label'), 'primary');
	assert.equal(buttons[1]?.title, 'More Actions');
	try {
		setNlsMessages('zh-CN', { ash: { 'toolbar.moreActions': '更多操作' } });
		assert.equal(buttons[1]?.getAttribute('aria-label'), '更多操作');
		assert.equal(buttons[1]?.title, '更多操作');
		setNlsMessages('en', {});
		assert.equal(buttons[1]?.title, 'More Actions');
	} finally {
		resetNlsResolver();
	}
	assert.equal(buttons[1]?.getAttribute('aria-haspopup'), 'menu');
	assert.equal(toolbar.element.textContent?.includes('secondary'), false);

	buttons[1]?.click();
	assert.deepEqual(
		contextMenuProvider.lastOptions?.getActions().map(({ id }) => id),
		['secondary'],
	);
	assert.equal(buttons[1]?.getAttribute('aria-expanded'), 'true');
	assert.equal(buttons[1]?.classList.contains('active'), true);
	contextMenuProvider.lastOptions?.onHide?.(false);
	assert.equal(buttons[1]?.getAttribute('aria-expanded'), 'false');
	assert.equal(buttons[1]?.classList.contains('active'), false);

	toolbar.dispose();
	dom.window.close();
});

test('More resolves document commands on open and drops the button when the last command disappears', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const contextMenuProvider = new TestContextMenuProvider();
	let pinned = false;
	let available = true;
	using toolbar = new ToolBar(dom.window.document.body, {
		contextMenuProvider,
		getAdditionalSecondaryActions: () => available ? [action(pinned ? 'unpin' : 'pin')] : [],
	});
	toolbar.setActions([]);
	const more = toolbar.getOverflowAnchor()!;
	pinned = true;
	more.click();
	assert.deepEqual(contextMenuProvider.lastOptions?.getActions().map(item => item.id), ['unpin']);
	contextMenuProvider.lastOptions?.onHide?.(false);
	available = false;
	toolbar.setActions([]);
	assert.equal(toolbar.getOverflowAnchor(), undefined);
	dom.window.close();
});

test('ToolBar exposes component-owned foreground presentations', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const toolbar = new ToolBar(dom.window.document.body, {
		contextMenuProvider: new TestContextMenuProvider(),
		presentation: 'inherit-foreground',
	});

	assert.equal(toolbar.element.classList.contains('ash-toolbar-inherit-foreground'), true);

	toolbar.dispose();
	dom.window.close();
});

test('ToolBar cancels only its open menu and waits for the provider to finish closing', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		const contextMenuProvider = new TestContextMenuProvider();
		using toolbar = new ToolBar(dom.window.document.body, { contextMenuProvider });
		toolbar.setActions([], [action('secondary')]);
		const trigger = toolbar.element.querySelector('button')!;
		trigger.click();
		const first = contextMenuProvider.lastOptions!;
		assert.equal(first.cancellationToken?.isCancellationRequested, false);

		trigger.click();
		assert.equal(first.cancellationToken?.isCancellationRequested, true);
		assert.equal(trigger.getAttribute('aria-expanded'), 'true');
		trigger.click();
		assert.equal(contextMenuProvider.lastOptions, first);
		first.onHide?.(true);
		assert.equal(trigger.getAttribute('aria-expanded'), 'false');
		assert.equal(trigger.classList.contains('active'), false);

		trigger.click();
		const second = contextMenuProvider.lastOptions!;
		assert.notEqual(second, first);
		assert.equal(second.cancellationToken?.isCancellationRequested, false);
		// A delayed notification from the previous presentation cannot collapse its successor.
		first.onHide?.(true);
		assert.equal(trigger.getAttribute('aria-expanded'), 'true');
		toolbar.dispose();
		assert.equal(second.cancellationToken?.isCancellationRequested, true);
		second.onHide?.(true);
	} finally {
		dom.window.close();
	}
});

test('ToolBar highlights checked actions only when requested', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const toolbar = new ToolBar(dom.window.document.body, {
		contextMenuProvider: new TestContextMenuProvider(),
		highlightToggledItems: true,
	});
	toolbar.setActions([{ ...action('checked'), checked: true }]);

	const button = toolbar.element.querySelector('button');
	assert.equal(toolbar.element.classList.contains('highlight-toggled'), true);
	assert.equal(button?.classList.contains('checked'), true);
	assert.equal(button?.getAttribute('aria-pressed'), 'true');

	toolbar.dispose();
	dom.window.close();
});

test('ToolBar applies its hover anchor position to primary and More Actions items', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const setups: Pick<IDelayedHoverOptions, 'position'>[] = [];
	using delegateRegistration = setHoverDelegate({
		setupHover(options) {
			setups.push({ position: { hoverPosition: options.anchorPosition === AnchorPosition.Below ? HoverPosition.BELOW : HoverPosition.ABOVE } });
			return managedHover();
		},
		setupDelayedHover(target, options, lifecycleOptions) {
			setups.push({ ...(typeof options === 'function' ? options() : options), ...lifecycleOptions });
			target.removeAttribute('title');
			return managedHover();
		},
	});
	using toolbar = new ToolBar(dom.window.document.body, {
		contextMenuProvider: new TestContextMenuProvider(),
		hoverAnchorPosition: AnchorPosition.Below,
	});
	toolbar.setActions([action('primary')], [action('secondary')]);

	assert.deepEqual(setups.map(({ position }) => position?.hoverPosition), [HoverPosition.BELOW, HoverPosition.BELOW]);

	dom.window.close();
});

test('ToolBar omits More Actions when secondary actions are empty', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const toolbar = new ToolBar(dom.window.document.body, {
		contextMenuProvider: new TestContextMenuProvider(),
	});
	toolbar.setActions(
		[new Separator(), action('primary'), new Separator()],
		[new Separator()],
	);

	const buttons = toolbar.element.querySelectorAll('button');
	assert.equal(buttons.length, 1);
	assert.equal(buttons[0]?.textContent, 'primary');

	toolbar.dispose();
	dom.window.close();
});

test('ToolBar can place More Actions before a named primary action', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const toolbar = new ToolBar(dom.window.document.body, {
		contextMenuProvider: new TestContextMenuProvider(),
		moreActionsPlacement: { beforeActionId: 'maximize' },
	});
	toolbar.setActions(
		[action('kill'), action('maximize'), action('close')],
		[action('clear')],
		[action('account'), action('manage')],
	);

	assert.deepEqual(
		[...toolbar.element.querySelectorAll<HTMLElement>('[data-action-id]')]
			.map((item) => item.dataset.actionId),
		['kill', 'ash.toolbar.moreActions', 'maximize', 'close', 'account', 'manage'],
	);

	toolbar.dispose();
	dom.window.close();
});

test('ToolBar waits for pointer activation to finish before measuring replacement actions', async () => {
	const dom = new JSDOM('<!doctype html><body></body>', { pretendToBeVisual: true });
	try {
		const { window } = dom;
		window.HTMLElement.prototype.getBoundingClientRect = () => ({ width: 24 }) as DOMRect;
		using toolbar = new ToolBar(window.document.body, {
			contextMenuProvider: new TestContextMenuProvider(),
			responsiveBehavior: { enabled: true, getAvailableWidth: () => 48 },
		});
		const last = action('last');
		toolbar.setActions([action('first'), last]);
		const button = toolbar.element.querySelector<HTMLButtonElement>('[data-action-id="last"] button')!;
		button.focus();
		const down = new window.MouseEvent('pointerdown', { bubbles: true, button: 0 });
		Object.defineProperty(down, 'isPrimary', { value: true });
		button.dispatchEvent(down);
		toolbar.setActions([action('first'), action('inserted'), last]);
		assert.ok(button.isConnected);
		button.click();
		await Promise.resolve();
		await new Promise<void>(resolve => window.requestAnimationFrame(() => resolve()));
		assert.equal(toolbar.getItemsLength(), 2);
		assert.equal(toolbar.element.querySelectorAll('.ash-toolbar-more-actions').length, 1);
		assert.equal(window.document.activeElement, toolbar.element.querySelector('.ash-toolbar-more-actions button'));
	} finally {
		dom.window.close();
	}
});

test('Fixed-width actions reuse the measured split and refresh hidden commands until a resize', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		const provider = new TestContextMenuProvider();
		let width = 55, measures = 0;
		using toolbar = new ToolBar(dom.window.document.body, {
			contextMenuProvider: provider,
			responsiveBehavior: { enabled: true, stableActionWidths: true, getAvailableWidth: () => width },
		});
		dom.window.HTMLElement.prototype.getBoundingClientRect = () => { measures++; return { width: 25 } as DOMRect; };
		const actions = () => ['one', 'two', 'three'].map(action);
		toolbar.setActions(actions());
		assert.ok(measures > 0);
		const updated = actions();
		measures = 0;
		toolbar.setActions(updated);
		assert.equal(measures, 0);
		assert.equal(toolbar.getItemAction(0), updated[0]);
		toolbar.element.querySelector<HTMLButtonElement>('.ash-toolbar-more-actions button')!.click();
		assert.equal(provider.lastOptions!.getActions()[0], updated[1]);
		provider.lastOptions!.onHide?.(true);
		width = 180;
		toolbar.relayout();
		assert.ok(measures > 0);
		assert.equal(toolbar.getItemsLength(), 3);
		measures = 0;
		toolbar.setActions([...updated, action('new')]);
		assert.ok(measures > 0);
	} finally {
		dom.window.close();
	}
});

test('ToolBar measures inline actions without inserting a temporary More Actions button', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		let width = 100;
		using toolbar = new ToolBar(dom.window.document.body, {
			contextMenuProvider: new TestContextMenuProvider(),
			responsiveBehavior: { enabled: true, getAvailableWidth: () => width },
		});
		dom.window.HTMLElement.prototype.getBoundingClientRect = () => ({ width: 25 } as DOMRect);
		toolbar.setActions(['one', 'two', 'three'].map(action), [], [action('last')]);
		const observer = new dom.window.MutationObserver(() => { });
		observer.observe(toolbar.element, { childList: true });
		toolbar.relayout();
		assert.equal(observer.takeRecords().length, 0);
		width = 75;
		toolbar.relayout();
		assert.ok(observer.takeRecords().length > 0);
		assert.deepEqual([...toolbar.element.children].map(item => (item as HTMLElement).dataset.actionId), ['one', 'ash.toolbar.moreActions', 'last']);
		width = 100;
		toolbar.relayout();
		assert.equal(toolbar.getItemsLength(), 4);
		observer.takeRecords();
		toolbar.relayout();
		assert.equal(observer.takeRecords().length, 0);
		observer.disconnect();
	} finally {
		dom.window.close();
	}
});

test('ToolBar folds measured action widths into More Actions and restores their order and focus', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		const provider = new TestContextMenuProvider();
		let width = 240;
		using toolbar = new ToolBar(dom.window.document.body, {
			contextMenuProvider: provider,
			responsiveBehavior: { enabled: true, getAvailableWidth: () => width },
		});
		toolbar.element.style.columnGap = '4px';
		dom.window.HTMLElement.prototype.getBoundingClientRect = function () {
			return { width: this.dataset.actionId === 'filter' ? 70 : 22 } as DOMRect;
		};
		const operations = ['filter', 'pull', 'push', 'refresh'].map(action);
		const view = action('view');
		toolbar.setActions(operations, [view]);
		const filter = toolbar.element.querySelector('[data-action-id="filter"]');
		toolbar.element.querySelector<HTMLButtonElement>('[data-action-id="refresh"] button')!.focus();
		width = 110;
		toolbar.relayout();
		assert.deepEqual([...toolbar.element.children].map(item => (item as HTMLElement).dataset.actionId), ['filter', 'ash.toolbar.moreActions']);
		const more = toolbar.element.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!;
		assert.equal(dom.window.document.activeElement, more);
		more.click();
		assert.deepEqual(provider.lastOptions!.getActions().map(item => item.id), ['pull', 'push', 'refresh', Separator.ID, 'view']);
		provider.lastOptions!.onHide?.(true);
		width = 240;
		toolbar.relayout();
		assert.deepEqual([...toolbar.element.children].map(item => (item as HTMLElement).dataset.actionId), ['filter', 'pull', 'push', 'refresh', 'ash.toolbar.moreActions']);
		assert.equal(toolbar.element.querySelector('[data-action-id="filter"]'), filter);
	} finally { dom.window.close(); }
});

test('ToolBar retains priority actions and preserves menu order, groups and trailing controls', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		const provider = new TestContextMenuProvider();
		let width = 80;
		using toolbar = new ToolBar(dom.window.document.body, {
			contextMenuProvider: provider,
			responsiveBehavior: {
				enabled: true, getAvailableWidth: () => width,
				overflowsLast: item => item.id === 'select' || item.id === 'shape',
				getOverflowAction: item => item.id === 'shape' ? action('shapes') : item,
			},
		});
		dom.window.HTMLElement.prototype.getBoundingClientRect = () => ({ width: 20 }) as DOMRect;
		toolbar.setActions([action('export'), new Separator(), action('select'), action('shape'), new Separator(), action('mode')], [action('settings')], [action('pinned')]);
		const inline = () => [...toolbar.element.children].map(item => (item as HTMLElement).dataset.actionId);
		const menu = () => {
			toolbar.element.querySelector<HTMLButtonElement>('.ash-toolbar-more-actions button')!.click();
			const ids = provider.lastOptions!.getActions().map(item => item.id);
			provider.lastOptions!.onHide?.(true);
			return ids;
		};
		assert.deepEqual(inline(), ['select', 'shape', 'ash.toolbar.moreActions', 'pinned']);
		assert.deepEqual(menu(), ['export', Separator.ID, 'mode', Separator.ID, 'settings']);
		width = 60;
		toolbar.relayout();
		assert.deepEqual(inline(), ['select', 'ash.toolbar.moreActions', 'pinned']);
		assert.deepEqual(menu(), ['export', Separator.ID, 'shapes', Separator.ID, 'mode', Separator.ID, 'settings']);
		// Keep the duplicate's permanent position and drop the separator left by its button.
		toolbar.setActions([action('export'), new Separator(), action('mode')], [action('settings'), action('mode')], [action('pinned')]);
		width = 40;
		toolbar.relayout();
		assert.deepEqual(menu(), ['export', Separator.ID, 'settings', 'mode']);
	} finally { dom.window.close(); }
});

test('ToolBar reserves a menu trigger even without secondary actions and invokes the original overflow action', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		const provider = new TestContextMenuProvider();
		let width = 22;
		using toolbar = new ToolBar(dom.window.document.body, {
			contextMenuProvider: provider,
			responsiveBehavior: { enabled: true, getAvailableWidth: () => width },
		});
		dom.window.HTMLElement.prototype.getBoundingClientRect = () => ({ width: 22 }) as DOMRect;
		toolbar.element.style.columnGap = '4px';
		let calls = 0;
		const first = { ...action('first'), run() { calls++; } };
		const disabled = { ...action('disabled'), enabled: false };
		toolbar.setActions([first, disabled]);
		toolbar.relayout();
		assert.equal(toolbar.element.children.length, 1);
		toolbar.element.querySelector<HTMLButtonElement>('button')!.click();
		const menuActions = provider.lastOptions!.getActions();
		assert.deepEqual(menuActions, [first, disabled]);
		await menuActions[0]!.run();
		assert.equal(calls, 1);
		provider.lastOptions!.onHide?.(true);
		await Promise.resolve();
		width = 48;
		toolbar.relayout();
		assert.deepEqual([...toolbar.element.children].map(item => (item as HTMLElement).dataset.actionId), ['first', 'disabled']);
		assert.equal(toolbar.element.querySelector('[aria-haspopup="menu"]'), null);
	} finally { dom.window.close(); }
});

test('a plain submenu opens in ToolBar and keeps an overflow anchor until restored', () => {
	const dom = new JSDOM('<body></body>');
	try {
		let width = 80;
		const provider = new TestContextMenuProvider();
		const child = action('child');
		const submenu = new SubmenuAction('group', 'Group', [child]);
		let anchor: (() => HTMLElement | undefined) | undefined;
		dom.window.HTMLElement.prototype.getBoundingClientRect = () => ({ width: 24 }) as DOMRect;
		using toolbar = new ToolBar(dom.window.document.body, {
			contextMenuProvider: provider,
			responsiveBehavior: {
				enabled: true, getAvailableWidth: () => width,
				getOverflowAction(item, getAnchor) { anchor = getAnchor; return item; },
			},
		});
		assert.ok(toolbar.isEmpty());
		toolbar.setActions([action('first'), submenu]);
		assert.equal(toolbar.getItemsWidth(), 48);
		assert.equal(toolbar.getItemWidth(1), 24);
		assert.equal(toolbar.getItemViewItem(1)?.action, submenu);
		const trigger = toolbar.getItemElement(1)!.querySelector('button')!;
		assert.equal(trigger.getAttribute('aria-haspopup'), 'menu');
		trigger.click();
		assert.deepEqual(provider.lastOptions!.getActions(), [child]);
		provider.lastOptions!.onHide?.(true);
		width = 24;
		toolbar.relayout();
		assert.ok(toolbar.hasOverflow());
		assert.ok(toolbar.hasPrimaryAction('group'));
		assert.ok(toolbar.hasPrimaryOrSubmenuAction('child'));
		assert.equal(toolbar.hasPrimaryAction('child'), false);
		assert.equal(anchor!(), toolbar.element.querySelector('.ash-toolbar-more-actions button'));
		assert.equal(toolbar.getActionAnchor('group'), anchor!());
		width = 80;
		toolbar.relayout();
		assert.equal(toolbar.hasOverflow(), false);
		assert.equal(anchor!(), undefined);
		assert.equal(toolbar.getActionAnchor('group'), toolbar.getItemElement(1)!.querySelector('button'));
	} finally { dom.window.close(); }
});

test('refreshing overflowed actions keeps focus on More while the same controls still fit', () => {
	const dom = new JSDOM('<body></body>');
	try {
		dom.window.HTMLElement.prototype.getBoundingClientRect = () => ({ width: 24 }) as DOMRect;
		using toolbar = new ToolBar(dom.window.document.body, {
			contextMenuProvider: new TestContextMenuProvider(),
			responsiveBehavior: { enabled: true, getAvailableWidth: () => 48 },
		});
		toolbar.setActions(['one', 'two', 'three'].map(action));
		const more = toolbar.getOverflowAnchor()!;
		more.focus();
		assert.equal(dom.window.document.activeElement, more);
		toolbar.setActions(['one', 'two', 'four'].map(action));
		assert.equal(toolbar.getOverflowAnchor(), more);
		assert.equal(dom.window.document.activeElement, more);
	} finally { dom.window.close(); }
});

test('pressing More keeps its original menu snapshot when actions change before click', async () => {
	const dom = new JSDOM('<body></body>');
	try {
		const provider = new TestContextMenuProvider();
		using toolbar = new ToolBar(dom.window.document.body, { contextMenuProvider: provider });
		toolbar.setActions([action('original')], [action('before')]);
		const more = toolbar.getOverflowAnchor()!;
		more.dispatchEvent(new dom.window.PointerEvent('pointerdown', { bubbles: true, button: 0, isPrimary: true }));
		toolbar.setActions([action('replacement')], [action('after')]);
		more.click();
		assert.equal(toolbar.getItemAction(0)?.id, 'original');
		assert.equal(provider.lastOptions!.getActions()[0].id, 'before');
		provider.lastOptions!.onHide?.(true);
		await Promise.resolve();
		assert.equal(toolbar.getItemAction(0)?.id, 'replacement');
		toolbar.getOverflowAnchor()!.click();
		assert.equal(provider.lastOptions!.getActions()[0].id, 'after');
		provider.lastOptions!.onHide?.(true);
	} finally { dom.window.close(); }
});

test('start overflow respects per-item minima, the compact gate and an unreserved minimum', () => {
	const dom = new JSDOM('<body></body>');
	try {
		let width = 90;
		let compact = false;
		const provider = new TestContextMenuProvider();
		dom.window.HTMLElement.prototype.getBoundingClientRect = function () {
			return { width: this.dataset.actionId === 'ash.toolbar.moreActions' ? 20 : 65 } as DOMRect;
		};
		using toolbar = new ToolBar(dom.window.document.body, {
			contextMenuProvider: provider,
			responsiveBehavior: {
				enabled: true, kind: 'all', overflowFrom: 'start', allowOverflow: () => compact,
				minItems: 1, reserveMinWidth: false, getAvailableWidth: () => width,
				getActionMinWidth: item => item.id === 'keep' ? 30 : 20,
			},
		});
		const ids = () => Array.from({ length: toolbar.getItemsLength() }, (_, i) => toolbar.getItemAction(i)?.id);
		toolbar.setActions(['one', 'two', 'three', 'keep'].map(action));
		assert.equal(toolbar.hasOverflow(), false);
		width = 70;
		toolbar.relayout();
		assert.equal(toolbar.hasOverflow(), false);
		compact = true;
		toolbar.relayout();
		assert.deepEqual(ids(), ['three', 'keep', 'ash.toolbar.moreActions']);
		toolbar.getOverflowAnchor()!.click();
		assert.deepEqual(provider.lastOptions!.getActions().map(item => item.id), ['one', 'two']);
		provider.lastOptions!.onHide?.(true);
		width = 49;
		toolbar.relayout();
		assert.deepEqual(ids(), ['ash.toolbar.moreActions']);
		width = 50;
		toolbar.relayout();
		assert.deepEqual(ids(), ['keep', 'ash.toolbar.moreActions']);
		width = 90;
		toolbar.relayout();
		assert.deepEqual(ids(), ['one', 'two', 'three', 'keep']);
	} finally { dom.window.close(); }
});

test('only the last primary shrinks and reserved width is released on disposal', () => {
	const dom = new JSDOM('<body style="min-width: 9px"></body>');
	try {
		let width = 80;
		const host = dom.window.document.body;
		dom.window.HTMLElement.prototype.getBoundingClientRect = function () {
			return { width: this.dataset.actionId === 'ash.toolbar.moreActions' ? 20 : 60 } as DOMRect;
		};
		using toolbar = new ToolBar(host, {
			contextMenuProvider: new TestContextMenuProvider(),
			responsiveBehavior: { enabled: true, kind: 'last', minItems: 1, getAvailableWidth: () => width },
		});
		toolbar.setActions([action('one'), action('two')]);
		assert.equal(toolbar.hasOverflow(), false);
		assert.equal(toolbar.getItemElement(0)!.classList.contains('ash-toolbar-shrinkable'), false);
		assert.equal(toolbar.getItemElement(1)!.classList.contains('ash-toolbar-shrinkable'), true);
		width = 15;
		toolbar.relayout();
		assert.equal(toolbar.hasOverflow(), true);
		assert.equal(toolbar.getItemAction(0)?.id, 'one');
		assert.equal(host.style.minWidth, '40px');
		assert.equal(toolbar.getItemElement(0)!.classList.contains('ash-toolbar-shrinkable'), true);
		toolbar.dispose();
		assert.equal(host.style.minWidth, '9px');
	} finally { dom.window.close(); }
});

test('style-hidden actions consume no gap and More replaces an adjacent separator at the exact boundary', () => {
	const dom = new JSDOM('<body></body>');
	try {
		let width = 68;
		const host = dom.window.document.body;
		host.innerHTML = '<style>[data-action-id="invisible"] { display: none; }</style>';
		dom.window.HTMLElement.prototype.getBoundingClientRect = function () {
			return { width: this.dataset.actionId === 'invisible' ? 0 : 20 } as DOMRect;
		};
		using toolbar = new ToolBar(host, {
			contextMenuProvider: new TestContextMenuProvider(),
			getSecondaryActionsPosition: actions => actions.findIndex(item => item.id === 'ask'),
			responsiveBehavior: { enabled: true, getAvailableWidth: () => width, overflowsLast: item => item.id === 'ask' },
		});
		toolbar.element.style.columnGap = '4px';
		toolbar.setActions([action('edit'), action('invisible'), new Separator(), action('ask')], [action('other')]);
		assert.deepEqual([...toolbar.element.children].map(item => item.getAttribute('data-action-id')),
			['edit', 'invisible', 'ash.toolbar.moreActions', 'ask']);
		width = 67;
		toolbar.relayout();
		assert.equal(toolbar.getItemAction(0)?.id, 'invisible');
		assert.equal(toolbar.getItemAction(1)?.id, 'ash.toolbar.moreActions');
		assert.equal(toolbar.getItemAction(2)?.id, 'ask');
		width = 68;
		toolbar.relayout();
		assert.equal(toolbar.getItemAction(0)?.id, 'edit');
	} finally { dom.window.close(); }
});

class TestContextMenuProvider implements IContextMenuProvider {
	lastOptions: IContextMenuDelegate | undefined;

	showContextMenu(options: IContextMenuDelegate): void {
		this.lastOptions = options;
	}
}

function action(id: string): IAction {
	return {
		id,
		label: id,
		tooltip: id,
		enabled: true,
		run() { },
	};
}

function managedHover(): IManagedHover {
	return {
		visible: false,
		show() { },
		hide() { },
		update() { },
		dispose() { },
		[Symbol.dispose]() { },
	};
}

suite('ToolBar browser foundation', () => {
	const browser = useBrowserTests();
	test('compresses labels before overflow and supports keyboard customization from More', async () => {
		const { page } = browser;
		await page.goto('/button.html');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const host = page.locator('#customizable-toolbar');
		const first = host.getByRole('button', { name: 'First command', exact: true });
		const second = host.getByRole('button', { name: 'Second command', exact: true });
		const more = host.getByRole('button', { name: 'More Actions', exact: true });
		await expect(first).toBeVisible();
		await expect(second).toBeVisible();
		const natural = await second.evaluate(button => button.getBoundingClientRect().width);
		await host.evaluate(element => { element.style.width = '136px'; });
		await expect(second).toBeVisible();
		await expect.poll(() => second.evaluate(button => button.getBoundingClientRect().width)).toBeLessThan(natural);
		await expect(more).toHaveCount(0);
		await second.focus();
		await host.evaluate(element => { element.style.width = '100px'; });
		await expect(more).toBeFocused();
		await expect(second).toHaveCount(0);
		await host.evaluate(element => { element.style.width = '360px'; });
		await expect(second).toBeVisible();
		await first.click({ button: 'right' });
		await page.getByRole('menuitem', { name: 'Hide First command', exact: true }).click();
		await expect(first).toHaveCount(0);
		await expect(more).toBeVisible();
		await more.focus();
		await page.keyboard.press('Shift+F10');
		await expect(page.getByRole('menuitemcheckbox', { name: 'First command' })).not.toBeChecked();
		await page.getByRole('menuitem', { name: 'Reset Menu', exact: true }).click();
		await expect(first).toBeVisible();
		await expect(more).toHaveCount(0);
	});

	test('standard action items mix a visible icon-and-text caption with icon-only actions in one toolbar', async () => {
		const { page } = browser;
		await page.goto('/button.html');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const toolbar = page.locator('#labelled-toolbar').getByRole('toolbar', { name: 'Layout actions' });
		const showChat = toolbar.getByRole('button', { name: 'Show Chat', exact: true });
		const close = toolbar.getByRole('button', { name: 'Close', exact: true });
		await expect(showChat.locator('.ash-button-label')).toBeVisible();
		await expect(close.locator('.ash-button-label')).toBeHidden();
		await expect(showChat.locator('[data-ash-icon-id="minimize"]')).toBeVisible();
		await toolbar.evaluate(element => {
			element.style.setProperty('--ash-toolbar-iconForeground', 'rgb(28, 28, 28)');
			element.style.setProperty('--ash-button-foreground', 'rgb(59, 59, 59)');
		});
		await expect(close.locator('.ash-icon')).toHaveCSS('color', 'rgb(28, 28, 28)');
		await expect(showChat.locator('.ash-icon')).toHaveCSS('color', 'rgb(59, 59, 59)');
		await showChat.focus();
		await page.keyboard.press('ArrowRight');
		await expect(close).toBeFocused();
		await page.keyboard.press('Enter');
		await expect(page.locator('output')).toHaveText('close');
		await page.keyboard.press('ArrowLeft');
		await expect(showChat).toBeFocused();
		await page.keyboard.press('Enter');
		await expect(page.locator('output')).toHaveText('showChat');
	});
	for (const [locale, theme] of [['en', 'hcLight'], ['zh-CN', 'dark']] as const) {
		test(`resizes with keyboard focus and preserves an open menu and its execution context (${locale}, ${theme})`, async () => {
			const { page } = browser;
			await page.goto(`/button.html?locale=${locale}`);
			await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
			await page.evaluate(value => window.ashButtonIntegration.theme(value), theme);
			const host = page.locator('#foundation-toolbar');
			const toolbar = host.getByRole('toolbar');
			await expect(toolbar.getByRole('button')).toHaveCount(4);
			await toolbar.getByRole('button', { name: 'Second operation', exact: true }).focus();
			await page.keyboard.press('ArrowRight');
			await expect(toolbar.getByRole('button', { name: 'Third operation', exact: true })).toBeFocused();
			await page.evaluate(() => window.ashButtonIntegration.resizeFoundationToolbar(35));
			await expect(toolbar.getByRole('button')).toHaveCount(1);
			const more = toolbar.locator('[aria-haspopup="menu"]');
			await expect(more).toBeFocused();
			const geometry = await host.evaluate(element => {
				const host = element.getBoundingClientRect();
				const button = element.querySelector('button')!.getBoundingClientRect();
				return { hostRight: host.right, actionRight: button.right };
			});
			expect(geometry.actionRight).toBeLessThanOrEqual(geometry.hostRight + 1);
			await page.keyboard.press('ArrowDown');
			await expect(host).toHaveAttribute('data-dropdown-visible', 'true');
			await expect(page.getByRole('menu')).toBeVisible();
			await page.evaluate(() => {
				window.ashButtonIntegration.setFoundationContext('updated');
				window.ashButtonIntegration.resizeFoundationToolbar(600);
			});
			await expect(more).toHaveAttribute('aria-expanded', 'true');
			await page.getByRole('menuitem', { name: 'Secondary operation', exact: true }).click();
			await expect(host).toHaveAttribute('data-dropdown-visible', 'false');
			await expect(toolbar.getByRole('button')).toHaveCount(4);
			expect(await page.evaluate(() => window.ashButtonIntegration.foundationRuns())).toEqual([{ action: 'secondary', context: 'initial' }]);
			await toolbar.getByRole('button', { name: 'First operation', exact: true }).click();
			expect(await page.evaluate(() => window.ashButtonIntegration.foundationRuns())).toEqual([
				{ action: 'secondary', context: 'initial' }, { action: 'First operation', context: 'updated' },
			]);
		});
	}
});
