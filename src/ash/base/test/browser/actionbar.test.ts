import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { JSDOM } from 'jsdom';
import { Keybinding, logicalKey, resolveKeybinding } from '../../common/keybindings.js';
import type { IAction } from '../../common/actions.js';
import { Action, ActionRunner, Separator } from '../../common/actions.js';
import { DeferredPromise } from '../../common/async.js';
import { Lxicon } from '../../common/lxicons.js';
import { ActionBar } from '../../browser/ui/actionbar/actionbar.js';
import { ButtonActionViewItem, LabelActionViewItem } from '../../browser/ui/actionbar/actionViewItems.js';
import { setHoverDelegate, type HoverDelegateSetupOptions, type IManagedHover } from '../../browser/ui/hover/hoverDelegate.js';
import { AnchorPosition } from '../../common/layout.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../common/utils.js';
import type { IContextMenuDelegate } from '../../browser/contextmenu.js';
import { DropdownMenuActionViewItem } from '../../browser/ui/dropdown/dropdownMenuActionViewItem.js';
import { addDisposableListener } from '../../browser/dom.js';

suite('ActionBar open dropdown updates', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('a busy action retains focus and blocks repeated activation until its runner settles', async () => {
		const dom = new JSDOM('<body></body>');
		try {
			const pending = new DeferredPromise<void>();
			let runs = 0;
			using bar = new ActionBar(dom.window.document.body, {
				actionViewItemOptions: { busyWhileRunning: true, buttonSize: 'small' },
				actions: [{ id: 'apply', label: 'Apply', tooltip: '', enabled: true, run: () => { runs++; return pending.p; } }],
			});
			const button = bar.domNode.querySelector('button')!;
			button.focus();
			button.click();
			button.click();
			assert.equal(runs, 1);
			assert.equal(button.getAttribute('aria-busy'), 'true');
			assert.equal(dom.window.document.activeElement, button);
			const finished = new DeferredPromise<void>();
			using listener = bar.onDidRun(() => finished.complete());
			await pending.complete();
			await finished.p;
			await Promise.resolve();
			assert.equal(button.hasAttribute('aria-busy'), false);
			button.click();
			assert.equal(runs, 2);
		} finally { dom.window.close(); }
	});

	test('mutable actions update retained buttons and keep an enabled keyboard tab stop', () => {
		const dom = new JSDOM('<!doctype html><body></body>');
		try {
			using first = new Action('first', 'First');
			using second = new Action('second', 'Second');
			first.icon = Lxicon.note;
			using bar = new ActionBar(dom.window.document.body, { actions: [first, second] });
			const [button, next] = bar.domNode.querySelectorAll('button');
			assert.equal(button.tabIndex, 0);
			first.enabled = false;
			assert.equal(button.disabled, true);
			assert.equal(button.tabIndex, -1);
			assert.equal(next.tabIndex, 0);
			first.label = 'Changed';
			first.tooltip = 'Changed tooltip';
			first.checked = true;
			first.icon = Lxicon.save;
			assert.equal(button.getAttribute('aria-label'), 'Changed');
			assert.equal(button.getAttribute('aria-pressed'), 'true');
			assert.ok(button.querySelector('.ash-icon-save'));
			first.enabled = true;
			second.enabled = false;
			assert.equal(button.disabled, false);
			assert.equal(button.tabIndex, 0);
			assert.equal(next.tabIndex, -1);
			assert.equal(bar.domNode.querySelector('button'), button);
		} finally { dom.window.close(); }
	});

	test('labelled dropdowns keep their text slot alongside icon-only actions', () => {
		const dom = new JSDOM();
		try {
			using add = new Action('add', 'Add');
			using sort = new Action('sort', 'Sort');
			add.icon = Lxicon.add;
			sort.icon = Lxicon.sort;
			using bar = new ActionBar(dom.window.document.body, {
				actions: [add, sort],
				actionViewItemProvider: item => new DropdownMenuActionViewItem(item, [], { showContextMenu() { } }, {
					iconOnly: item !== add,
				}),
			});
			assert.ok(!bar.domNode.children[0]!.classList.contains('icon'));
			assert.ok(bar.domNode.children[1]!.classList.contains('icon'));
		} finally { dom.window.close(); }
	});

	test('dropdown triggers expose current and updated checked action state', () => {
		const dom = new JSDOM('<!doctype html><body></body>');
		try {
			using menu = new Action('listKind', 'List kind');
			menu.checked = true;
			using item = new DropdownMenuActionViewItem(menu, [action('choice')], { showContextMenu() { } });
			item.render(dom.window.document.body);
			const button = dom.window.document.querySelector('button')!;
			assert.equal(button.getAttribute('aria-pressed'), 'true');
			menu.checked = false;
			assert.equal(button.getAttribute('aria-pressed'), 'false');
		} finally { dom.window.close(); }
	});

	for (const method of ['setActions', 'updateActions'] as const) {
		test(`${method} preserves an open menu and applies only the latest actions after dismissal`, async () => {
			const dom = new JSDOM('<!doctype html><body></body>');
			try {
				let menu: IContextMenuDelegate | undefined;
				using bar = new ActionBar(dom.window.document.body, {
					actions: [action('menu'), action('before')],
					actionViewItemProvider: item => item.id === 'menu' ? new DropdownMenuActionViewItem(item, [action('choice')], {
						showContextMenu(options) { menu = options; },
					}) : undefined,
				});
				const trigger = bar.domNode.querySelector<HTMLButtonElement>('[data-action-id="menu"] button')!;
				trigger.focus();
				trigger.click();
				assert.ok(menu);
				const opened = menu;
				bar[method]([action('menu'), action('intermediate')]);
				bar[method]([{ ...action('menu'), label: 'Updated menu' }, action('latest')]);
				assert.equal(trigger.isConnected, true);
				assert.equal(opened.cancellationToken?.isCancellationRequested, false);
				assert.equal(trigger.getAttribute('aria-expanded'), 'true');
				assert.equal(bar.domNode.textContent, 'menubefore');
				opened.onHide?.(true);
				await Promise.resolve();
				const updatedTrigger = bar.domNode.querySelector<HTMLButtonElement>('[data-action-id="menu"] button')!;
				assert.notEqual(updatedTrigger, trigger);
				assert.equal(bar.domNode.textContent, 'Updated menulatest');
				assert.equal(updatedTrigger.getAttribute('aria-expanded'), 'false');
				assert.equal(dom.window.document.activeElement, updatedTrigger);

				updatedTrigger.click();
				const finalMenu = menu!;
				bar[method]([action('menu'), action('discarded')]);
				bar.dispose();
				assert.equal(finalMenu.cancellationToken?.isCancellationRequested, true);
				finalMenu.onHide?.(true);
				await Promise.resolve();
				assert.equal(bar.domNode.isConnected, false);
				assert.equal(bar.domNode.textContent, '');
			} finally {
				dom.window.close();
			}
		});
	}

	test('a reopened menu retains pending actions until its own dismissal', async () => {
		const dom = new JSDOM('<!doctype html><body></body>');
		try {
			let menu: IContextMenuDelegate | undefined;
			using bar = new ActionBar(dom.window.document.body, {
				actions: [action('menu')],
				actionViewItemProvider: item => new DropdownMenuActionViewItem(item, [action('choice')], {
					showContextMenu(options) { menu = options; },
				}),
			});
			const trigger = bar.domNode.querySelector<HTMLButtonElement>('button')!;
			trigger.click();
			bar.setActions([{ ...action('menu'), label: 'Updated menu' }]);
			menu!.onHide?.(true);
			trigger.click();
			await Promise.resolve();
			assert.equal(trigger.isConnected, true);
			assert.equal(menu!.cancellationToken?.isCancellationRequested, false);
			menu!.onHide?.(true);
			await Promise.resolve();
			assert.equal(bar.domNode.textContent, 'Updated menu');
		} finally {
			dom.window.close();
		}
	});

	test('a synchronous provider dismissal finishes before queued actions replace its trigger', async () => {
		const dom = new JSDOM('<!doctype html><body></body>');
		try {
			let trigger: HTMLButtonElement;
			using bar = new ActionBar(dom.window.document.body, {
				actions: [action('menu')],
				actionViewItemProvider: item => new DropdownMenuActionViewItem(item, [action('choice')], {
					showContextMenu(options) {
						bar.updateActions([{ ...action('menu'), label: 'Updated menu' }]);
						options.onHide?.(true);
						assert.equal(trigger.isConnected, true);
					},
				}),
			});
			trigger = bar.domNode.querySelector<HTMLButtonElement>('button')!;
			trigger.click();
			await Promise.resolve();
			assert.equal(trigger.isConnected, false);
			assert.equal(bar.domNode.textContent, 'Updated menu');
		} finally {
			dom.window.close();
		}
	});

	test('switching dropdowns keeps the next trigger alive from pointerdown through click', async () => {
		const dom = new JSDOM('<!doctype html><body></body>');
		try {
			let menu: IContextMenuDelegate | undefined;
			using bar = new ActionBar(dom.window.document.body, {
				actions: [action('first'), action('second')],
				actionViewItemProvider: item => new DropdownMenuActionViewItem(item, [action(item.id + '.choice')], {
					showContextMenu(options) { menu = options; },
				}),
			});
			const [first, second] = [...bar.domNode.querySelectorAll('button')];
			const icon = dom.window.document.createElementNS('http://www.w3.org/2000/svg', 'svg');
			second!.append(icon);
			first!.click();
			bar.setActions([{ ...action('first'), label: 'Updated first' }, action('second')]);
			// Match the context view's capture-phase outside-pointer dismissal.
			using dismissal = addDisposableListener(dom.window.document, 'pointerdown', () => menu!.onHide?.(true), true);
			icon.dispatchEvent(pointerEvent(dom.window, 'pointerdown'));
			await Promise.resolve();
			assert.equal(second!.isConnected, true);
			icon.dispatchEvent(pointerEvent(dom.window, 'pointerup'));
			await Promise.resolve();
			assert.equal(second!.isConnected, true);
			second!.click();
			await Promise.resolve();
			assert.deepEqual(menu!.getActions().map(item => item.id), ['second.choice']);
			assert.equal(menu!.cancellationToken?.isCancellationRequested, false);
			assert.equal(second!.getAttribute('aria-expanded'), 'true');
			menu!.onHide?.(true);
			await Promise.resolve();
			assert.equal(bar.domNode.textContent, 'Updated firstsecond');
		} finally {
			dom.window.close();
		}
	});

	for (const end of ['pointercancel', 'outside pointerup', 'window blur'] as const) {
		test(`${end} releases a pending pointer activation without a click`, async () => {
			const dom = new JSDOM('<!doctype html><body></body>');
			try {
				using bar = new ActionBar(dom.window.document.body, { actions: [action('first')] });
				const trigger = bar.domNode.querySelector('button')!;
				trigger.dispatchEvent(pointerEvent(dom.window, 'pointerdown'));
				bar.setActions([{ ...action('first'), label: 'Updated first' }]);
				await Promise.resolve();
				assert.equal(trigger.isConnected, true);
				if (end === 'window blur') dom.window.dispatchEvent(new dom.window.Event('blur'));
				else dom.window.document.body.dispatchEvent(pointerEvent(dom.window, end === 'pointercancel' ? 'pointercancel' : 'pointerup'));
				await Promise.resolve();
				assert.equal(bar.domNode.textContent, 'Updated first');
			} finally {
				dom.window.close();
			}
		});
	}

	test('a consumed click releases pending updates at the end of the native click task', async () => {
		const dom = new JSDOM('<!doctype html><body></body>');
		try {
			let timeout: (() => void) | undefined;
			dom.window.setTimeout = ((callback: () => void) => { timeout = callback; return 1; }) as typeof dom.window.setTimeout;
			dom.window.clearTimeout = () => { timeout = undefined; };
			using bar = new ActionBar(dom.window.document.body, { actions: [action('first')] });
			const trigger = bar.domNode.querySelector('button')!;
			using consumed = addDisposableListener(trigger, 'click', event => event.stopImmediatePropagation(), true);
			trigger.dispatchEvent(pointerEvent(dom.window, 'pointerdown'));
			bar.setActions([{ ...action('first'), label: 'Updated first' }]);
			trigger.dispatchEvent(pointerEvent(dom.window, 'pointerup'));
			trigger.click();
			await Promise.resolve();
			assert.equal(trigger.isConnected, true);
			assert.ok(timeout);
			timeout();
			await Promise.resolve();
			assert.equal(bar.domNode.textContent, 'Updated first');
			assert.equal(timeout, undefined);
		} finally {
			dom.window.close();
		}
	});
});

function pointerEvent(window: JSDOM['window'], type: string): Event {
	const event = new window.MouseEvent(type, { bubbles: true, button: 0 });
	Object.defineProperties(event, { isPrimary: { value: true }, pointerId: { value: 1 } });
	return event;
}

suite('ActionBar updated focus availability', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('disabling a focused action transfers the tab stop and focus to an enabled action', () => {
		const dom = new JSDOM('<!doctype html><body><input></body>');
		try {
			const first = action('first');
			using bar = new ActionBar(dom.window.document.body, { actions: [first, action('second')] });
			bar.domNode.querySelector<HTMLButtonElement>('[data-action-id="second"] button')!.focus();
			bar.updateActions([first, action('second', false)]);
			const firstButton = bar.domNode.querySelector<HTMLButtonElement>('[data-action-id="first"] button')!;
			assert.equal(firstButton.tabIndex, 0);
			assert.equal(dom.window.document.activeElement, firstButton);
			bar.updateActions([action('first', false), action('second', false)]);
			assert.ok([...bar.domNode.querySelectorAll('button')].every(button => button.tabIndex === -1));
			const input = dom.window.document.querySelector('input')!;
			input.focus();
			bar.updateActions([action('first', false), action('second')]);
			assert.equal(bar.domNode.querySelector<HTMLButtonElement>('[data-action-id="second"] button')!.tabIndex, 0);
			assert.equal(dom.window.document.activeElement, input);
		} finally {
			dom.window.close();
		}
	});
});

test('ActionViewItem shares hover delay within its ActionBar and isolates other toolbars', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const setups: HoverDelegateSetupOptions[] = [];
	using delegateRegistration = setHoverDelegate({
		setupDelayedHover() { throw new Error('Unexpected delayed hover registration'); },
		setupHover(options) {
			setups.push(options);
			options.target.removeAttribute('title');
			return managedHover();
		},
	});
	using actionBar = new ActionBar(dom.window.document.body, {
		actions: [action('open')],
		actionViewItemOptions: { hoverAnchorPosition: AnchorPosition.Below },
	});
	dom.window.document.body.append(actionBar.domNode);

	const button = actionBar.domNode.querySelector('button');
	assert.ok(button);
	assert.equal(setups.length, 1);
	assert.equal(setups[0]?.target, button);
	assert.equal(setups[0]?.content, 'open');
	assert.ok(setups[0]?.groupId);
	assert.equal(setups[0]?.anchorPosition, AnchorPosition.Below);
	assert.equal(button.hasAttribute('title'), false);
	const keybinding = resolveKeybinding(Keybinding.single(logicalKey('w', { primaryKey: true })));
	actionBar.push({ ...action('close'), keybinding });
	assert.equal(setups[1]?.keybinding, keybinding);
	assert.equal(setups[1]?.groupId, setups[0]?.groupId);
	using otherBar = new ActionBar(dom.window.document.body, { actions: [action('chat')] });
	assert.notEqual(setups[2]?.groupId, setups[0]?.groupId);
	using customBar = new ActionBar(dom.window.document.body, {
		actions: [action('custom-first'), action('custom-second')],
		actionViewItemProvider: entry => new ButtonActionViewItem(entry),
	});
	assert.ok(setups[3]?.groupId);
	assert.equal(setups[3]?.groupId, setups[4]?.groupId, 'The host also groups providers that omit constructor options');
	assert.notEqual(setups[3]?.groupId, setups[0]?.groupId);

	dom.window.close();
});

test('LabelActionViewItem owns compact icon-and-text action markup', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	let runCount = 0;
	const activeAction: IAction = {
		id: 'active-terminal',
		label: 'Focus Active Terminal',
		tooltip: 'Focus Active Terminal',
		enabled: true,
		run: () => runCount++,
	};
	using actionBar = new ActionBar(dom.window.document.body, {
		actions: [activeAction],
		actionViewItemProvider: (action) => new LabelActionViewItem(action, {
			label: 'cmd',
			icon: Lxicon.terminalCmd,
			ariaLabel: 'Active terminal: cmd',
			tooltip: 'Active terminal: cmd',
		}),
	});
	dom.window.document.body.append(actionBar.domNode);

	const label = actionBar.domNode.querySelector<HTMLButtonElement>('.ash-action-label');
	assert.ok(label);
	assert.equal(label.classList.contains('ash-button'), false);
	assert.equal(label.querySelector('.ash-action-label-text')?.textContent, 'cmd');
	assert.ok(label.querySelector('.ash-action-label-icon > .ash-icon'));
	assert.equal(label.getAttribute('aria-label'), 'Active terminal: cmd');
	assert.equal(label.tabIndex, 0);
	label.click();
	assert.equal(runCount, 1);

	dom.window.close();
});

test('ActionBar enables native drag sources only when its view item opts in', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using actionBar = new ActionBar(dom.window.document.body, {
		actions: [action('drag-source'), action('ordinary')],
		actionViewItemProvider: (item) => new LabelActionViewItem(item, {
			draggable: item.id === 'drag-source',
		}),
	});
	dom.window.document.body.append(actionBar.domNode);

	const [source, ordinary] = actionBar.domNode.querySelectorAll<HTMLElement>('.ash-action-view-item');
	assert.ok(source);
	assert.ok(ordinary);
	assert.equal(source.draggable, true);
	assert.equal(source.classList.contains('ash-dnd-draggable'), true);
	assert.equal(ordinary.draggable, false);
	assert.equal(ordinary.classList.contains('ash-dnd-draggable'), false);

	dom.window.close();
});

test('ActionBar reports drop targets without enabling ordinary toolbars', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const dropped: Array<{ target: string | undefined; position: string; }> = [];
	let dragging = false;
	using actionBar = new ActionBar(dom.window.document.body, {
		actions: [action('first'), action('second')],
		actionViewItemProvider: (item) => new LabelActionViewItem(item, { draggable: true }),
		dragAndDrop: {
			canDrop: () => dragging,
			onDragStart: () => {
				dragging = true;
			},
			onDrop: (target, position) => dropped.push({ target: target?.id, position }),
			onDragEnd: () => {
				dragging = false;
			},
		},
	});
	dom.window.document.body.append(actionBar.domNode);
	assert.equal(actionBar.domNode.classList.contains('ash-action-bar-dnd'), true);
	const [first, second] = actionBar.domNode.querySelectorAll<HTMLElement>('.ash-action-view-item');
	assert.ok(first);
	assert.ok(second);
	Object.defineProperty(second, 'getBoundingClientRect', {
		value: () => ({ left: 100, width: 100 }),
	});

	first.dispatchEvent(dragEvent(dom.window, 'dragstart'));
	second.dispatchEvent(dragEvent(dom.window, 'dragover', 175));
	assert.equal(second.classList.contains('ash-dnd-drop-after'), true);
	second.dispatchEvent(dragEvent(dom.window, 'drop', 175));

	assert.deepEqual(dropped, [{ target: 'second', position: 'after' }]);
	assert.equal(dragging, false);
	dom.window.close();
});

test('ActionBar shows insertion feedback on entry and across gaps, including no-op positions', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const dropped: string[] = [];
	let dragging = false;
	using actionBar = new ActionBar(dom.window.document.body, {
		actions: [action('first'), action('second'), action('third')],
		actionViewItemProvider: (item) => new LabelActionViewItem(item, { draggable: true }),
		dragAndDrop: {
			canDrop: () => dragging,
			onDragStart: () => {
				dragging = true;
			},
			onDrop: (target, position) => dropped.push(`${target?.id}:${position}`),
			onDragEnd: () => {
				dragging = false;
			},
		},
	});
	dom.window.document.body.append(actionBar.domNode);
	const [first, second, third] = actionBar.domNode.querySelectorAll<HTMLElement>('.ash-action-view-item');
	assert.ok(first);
	assert.ok(second);
	assert.ok(third);
	first.getBoundingClientRect = () => ({ left: 0, width: 100 } as DOMRect);
	second.getBoundingClientRect = () => ({ left: 104, width: 100 } as DOMRect);
	third.getBoundingClientRect = () => ({ left: 208, width: 100 } as DOMRect);

	third.dispatchEvent(dragEvent(dom.window, 'dragstart'));
	actionBar.domNode.dispatchEvent(dragEvent(dom.window, 'dragover', 102));
	assert.equal(second.classList.contains('ash-dnd-drop-before'), true);
	actionBar.domNode.dispatchEvent(dragEvent(dom.window, 'drop', 102));
	assert.deepEqual(dropped, ['second:before']);

	first.dispatchEvent(dragEvent(dom.window, 'dragstart'));
	const dataTransfer = testDataTransfer();
	second.dispatchEvent(dragEvent(dom.window, 'dragenter', 105, dataTransfer));
	assert.equal(second.classList.contains('ash-dnd-drop-before'), true);
	second.dispatchEvent(dragEvent(dom.window, 'dragover', 125, dataTransfer));
	assert.equal(second.classList.contains('ash-dnd-drop-before'), true);
	assert.equal(dataTransfer.dropEffect, 'move');
	second.dispatchEvent(dragEvent(dom.window, 'drop', 125));
	assert.deepEqual(dropped, ['second:before', 'second:before']);
	assert.equal(dragging, false);
	assert.equal(second.classList.contains('ash-dnd-drop-before'), false);

	third.dispatchEvent(dragEvent(dom.window, 'dragstart'));
	second.dispatchEvent(dragEvent(dom.window, 'dragenter', 203));
	assert.equal(second.classList.contains('ash-dnd-drop-after'), true);
	second.dispatchEvent(dragEvent(dom.window, 'dragover', 180));
	assert.equal(second.classList.contains('ash-dnd-drop-after'), true);
	second.dispatchEvent(dragEvent(dom.window, 'dragleave', 180));
	assert.equal(second.classList.contains('ash-dnd-drop-after'), false);
	third.dispatchEvent(dragEvent(dom.window, 'dragend'));
	dom.window.close();
});

suite('ActionBar drag feedback lifecycle', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('whitespace has no hovered item while feedback and drop retain the insertion neighbor', () => {
		const dom = new JSDOM('<!doctype html><body></body>');
		try {
			const hovered: Array<string | undefined> = [];
			const drops: string[] = [];
			using bar = new ActionBar(dom.window.document.body, {
				actions: [action('first'), action('second')],
				dragAndDrop: {
					canDrop: () => true,
					onDragStart: () => { },
					onDragOver: target => hovered.push(target?.id),
					onDrop: (target, position) => drops.push(`${target?.id}:${position}`),
					onDragEnd: () => { },
				},
			});
			const [first, second] = bar.domNode.querySelectorAll<HTMLElement>('.ash-action-view-item');
			assert.ok(first);
			assert.ok(second);
			first.getBoundingClientRect = () => ({ left: 0, width: 100 } as DOMRect);
			second.getBoundingClientRect = () => ({ left: 100, width: 100 } as DOMRect);
			bar.domNode.dispatchEvent(dragEvent(dom.window, 'dragover', 250));
			assert.equal(second.classList.contains('ash-dnd-drop-after'), true);
			assert.deepEqual(hovered, [undefined]);
			bar.domNode.dispatchEvent(dragEvent(dom.window, 'drop', 250));
			assert.deepEqual(drops, ['second:after']);
		} finally {
			dom.window.close();
		}
	});

	test('anchors whitespace to the last drop target when an overflow button follows it', () => {
		const dom = new JSDOM('<!doctype html><body></body>');
		try {
			const drops: string[] = [];
			using bar = new ActionBar(dom.window.document.body, {
				actions: [action('first'), action('last'), action('more')],
				dragAndDrop: {
					isDropTarget: action => action.id !== 'more',
					canDrop: () => true,
					onDragStart: () => { },
					onDrop: (target, position) => drops.push(`${target?.id}:${position}`),
					onDragEnd: () => { },
				},
			});
			const [first, last, more] = bar.domNode.querySelectorAll<HTMLElement>('.ash-action-view-item');
			first.getBoundingClientRect = () => new dom.window.DOMRect(0, 0, 24, 24);
			last.getBoundingClientRect = () => new dom.window.DOMRect(32, 0, 24, 24);
			more.getBoundingClientRect = () => new dom.window.DOMRect(64, 0, 24, 24);

			for (const coordinate of [60, 100]) {
				bar.domNode.dispatchEvent(dragEvent(dom.window, 'dragover', coordinate));
				assert.equal(last.classList.contains('ash-dnd-drop-after'), true);
				bar.domNode.dispatchEvent(dragEvent(dom.window, 'drop', coordinate));
				assert.equal(last.classList.contains('ash-dnd-drop-after'), false);
			}

			bar.domNode.dispatchEvent(dragEvent(dom.window, 'dragover', 60));
			more.dispatchEvent(dragEvent(dom.window, 'dragenter', 76));
			more.dispatchEvent(dragEvent(dom.window, 'drop', 76));
			assert.equal(bar.domNode.querySelector('.ash-dnd-drop-before, .ash-dnd-drop-after'), null);
			assert.deepEqual(drops, ['last:after', 'last:after']);
		} finally {
			dom.window.close();
		}
	});

	test('leaving the previous item retains feedback on the newly entered item', () => {
		const dom = new JSDOM('<!doctype html><body></body>');
		try {
			using bar = new ActionBar(dom.window.document.body, {
				actions: [action('first'), action('second')],
				dragAndDrop: {
					canDrop: () => true,
					onDragStart: () => { },
					onDrop: () => { },
					onDragEnd: () => { },
				},
			});
			const [first, second] = bar.domNode.querySelectorAll<HTMLElement>('.ash-action-view-item');
			assert.ok(first);
			assert.ok(second);
			first.getBoundingClientRect = () => ({ left: 0, width: 100 } as DOMRect);
			second.getBoundingClientRect = () => ({ left: 100, width: 100 } as DOMRect);
			first.dispatchEvent(dragEvent(dom.window, 'dragenter', 25));
			second.dispatchEvent(dragEvent(dom.window, 'dragenter', 175));
			assert.equal(second.classList.contains('ash-dnd-drop-after'), true);
			// Native DnD enters the new target before leaving the old one.
			first.dispatchEvent(dragEvent(dom.window, 'dragleave', 25));
			assert.equal(second.classList.contains('ash-dnd-drop-after'), true);
			second.dispatchEvent(dragEvent(dom.window, 'dragleave', 175));
			assert.equal(second.classList.contains('ash-dnd-drop-after'), false);
		} finally {
			dom.window.close();
		}
	});

	for (const origin of ['internal', 'external'] as const)
		for (const destination of ['item', 'background'] as const) {
			test(`clears feedback when an ${origin} drop is rejected on the ${destination}`, () => {
				const dom = new JSDOM('<!doctype html><body></body>');
				try {
					let acceptsDrop = true;
					let dropped = 0;
					let ended = 0;
					using bar = new ActionBar(dom.window.document.body, {
						actions: [action('first'), action('second')],
						actionViewItemProvider: item => new LabelActionViewItem(item, { draggable: true }),
						dragAndDrop: {
							canDrop: () => acceptsDrop,
							onDragStart: () => { },
							onDrop: () => { dropped++; },
							onDragEnd: () => { ended++; },
						},
					});
					const [first, second] = bar.domNode.querySelectorAll<HTMLElement>('.ash-action-view-item');
					assert.ok(first);
					assert.ok(second);
					first.getBoundingClientRect = () => ({ left: 0, width: 100 } as DOMRect);
					second.getBoundingClientRect = () => ({ left: 100, width: 100 } as DOMRect);
					if (origin === 'internal') first.dispatchEvent(dragEvent(dom.window, 'dragstart'));
					const target = destination === 'item' ? second : bar.domNode;
					const coordinate = destination === 'item' ? 175 : 225;
					target.dispatchEvent(dragEvent(dom.window, 'dragover', coordinate));
					assert.equal(second.classList.contains('ash-dnd-drop-after'), true);
					acceptsDrop = false;
					const transfer = { dropEffect: 'copy' };
					for (const type of destination === 'item' ? ['dragenter', 'dragover', 'drop'] : ['dragover', 'drop']) {
						transfer.dropEffect = 'copy';
						const event = dragEvent(dom.window, type, coordinate);
						Object.defineProperty(event, 'dataTransfer', { value: transfer });
						target.dispatchEvent(event);
						assert.equal(transfer.dropEffect, 'none', `Rejected ${type} must not retain an allowed cursor`);
						assert.equal(second.classList.contains('ash-dnd-drop-after'), false);
					}
					assert.equal(bar.domNode.querySelector('.ash-dnd-drop-after, .ash-dnd-dragging'), null);
					assert.equal(dropped, 0);
					assert.equal(ended, origin === 'internal' ? 1 : 0);
				} finally {
					dom.window.close();
				}
			});
		}

	for (const change of ['remove', 'replace', 'dispose'] as const) {
		test(`ends a drag when its source is subject to ${change}`, () => {
			const dom = new JSDOM('<!doctype html><body></body>');
			try {
				const first = action('first');
				const second = action('second');
				let ended = 0;
				using bar = new ActionBar(dom.window.document.body, {
					actions: [first, second],
					actionViewItemProvider: item => new LabelActionViewItem(item, { draggable: true }),
					dragAndDrop: {
						canDrop: () => true,
						onDragStart: () => { },
						onDrop: () => { },
						onDragEnd: () => { ended++; },
					},
				});
				const [source, target] = bar.domNode.querySelectorAll<HTMLElement>('.ash-action-view-item');
				assert.ok(source);
				assert.ok(target);
				target.getBoundingClientRect = () => ({ left: 100, width: 100 } as DOMRect);
				source.dispatchEvent(dragEvent(dom.window, 'dragstart'));
				target.dispatchEvent(dragEvent(dom.window, 'dragover', 175));
				if (change === 'remove') bar.setActions([second]);
				else if (change === 'replace') bar.updateActions([{ ...first, label: 'Replacement' }, second]);
				else bar.dispose();
				assert.equal(source.classList.contains('ash-dnd-dragging'), false);
				assert.equal(target.classList.contains('ash-dnd-drop-after'), false);
				assert.equal(ended, 1);
				bar.domNode.dispatchEvent(dragEvent(dom.window, 'dragend'));
				assert.equal(ended, 1);
			} finally {
				dom.window.close();
			}
		});
	}

	test('removing the drop target clears feedback while retaining the live drag source', () => {
		const dom = new JSDOM('<!doctype html><body></body>');
		try {
			const first = action('first');
			const second = action('second');
			let ended = 0;
			using bar = new ActionBar(dom.window.document.body, {
				actions: [first, second],
				actionViewItemProvider: item => new LabelActionViewItem(item, { draggable: true }),
				dragAndDrop: {
					canDrop: () => true,
					onDragStart: () => { },
					onDrop: () => { },
					onDragEnd: () => { ended++; },
				},
			});
			const [source, target] = bar.domNode.querySelectorAll<HTMLElement>('.ash-action-view-item');
			assert.ok(source);
			assert.ok(target);
			target.getBoundingClientRect = () => ({ left: 100, width: 100 } as DOMRect);
			source.dispatchEvent(dragEvent(dom.window, 'dragstart'));
			target.dispatchEvent(dragEvent(dom.window, 'dragover', 175));
			bar.setActions([first]);
			assert.equal(source.classList.contains('ash-dnd-dragging'), true);
			assert.equal(target.classList.contains('ash-dnd-drop-after'), false);
			assert.equal(ended, 0);
			source.dispatchEvent(dragEvent(dom.window, 'dragend'));
			assert.equal(ended, 1);
		} finally {
			dom.window.close();
		}
	});
});

test('ActionBar owns horizontal keyboard navigation', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const actionBar = new ActionBar(dom.window.document.body, {
		actions: [
			action('first'),
			new Separator(),
			action('disabled', false),
			action('last'),
		],
	});
	dom.window.document.body.append(actionBar.domNode);
	const buttons = actionBar.domNode.querySelectorAll('button');
	const first = buttons[0];
	const disabled = buttons[1];
	const last = buttons[2];
	assert.ok(first);
	assert.ok(disabled);
	assert.ok(last);
	assert.equal(actionBar.domNode.getAttribute('role'), 'toolbar');
	assert.equal(actionBar.domNode.getAttribute('aria-orientation'), 'horizontal');
	assert.deepEqual(
		[...buttons].map((button) => button.tabIndex),
		[0, -1, -1],
	);

	first.focus();
	first.dispatchEvent(keyboardEvent(dom.window, 'ArrowRight'));
	assert.equal(dom.window.document.activeElement, last);
	assert.deepEqual(
		[...buttons].map((button) => button.tabIndex),
		[-1, -1, 0],
	);
	last.dispatchEvent(keyboardEvent(dom.window, 'ArrowRight'));
	assert.equal(dom.window.document.activeElement, first);
	first.dispatchEvent(keyboardEvent(dom.window, 'ArrowLeft'));
	assert.equal(dom.window.document.activeElement, last);
	last.dispatchEvent(keyboardEvent(dom.window, 'Home'));
	assert.equal(dom.window.document.activeElement, first);
	first.dispatchEvent(keyboardEvent(dom.window, 'End'));
	assert.equal(dom.window.document.activeElement, last);

	actionBar.dispose();
	dom.window.close();
});

test('ActionBar maps vertical navigation to up and down', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const actionBar = new ActionBar(dom.window.document.body, {
		actions: [action('first'), action('second')],
		orientation: 'vertical',
	});
	dom.window.document.body.append(actionBar.domNode);
	const buttons = actionBar.domNode.querySelectorAll('button');
	const first = buttons[0];
	const second = buttons[1];
	assert.ok(first);
	assert.ok(second);
	assert.equal(actionBar.domNode.getAttribute('role'), 'toolbar');
	assert.equal(actionBar.domNode.getAttribute('aria-orientation'), 'vertical');

	first.focus();
	first.dispatchEvent(keyboardEvent(dom.window, 'ArrowDown'));
	assert.equal(dom.window.document.activeElement, second);
	second.dispatchEvent(keyboardEvent(dom.window, 'ArrowUp'));
	assert.equal(dom.window.document.activeElement, first);
	first.dispatchEvent(keyboardEvent(dom.window, 'ArrowRight'));
	assert.equal(dom.window.document.activeElement, first);
	actionBar.setOrientation('horizontal');
	assert.equal(actionBar.domNode.getAttribute('aria-orientation'), 'horizontal');
	assert.equal(actionBar.domNode.classList.contains('horizontal'), true);
	first.dispatchEvent(keyboardEvent(dom.window, 'ArrowRight'));
	assert.equal(dom.window.document.activeElement, second);

	actionBar.dispose();
	dom.window.close();
});

test('ActionBar retains focus when an action view item is updated', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const actionBar = new ActionBar(dom.window.document.body, {
		actions: [action('first'), action('second')],
	});
	const second = actionBar.domNode.querySelector<HTMLButtonElement>('[data-action-id="second"] button');
	assert.ok(second);
	second.focus();
	actionBar.updateActions([action('first'), action('second')]);
	const replacement = actionBar.domNode.querySelector<HTMLButtonElement>('[data-action-id="second"] button');
	assert.ok(replacement);
	assert.notEqual(replacement, second);
	assert.equal(dom.window.document.activeElement, replacement);
	actionBar.setActions([action('first'), action('second'), action('third')]);
	const afterStructuralChange = actionBar.domNode.querySelector<HTMLButtonElement>('[data-action-id="second"] button');
	assert.ok(afterStructuralChange);
	assert.equal(dom.window.document.activeElement, afterStructuralChange);
	actionBar.dispose();
	dom.window.close();
});

suite('ActionBar collection and runner contracts', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('retains separate slots for repeated action identities and releases removed slots', () => {
		const dom = new JSDOM('<!doctype html><body></body>');
		try {
			using bar = new ActionBar(dom.window.document.body);
			const shared = action('shared');
			bar.push([shared, shared]);
			const [first, second] = bar.viewItems;
			const removed = bar.getItemElement(1)!;
			bar.push(action('middle'), { index: 1 });
			assert.equal(bar.viewItems[0], first);
			assert.equal(bar.viewItems[2], second);
			assert.equal(bar.getAction(removed), shared);
			bar.pull(2);
			assert.equal(removed.isConnected, false);
			assert.equal(bar.hasAction(shared), true);
			assert.equal(bar.length(), 2);
			bar.clear();
			assert.equal(bar.isEmpty(), true);
			assert.equal(bar.hasAction(shared), false);
		} finally { dom.window.close(); }
	});

	test('restores collection focus after replacement without reporting a transient blur', async () => {
		const dom = new JSDOM('<!doctype html><body><input id="outside"></body>');
		try {
			using bar = new ActionBar(dom.window.document.body, { actions: [action('first'), action('second')] });
			let blurred = 0;
			using listener = bar.onDidBlur(() => blurred++);
			bar.focus(1);
			bar.updateActions([action('first'), action('second')]);
			await Promise.resolve();
			assert.equal(bar.isFocused(1), true);
			assert.equal(blurred, 0);
			bar.focus(false);
			assert.equal(dom.window.document.activeElement, bar.getContainer());
			bar.focus(true);
			assert.equal(bar.isFocused(0), true);
			dom.window.document.getElementById('outside')!.focus();
			await Promise.resolve();
			assert.equal(blurred, 1);
		} finally { dom.window.close(); }
	});

	test('switches borrowed runners and forwards context, execution and cancellation once', async () => {
		const dom = new JSDOM('<!doctype html><body></body>');
		try {
			using first = new ActionRunner();
			using second = new ActionRunner();
			const contexts: unknown[] = [];
			const command = { ...action('run'), run: (context: unknown) => { contexts.push(context); } };
			const bar = new ActionBar(dom.window.document.body, { actions: [command], actionRunner: first });
			let wills = 0, runs = 0, cancelled = 0;
			using will = bar.onWillRun(() => wills++);
			using did = bar.onDidRun(() => runs++);
			using cancel = bar.onDidCancel(() => cancelled++);
			bar.actionRunner = second;
			bar.context = { version: 2 };
			bar.focus();
			bar.domNode.querySelector('button')!.click();
			await Promise.resolve();
			await Promise.resolve();
			bar.domNode.dispatchEvent(keyboardEvent(dom.window, 'Escape'));
			assert.deepEqual(contexts, [{ version: 2 }]);
			assert.deepEqual([wills, runs, cancelled], [1, 1, 1]);
			bar.dispose();
			await second.run(command, 'still borrowed');
			assert.equal(contexts.at(-1), 'still borrowed');
		} finally { dom.window.close(); }
	});
});

function action(
	id: string,
	enabled = true,
): IAction {
	return {
		id,
		label: id,
		tooltip: id,
		enabled,
		run() { },
	};
}

function keyboardEvent(
	targetWindow: { readonly KeyboardEvent: typeof KeyboardEvent; },
	key: string,
): KeyboardEvent {
	return new targetWindow.KeyboardEvent('keydown', {
		bubbles: true,
		cancelable: true,
		key,
	});
}

function dragEvent(targetWindow: { readonly Event: typeof Event; }, type: string, clientX = 0, dataTransfer?: DataTransfer): DragEvent {
	const event = new targetWindow.Event(type, { bubbles: true, cancelable: true }) as DragEvent;
	Object.defineProperty(event, 'clientX', { value: clientX });
	if (dataTransfer) Object.defineProperty(event, 'dataTransfer', { value: dataTransfer });
	return event;
}

function testDataTransfer(): DataTransfer {
	return { dropEffect: 'none', effectAllowed: 'none', setData() { } } as unknown as DataTransfer;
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
