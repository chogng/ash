import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { JSDOM } from 'jsdom';
import { test } from 'mocha';
import { getHoverDelegate, setHoverDelegate } from '../../../../../base/browser/ui/hover/hoverDelegate.js';
import { ToolBar } from '../../../../../base/browser/ui/toolbar/toolbar.js';
import { Action, SubmenuAction } from '../../../../../base/common/actions.js';
import { Disposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { BrowserContextViewService } from '../../../../../platform/contextview/browser/contextViewService.js';
import { createLabelKeybindingService } from '../../../../../platform/keybinding/test/common/keybindingTestUtils.js';
import { SubmenuFlyout } from '../../../../browser/parts/sessions/submenuFlyout.js';

ensureNoDisposablesAreLeakedInTestSuite();

class FlyoutFixture extends Disposable {
	readonly window = new JSDOM('<!doctype html><body></body>').window;
	readonly toolbar: ToolBar;

	constructor() {
		super();
		this._register(toDisposable(() => this.window.close()));
		// jsdom has no layout. Focus restoration requires a rendered trigger.
		this.window.HTMLElement.prototype.scrollTo = () => { };
		Object.defineProperty(this.window.HTMLButtonElement.prototype, 'getClientRects', {
			value: () => [new this.window.DOMRect(0, 0, 128, 96)],
		});
		const views = this._register(new BrowserContextViewService(this.window.document.body));
		const keybindings = createLabelKeybindingService();
		this.toolbar = this._register(new ToolBar(this.window.document.body, {
			contextMenuProvider: { showContextMenu() { } },
			actionViewItemProvider: (action, options) => action instanceof SubmenuAction
				? new SubmenuFlyout(action, options, views, keybindings) : undefined,
		}));
		this.refresh('Reopen preview');
	}

	refresh(label: string): void {
		this.toolbar.setActions([new SubmenuAction('canvas', 'Canvas', [this._register(new Action('reopen', label))])]);
	}

	get trigger(): HTMLButtonElement { return this.toolbar.element.querySelector('button')!; }
}

test('Add Tab keeps the focused submenu open through toolbar refresh and applies new actions on dismissal', async () => {
	using fixture = new FlyoutFixture();
	const { toolbar, window, trigger } = fixture;
	trigger.focus();
	trigger.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
	const item = window.document.querySelector('[role="menuitem"]')!;
	assert.equal(item.getAttribute('aria-label'), 'Reopen preview');
	assert.equal(window.document.activeElement, item);

	fixture.refresh('Reopen updated preview');
	assert.equal(window.document.activeElement, item);
	assert.equal(toolbar.isDropdownVisible, true);
	item.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
	await Promise.resolve();
	assert.equal(toolbar.isDropdownVisible, false);
	assert.equal(window.document.activeElement, fixture.trigger);
	fixture.trigger.click();
	assert.equal(window.document.activeElement?.getAttribute('aria-label'), 'Reopen updated preview');
	toolbar.hideDropdown();
	assert.equal(fixture.trigger.getAttribute('aria-expanded'), 'false');
	assert.equal(window.document.activeElement, fixture.trigger);
});

test('activating an Add Tab preview keeps the toolbar dropdown open until dismissal', () => {
	using fixture = new FlyoutFixture();
	const { toolbar, window, trigger } = fixture;
	const visibility: boolean[] = [];
	using listener = toolbar.onDidChangeDropdownVisibility(visible => visibility.push(visible));
	mock.timers.enable({ apis: ['setTimeout'] });
	try {
		trigger.dispatchEvent(new window.PointerEvent('pointerenter', { pointerType: 'mouse' }));
		mock.timers.tick(250);
		assert.deepEqual(visibility, [true]);
		trigger.click();
		assert.equal(window.document.activeElement?.getAttribute('aria-label'), 'Reopen preview');
		assert.deepEqual(visibility, [true]);
		toolbar.hideDropdown();
		assert.deepEqual(visibility, [true, false]);
	} finally {
		mock.timers.reset();
	}
});

test('Add Tab reads the current submenu delay on each hover and keeps focus on the card', () => {
	using fixture = new FlyoutFixture();
	const { toolbar, window, trigger } = fixture;
	mock.timers.enable({ apis: ['setTimeout'] });
	try {
		trigger.focus();
		for (const delay of [120, 350]) {
			using delegate = setHoverDelegate({ ...getHoverDelegate(), submenuHoverDelay: delay });
			trigger.dispatchEvent(new window.PointerEvent('pointerenter', { pointerType: 'mouse' }));
			mock.timers.tick(delay - 1);
			assert.equal(trigger.getAttribute('aria-expanded'), 'false');
			mock.timers.tick(1);
			assert.equal(trigger.getAttribute('aria-expanded'), 'true');
			assert.equal(window.document.activeElement, trigger);
			assert.equal(toolbar.isDropdownVisible, true);
			trigger.dispatchEvent(new window.PointerEvent('pointerleave', { pointerType: 'mouse' }));
			mock.timers.tick(300);
			assert.equal(toolbar.isDropdownVisible, false);
		}
	} finally {
		mock.timers.reset();
	}
});
