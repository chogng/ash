import { expect } from '@playwright/test';
import { useBrowserTests } from '../../../../../../test/unit/browser/context.js';
import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { JSDOM } from 'jsdom';
import { DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { AccessibleViewProviderId, AccessibleViewType, AccessibilityVerbositySettingId } from '../../../accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../../accessibility/browser/accessibleViewRegistry.js';
import { setIconResolver } from '../../../../base/browser/ui/lxicons/lxicon.js';
import { IConfigurationService } from '../../../configuration/common/configuration.js';
import { InMemoryConfigurationService } from '../../../configuration/common/inMemoryConfigurationService.js';
import { IContextViewService } from '../../../contextview/browser/contextView.js';
import { BrowserContextViewService } from '../../../contextview/browser/contextViewService.js';
import { InstantiationService } from '../../../instantiation/common/instantiationService.js';
import { ServiceCollection } from '../../../instantiation/common/serviceCollection.js';
import { getSingletonServiceDescriptors } from '../../../instantiation/common/extensions.js';
import { getIconDefinition } from '../../../theme/common/iconRegistry.js';
import { IActionWidgetService } from '../../browser/actionWidget.js';
import { ActionList, ActionListItemKind, type IActionListItem } from '../../browser/actionList.js';
import { TabbedActionListWidget } from '../../browser/tabbedActionListWidget.js';
import { ActionWidgetDropdown } from '../../browser/actionWidgetDropdown.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { DeferredPromise } from '../../../../base/common/async.js';
import type { IAction } from '../../../../base/common/actions.js';

function createServices(document: Document, resources: DisposableStore): InstantiationService {
	setIconResolver(document, icon => getIconDefinition(icon));
	const collection = new ServiceCollection();
	for (const [id, descriptor] of getSingletonServiceDescriptors()) {
		collection.set(id, descriptor);
	}
	const services = resources.add(new InstantiationService(collection));
	services.registerInstance(IContextViewService, resources.add(new BrowserContextViewService(document.body)));
	services.registerInstance(IConfigurationService, resources.add(new InMemoryConfigurationService()));
	return services;
}

test('action choices preserve icons, radio states and separators when dispatching typed actions', async () => {
	const dom = new JSDOM('<body><button id="source">Open</button></body>');
	try {
		using resources = new DisposableStore();
		const service = createServices(dom.window.document, resources).get(IActionWidgetService);
		const source = dom.window.document.querySelector<HTMLButtonElement>('#source')!;
		const selected: number[] = [];
		source.focus();
		service.show('choices', false, [
			{ kind: ActionListItemKind.Action, item: 1, label: 'Agent', checked: true, group: { title: '', icon: Lxicon.unlimited } },
			{ kind: ActionListItemKind.Separator, label: '' },
			{ kind: ActionListItemKind.Action, item: 2, label: 'Plan', checked: false, group: { title: '', icon: Lxicon.plan } },
		], { onSelect: item => { selected.push(item); }, onHide: () => { } }, source);
		const rows = Array.from(dom.window.document.querySelectorAll<HTMLButtonElement>('[role=menuitemradio]'));
		assert.deepEqual(rows.map(row => ({
			label: row.getAttribute('aria-label'),
			checked: row.getAttribute('aria-checked'),
			icon: row.querySelector('.ash-menu-leading-slot [data-ash-icon-id]:not([data-ash-icon-id="check"])')?.getAttribute('data-ash-icon-id'),
		})), [
			{ label: 'Agent', checked: 'true', icon: 'unlimited' },
			{ label: 'Plan', checked: 'false', icon: 'plan' },
		]);
		assert.equal(dom.window.document.querySelectorAll('[role=separator]').length, 1);
		rows[1]!.focus();
		rows[1]!.click();
		await Promise.resolve();
		assert.deepEqual(selected, [2]);
		service.hide();
		assert.equal(dom.window.document.activeElement, source);
	} finally {
		dom.window.close();
	}
});

test('action lists focus the current choice, preserve navigation on refresh and preselect eligible candidates', () => {
	const dom = new JSDOM('<body></body>');
	try {
		const document = dom.window.document;
		const items = [
			{ kind: ActionListItemKind.Action, item: 0, label: 'Unavailable', disabled: true, checked: true },
			{ kind: ActionListItemKind.Header, label: 'Modes' },
			{ kind: ActionListItemKind.Action, item: 1, label: 'Agent', checked: false },
			{ kind: ActionListItemKind.Separator, label: '' },
			{ kind: ActionListItemKind.Action, item: 2, label: 'Plan', checked: true },
		];
		using list = new ActionList('choices', items, { onSelect: () => { }, onHide: () => { } }, document.body, undefined, false, {});
		list.focus();
		assert.equal(document.activeElement?.getAttribute('aria-label'), 'Plan');
		list.domNode.querySelector<HTMLButtonElement>('[aria-label="Agent"]')!.focus();
		list.updateItems(items);
		assert.equal(document.activeElement?.getAttribute('aria-label'), 'Agent');
		list.updateItems([
			{ kind: ActionListItemKind.Action, item: 0, label: 'Unavailable', disabled: true },
			{ kind: ActionListItemKind.Action, item: 1, label: 'Apply edit' },
		]);
		assert.equal(document.activeElement?.getAttribute('aria-label'), 'Apply edit');
	} finally {
		dom.window.close();
	}
});

test('replacing the action menu cancels its owner once and outside dismissal releases the replacement', () => {
	const dom = new JSDOM('<body><button id="source">Open</button><input id="outside"></body>');
	try {
		using resources = new DisposableStore();
		const services = createServices(dom.window.document, resources);
		const service = services.get(IActionWidgetService);
		const source = dom.window.document.querySelector<HTMLButtonElement>('#source')!;
		const closed: string[] = [];
		source.focus();
		for (const name of ['first', 'second']) {
			service.show(name, false, [{ kind: ActionListItemKind.Action, item: name, label: name }], {
				onSelect: () => assert.fail('Dismissal must not select an action'),
				onHide: cancelled => closed.push(`${name}:${cancelled}`),
			}, source);
		}
		assert.deepEqual(closed, ['first:true']);
		assert.equal(dom.window.document.querySelectorAll('.ash-action-widget').length, 1);
		const outside = dom.window.document.querySelector<HTMLInputElement>('#outside')!;
		outside.dispatchEvent(new dom.window.MouseEvent('pointerdown', { bubbles: true }));
		outside.focus();
		service.hide();
		assert.deepEqual({ closed, visible: service.isVisible, focus: dom.window.document.activeElement }, {
			closed: ['first:true', 'second:true'], visible: false, focus: outside,
		});
	} finally {
		dom.window.close();
	}
});

test('an async action runs once and finishing a retired list leaves its replacement untouched', async () => {
	const dom = new JSDOM('<body><button id="source">Open</button></body>');
	try {
		using resources = new DisposableStore();
		const service = createServices(dom.window.document, resources).get(IActionWidgetService);
		const source = dom.window.document.querySelector<HTMLButtonElement>('#source')!;
		let finish!: () => void;
		const pending = new Promise<void>(resolve => { finish = resolve; });
		let selected = 0;
		service.show('first', false, [{ kind: ActionListItemKind.Action, item: 1, label: 'Run' }], {
			onSelect: async () => { selected++; await pending; }, onHide: () => { },
		}, source);
		const button = dom.window.document.querySelector<HTMLButtonElement>('.ash-action-widget button')!;
		button.click();
		button.click();
		assert.equal(selected, 1);
		assert.equal(dom.window.document.querySelector('.ash-action-widget')?.getAttribute('aria-busy'), 'true');
		service.show('second', false, [{ kind: ActionListItemKind.Action, item: 2, label: 'Next' }], {
			onSelect: () => { }, onHide: () => { },
		}, source);
		finish();
		await pending;
		await Promise.resolve();
		assert.equal(dom.window.document.querySelector('.ash-action-widget')?.textContent, 'Next');
		assert.equal(dom.window.document.querySelector('.ash-action-widget')?.hasAttribute('aria-busy'), false);
	} finally {
		dom.window.close();
	}
});

test('the registered action service rejects an incomplete scope at construction', () => {
	const collection = new ServiceCollection();
	for (const [id, descriptor] of getSingletonServiceDescriptors()) {
		collection.set(id, descriptor);
	}
	using services = new InstantiationService(collection);
	assert.throws(() => services.get(IActionWidgetService), /contextViewService/u);
});

test('a menu with no available actions keeps keyboard focus and disposal closes it once', () => {
	const dom = new JSDOM('<body><button id="source">Open</button></body>');
	try {
		using resources = new DisposableStore();
		const services = createServices(dom.window.document, resources);
		const service = services.get(IActionWidgetService);
		const source = dom.window.document.querySelector<HTMLButtonElement>('#source')!;
		let closed = 0;
		source.focus();
		service.show('disabled', false, [{ kind: ActionListItemKind.Action, item: 1, label: 'Unavailable', disabled: true }], {
			onSelect: () => assert.fail('Disabled actions cannot run'), onHide: () => { closed++; },
		}, source);
		assert.equal(dom.window.document.activeElement, dom.window.document.querySelector('.ash-action-widget'));
		resources.dispose();
		assert.deepEqual({ closed, menu: dom.window.document.querySelector('.ash-action-widget'), focus: dom.window.document.activeElement }, {
			closed: 1, menu: null, focus: source,
		});
	} finally {
		dom.window.close();
	}
});

test('accessibility hint verbosity can be disabled without removing action labels', async () => {
	const dom = new JSDOM('<body><button id="source">Open</button></body>');
	try {
		using resources = new DisposableStore();
		const services = createServices(dom.window.document, resources);
		await services.get(IConfigurationService).updateValue('accessibility.verbosity.actionWidget', false);
		services.get(IActionWidgetService).show('muted', false, [{ kind: ActionListItemKind.Action, item: 1, label: 'Run' }], {
			onSelect: () => { }, onHide: () => { },
		}, dom.window.document.querySelector<HTMLButtonElement>('#source')!);
		const menu = dom.window.document.querySelector('.ash-action-widget')!;
		assert.deepEqual({ label: menu.getAttribute('aria-label'), hint: menu.getAttribute('aria-description') }, { label: 'Actions', hint: null });
	} finally {
		dom.window.close();
	}
});

test('accessibility help is available to the workbench only while the action menu has focus', () => {
	const dom = new JSDOM('<body><button id="source">Open</button></body>');
	try {
		using resources = new DisposableStore();
		const services = createServices(dom.window.document, resources);
		const implementation = AccessibleViewRegistry.getImplementations().find(entry => entry.name === 'action-widget')!;
		assert.equal(implementation.type, AccessibleViewType.Help);
		assert.equal(services.invokeFunction(accessor => implementation.getProvider(accessor)), undefined);
		const service = services.get(IActionWidgetService);
		service.show('help', false, [{ kind: ActionListItemKind.Action, item: 1, label: 'Run' }], {
			onSelect: () => { }, onHide: () => { },
		}, dom.window.document.querySelector<HTMLButtonElement>('#source')!);
		const focusedAction = dom.window.document.activeElement!;
		const help = new dom.window.KeyboardEvent('keydown', { key: 'F1', altKey: true, bubbles: true, cancelable: true });
		focusedAction.dispatchEvent(help);
		assert.equal(help.defaultPrevented, false, 'Alt+F1 is handled by the workbench keybinding');
		assert.equal(dom.window.document.querySelector('.ash-dialog'), null);
		using provider = services.invokeFunction(accessor => implementation.getProvider(accessor))!;
		assert.equal(provider.id, AccessibleViewProviderId.ActionWidget);
		assert.equal(provider.verbositySettingKey, AccessibilityVerbositySettingId.ActionWidget);
		assert.match(provider.provideContent(), /Unavailable actions and group labels are skipped/u);
		dom.window.document.querySelector<HTMLButtonElement>('#source')!.focus();
		provider.dispose();
		assert.equal(dom.window.document.activeElement, focusedAction);
		service.hide();
		assert.equal(services.invokeFunction(accessor => implementation.getProvider(accessor)), undefined);
	} finally {
		dom.window.close();
	}
});

test('filtering removes empty groups and keeps the typed action associated with its label', () => {
	const dom = new JSDOM('<body><button id="source">Open</button></body>');
	try {
		using resources = new DisposableStore();
		const service = createServices(dom.window.document, resources).get(IActionWidgetService);
		const selected: number[] = [];
		service.show<number>('groups', false, [
			{ kind: ActionListItemKind.Header, label: 'Fixes' },
			{ kind: ActionListItemKind.Action, item: 1, label: 'Fix Alpha', group: { title: 'Fixes' } },
			{ kind: ActionListItemKind.Header, label: 'Refactors' },
			{ kind: ActionListItemKind.Action, item: 2, label: 'Extract Beta', group: { title: 'Refactors' } },
		], { onSelect: item => { selected.push(item); }, onHide: () => { } }, dom.window.document.querySelector<HTMLButtonElement>('#source')!, { showFilter: true });
		const root = dom.window.document.querySelector('.ash-action-widget')!;
		const filter = root.querySelector<HTMLInputElement>('input')!;
		filter.focus();
		filter.value = 'EXTRACT beta';
		filter.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
		assert.deepEqual([...root.querySelectorAll('.ash-action-widget-header')].map(header => header.textContent), ['Refactors']);
		assert.equal(dom.window.document.activeElement, filter);
		root.querySelector<HTMLButtonElement>('[role=menuitem]')!.click();
		assert.deepEqual(selected, [2]);
		filter.value = 'missing';
		filter.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
		assert.deepEqual({ rows: root.querySelectorAll('[role=menuitem]').length, headers: root.querySelectorAll('.ash-action-widget-header').length, status: root.querySelector('[role=status]')!.textContent }, {
			rows: 0, headers: 0, status: 'No matching actions.',
		});
	} finally {
		dom.window.close();
	}
});

test('preview requires an eligible focused action and shares the activation gate with apply', async () => {
	const dom = new JSDOM('<body><button id="source">Open</button></body>');
	try {
		using resources = new DisposableStore();
		const service = createServices(dom.window.document, resources).get(IActionWidgetService);
		let release!: () => void;
		const pending = new Promise<void>(resolve => { release = resolve; });
		const selected: { item: number; preview: boolean | undefined; }[] = [];
		service.show('preview', true, [
			{ kind: ActionListItemKind.Action, item: 1, label: 'No preview' },
			{ kind: ActionListItemKind.Action, item: 2, label: 'Preview edit', canPreview: true },
		], { onSelect: async (item, preview) => { selected.push({ item, preview }); await pending; }, onHide: () => { } }, dom.window.document.querySelector<HTMLButtonElement>('#source')!);
		const root = dom.window.document.querySelector('.ash-action-widget')!;
		const preview = root.querySelector<HTMLButtonElement>('.ash-action-widget-preview button')!;
		assert.equal(preview.disabled, true);
		const action = root.querySelectorAll<HTMLButtonElement>('[role=menuitem]')[1]!;
		action.focus();
		assert.equal(preview.disabled, false);
		preview.click();
		action.click();
		assert.deepEqual(selected, [{ item: 2, preview: true }]);
		assert.equal(preview.disabled, true);
		release();
		await pending;
		await Promise.resolve();
		assert.equal(preview.disabled, false);
	} finally {
		dom.window.close();
	}
});

test('changing action tabs preserves the filter and the pending execution gate', async () => {
	const dom = new JSDOM('<body><button id="source">Open</button></body>');
	try {
		using resources = new DisposableStore();
		const service = resources.add(createServices(dom.window.document, resources).createInstance(TabbedActionListWidget));
		const source = dom.window.document.querySelector<HTMLButtonElement>('#source')!;
		const items = [1, 2].map(item => ({ kind: ActionListItemKind.Action, item, label: `Run ${item}` }));
		const selected: number[] = [];
		let finish!: () => void;
		const pending = new Promise<void>(resolve => { finish = resolve; });
		let hidden = 0;
		source.focus();
		service.show<number>({
			user: 'tabs', anchor: source, delegate: {
				onSelect: async item => { selected.push(item); await pending; },
				onHide: () => hidden++,
			},
			tabs: [{ id: 'all', label: 'All' }, { id: 'second', label: 'Second' }],
			initialTab: 'all',
			createActionList: id => ({ items: id === 'all' ? items : [items[1]!], listOptions: { showFilter: true } }),
		});
		const root = dom.window.document.querySelector<HTMLElement>('.ash-action-widget')!;
		const filter = root.querySelector<HTMLInputElement>('input')!;
		filter.value = 'run';
		filter.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
		root.querySelector<HTMLButtonElement>('[role=menuitem]')!.click();
		root.querySelectorAll<HTMLButtonElement>('[role=tab]')[1]!.click();
		const second = root.querySelector<HTMLButtonElement>('[role=menuitem]')!;
		second.click();
		assert.deepEqual({ selected, hidden, filter: filter.value, root: dom.window.document.querySelector('.ash-action-widget') }, { selected: [1], hidden: 0, filter: 'run', root });
		assert.equal(root.querySelector('[role=tabpanel]')!.getAttribute('aria-labelledby'), root.querySelectorAll('[role=tab]')[1]!.id);
		finish();
		await Promise.resolve();
		await Promise.resolve();
		second.click();
		assert.deepEqual(selected, [1, 2]);
		service.hide();
		assert.equal(hidden, 1);
	} finally {
		dom.window.close();
	}
});

test('tabbed details retain the list, search and focused row until Back or popup disposal', () => {
	const dom = new JSDOM('<body><button id="source">Open</button></body>');
	try {
		using resources = new DisposableStore();
		const document = dom.window.document;
		const widget = resources.add(createServices(document, resources).createInstance(TabbedActionListWidget));
		const source = document.querySelector<HTMLButtonElement>('#source')!;
		source.focus();
		let released = 0;
		widget.show<number>({
			user: 'details', anchor: source, tabs: [{ id: 'all', label: 'All' }], initialTab: 'all',
			delegate: { onSelect: () => { }, onHide: () => { } },
			createActionList: () => ({ items: [{ id: 'one', kind: ActionListItemKind.Action, label: 'First', item: 1 }], listOptions: { showFilter: true } }),
		});
		const filter = document.querySelector<HTMLInputElement>('input')!;
		filter.value = 'fir';
		filter.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
		const row = document.querySelector<HTMLButtonElement>('[role="menuitem"]')!;
		row.focus();
		widget.showDetails({
			label: 'First details', backLabel: 'Back', render: container => {
				container.textContent = 'Model configuration';
				return toDisposable(() => { released++; });
			}
		});
		assert.equal(widget.isShowingDetails, true);
		assert.equal(document.activeElement?.textContent, 'Back');
		assert.equal(document.querySelector<HTMLElement>('[role="tabpanel"]')!.hidden, true);
		widget.hideDetails();
		assert.deepEqual({ released, search: filter.value, focused: document.activeElement === row, details: widget.isShowingDetails }, {
			released: 1, search: 'fir', focused: true, details: false,
		});
		widget.hide();
		assert.equal(widget.isVisible, false);
	} finally { dom.window.close(); }
});

test('a dropdown opens typed actions and disposal cannot close a replacement menu', async () => {
	const dom = new JSDOM('<body><main></main></body>');
	try {
		using resources = new DisposableStore();
		const services = createServices(dom.window.document, resources);
		const service = services.get(IActionWidgetService);
		const selected: string[] = [];
		const dropdown = resources.add(services.createInstance(ActionWidgetDropdown, dom.window.document.querySelector<HTMLElement>('main')!, {
			label: 'Options', ariaLabel: 'Edit options',
			actions: [{ id: 'edit', label: 'Apply edit', tooltip: 'Apply edit', enabled: true, run: () => selected.push('edit') }],
		}));
		dropdown.element.focus();
		dropdown.element.dispatchEvent(new dom.window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'ArrowDown' }));
		assert.equal(dropdown.element.getAttribute('aria-expanded'), 'true');
		dom.window.document.querySelector<HTMLButtonElement>('[role=menuitem]')!.click();
		await Promise.resolve();
		assert.deepEqual(selected, ['edit']);
		assert.equal(dropdown.element.getAttribute('aria-expanded'), 'false');
		dropdown.show();
		service.show('replacement', false, [{ kind: ActionListItemKind.Action, item: 1, label: 'Replacement' }], { onSelect: () => { }, onHide: () => { } }, dropdown.element);
		dropdown.dispose();
		assert.equal(service.isVisible, true);
		assert.equal(dom.window.document.querySelector('[role=menuitem]')!.textContent, 'Replacement');
	} finally {
		dom.window.close();
	}
});


test('dropdown providers refresh choices and a dismissed request cannot reopen or close another menu', async () => {
	const dom = new JSDOM('<body><main></main></body>');
	try {
		using resources = new DisposableStore();
		const services = createServices(dom.window.document, resources);
		const service = services.get(IActionWidgetService);
		let pending = new DeferredPromise<readonly IAction[]>();
		const visibility: boolean[] = [];
		const dropdown = resources.add(services.createInstance(ActionWidgetDropdown, dom.window.document.querySelector<HTMLElement>('main')!, {
			label: 'Modes', ariaLabel: 'Modes', actionProvider: { getActions: () => pending.p },
		}));
		resources.add(dropdown.onDidChangeVisibility(value => visibility.push(value)));
		const choice: IAction = { id: 'choice', label: 'First', tooltip: '', enabled: true, checked: true, run: () => { } };
		dropdown.show();
		dropdown.hide();
		await pending.complete([choice]);
		await new Promise<void>(resolve => setImmediate(resolve));
		assert.equal(service.isVisible, false);

		pending = new DeferredPromise<readonly IAction[]>();
		dropdown.show();
		service.show('intervening', false, [{ kind: ActionListItemKind.Action, item: 1, label: 'Intervening' }], { onSelect: () => { }, onHide: () => { } }, dropdown.element);
		service.hide();
		await pending.complete([choice]);
		await new Promise<void>(resolve => setImmediate(resolve));
		assert.equal(service.isVisible, false, 'A completed intervening menu invalidates a pending dropdown');

		pending = new DeferredPromise<readonly IAction[]>();
		dropdown.show();
		await pending.complete([choice]);
		await new Promise<void>(resolve => setImmediate(resolve));
		assert.equal(dom.window.document.querySelector('[role=menuitemradio]')!.textContent, 'First');
		dropdown.hide();
		pending = new DeferredPromise<readonly IAction[]>();
		dropdown.show();
		await pending.complete([{ ...choice, label: 'Updated' }]);
		await new Promise<void>(resolve => setImmediate(resolve));
		assert.equal(dom.window.document.querySelector('[role=menuitemradio]')!.textContent, 'Updated');
		service.show('replacement', false, [{ kind: ActionListItemKind.Action, item: 1, label: 'Replacement' }], { onSelect: () => { }, onHide: () => { } }, dropdown.element);
		dropdown.dispose();
		assert.equal(dom.window.document.querySelector('[role=menuitem]')!.textContent, 'Replacement');
		assert.deepEqual(visibility, [true, false, true, false]);
	} finally {
		dom.window.close();
	}
});

test('a dropdown cancels its refresh when a replacement menu takes over', async () => {
	const dom = new JSDOM('<body><main></main></body>');
	try {
		using resources = new DisposableStore();
		const services = createServices(dom.window.document, resources);
		const service = services.get(IActionWidgetService);
		const container = dom.window.document.querySelector<HTMLElement>('main')!;
		const dropdown = resources.add(services.createInstance(ActionWidgetDropdown, container, {
			label: 'Workspace', ariaLabel: 'Workspace', actions: [],
		}));
		const pending = new DeferredPromise<readonly IActionListItem<number>[]>();
		let cancelled = false;
		dropdown.showItems({
			load: () => [{ kind: ActionListItemKind.Action, item: 1, label: 'Open Folder' }],
			refresh: token => {
				resources.add(token.onCancellationRequested(() => { cancelled = true; }));
				return pending.p;
			},
			select: () => { },
		});
		assert.equal(dom.window.document.querySelector('[role=menuitem]')?.textContent, 'Open Folder');
		service.show('replacement', false, [{ kind: ActionListItemKind.Action, item: 2, label: 'Replacement' }], {
			onSelect: () => { }, onHide: () => { },
		}, dropdown.element);
		assert.equal(cancelled, true);
		await pending.complete([{ kind: ActionListItemKind.Action, item: 3, label: 'Late workspace' }]);
		await new Promise<void>(resolve => setImmediate(resolve));
		assert.equal(dom.window.document.querySelector('[role=menuitem]')?.textContent, 'Replacement');
	} finally {
		dom.window.close();
	}
});

test('filtered action updates retain model identity and expose metadata without visible descriptions', () => {
	const dom = new JSDOM('<body><button id="source">Models</button></body>');
	try {
		using resources = new DisposableStore();
		const document = dom.window.document;
		const service = createServices(document, resources).get(IActionWidgetService);
		const header = document.createElement('div');
		header.textContent = 'Auto';
		const footer = document.createElement('div');
		footer.textContent = 'Add Models';
		const selected: number[] = [];
		const focused: number[] = [];
		let help = 0;
		service.show('models', false, [
			{ id: 'first', kind: ActionListItemKind.Action, item: 1, label: 'First', detail: 'provider model-1', checked: true },
			{ id: 'second', kind: ActionListItemKind.Action, item: 2, label: 'Second', detail: 'provider model-2', checked: false },
		], { onSelect: item => { selected.push(item); }, onFocus: item => { focused.push(item); }, onHide: () => { } }, document.querySelector<HTMLElement>('#source')!, {
			presentation: 'details', header, footer, showFilter: true, focusFilterOnOpen: true, filterAsCombobox: true, accessibilityHelp: () => { help++; },
		});
		const root = document.querySelector<HTMLElement>('.ash-action-widget')!;
		const filter = root.querySelector<HTMLInputElement>('[role=combobox]')!;
		assert.equal(document.activeElement, filter);
		assert.equal(root.textContent?.includes('provider'), false);
		assert.equal(root.querySelector('[aria-label="Second"]')?.getAttribute('aria-description'), 'provider model-2');
		root.querySelector<HTMLButtonElement>('[aria-label="Second"]')!.focus();
		service.updateItems([
			{ id: 'first', kind: ActionListItemKind.Action, item: 3, label: 'First refreshed', checked: true },
			{ id: 'second', kind: ActionListItemKind.Action, item: 4, label: 'Second refreshed', detail: 'provider model-2', checked: false },
		]);
		assert.equal(document.activeElement?.getAttribute('aria-label'), 'Second refreshed');
		assert.equal(focused.at(-1), 4);
		service.focusFilter();
		filter.value = 'model-2';
		filter.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
		assert.equal(root.querySelectorAll('[role=menuitemradio]').length, 1);
		filter.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
		assert.deepEqual(selected, [4]);
		filter.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'F1', altKey: true, bubbles: true, cancelable: true }));
		assert.equal(help, 1);
		service.updateItems([], { filterVisible: false, itemsVisible: false });
		assert.equal(filter.closest<HTMLElement>('.ash-action-widget-filter')?.hidden, true);
		assert.equal(root.querySelector<HTMLElement>('.ash-action-widget-items')?.hidden, true);
		assert.equal(header.isConnected && footer.isConnected, true);
		service.hide();
		assert.equal(header.isConnected || footer.isConnected, false);
	} finally {
		dom.window.close();
	}
});

suite('actionWidget browser component', () => {
	const browserTests = useBrowserTests();
	test('opening motion finishes before measuring refreshed content and retains keyboard focus', async function () {
		const { page } = browserTests;
		await page.goto('/actionWidget.html');
		await page.locator('body').evaluate(element => element.classList.add('ash-enable-motion'));
		const result = await page.evaluate(() => {
			window.ashActionWidgetIntegration.show(['Run']);
			const root = document.querySelector<HTMLElement>('.ash-action-widget')!;
			const animation = root.getAnimations().find(animation => animation instanceof CSSAnimation && animation.animationName === 'ash-action-widget-scale-open')!;
			animation.pause();
			animation.currentTime = 30;
			const unrelated = root.animate({ opacity: [0.8, 1] }, { duration: 1000 });
			unrelated.pause();
			const scaledWidth = root.getBoundingClientRect().width;
			const layoutWidth = root.offsetWidth;
			window.ashActionWidgetIntegration.update(['Run']);
			return {
				startedScaled: scaledWidth < layoutWidth,
				state: animation.playState,
				unrelatedState: unrelated.playState,
				width: root.getBoundingClientRect().width,
				layoutWidth,
			};
		});
		expect(result).toEqual({ startedScaled: true, state: 'finished', unrelatedState: 'paused', width: result.layoutWidth, layoutWidth: result.layoutWidth });
		await expect(page.getByRole('menuitemradio', { name: 'Run' })).toBeFocused();
		await page.keyboard.press('Escape');
		await expect(page.getByRole('button', { name: 'Open actions', exact: true })).toBeFocused();
	});

	test('dropdown closing blocks input and cannot dismiss a replacement popup', async function () {
		const { page } = browserTests;
		await page.goto('/actionWidget.html');
		await page.locator('body').evaluate(element => element.classList.add('ash-enable-motion'));
		await page.evaluate(() => window.ashActionWidgetIntegration.mountDropdown());
		const trigger = page.getByRole('button', { name: 'Choose action', exact: true });
		await trigger.press('Enter');
		const closing = await page.evaluate(() => {
			const root = document.querySelector<HTMLElement>('.ash-action-widget')!;
			const popup = root.closest<HTMLElement>('.ash-context-view')!;
			const anchor = document.querySelector<HTMLElement>('[aria-label="Choose action"]')!;
			const before = popup.getBoundingClientRect();
			const anchorBefore = anchor.getBoundingClientRect().left;
			root.querySelector<HTMLButtonElement>('[role=menuitem]')!.click();
			const animation = root.getAnimations().find(animation => animation instanceof CSSAnimation && animation.animationName === 'ash-action-widget-dropdown-close')!;
			animation.pause();
			anchor.style.position = 'relative';
			anchor.style.left = '64px';
			window.dispatchEvent(new Event('resize'));
			const after = popup.getBoundingClientRect();
			const state = {
				inert: root.inert, attached: root.isConnected, pointerEvents: getComputedStyle(root).pointerEvents,
				expanded: anchor.getAttribute('aria-expanded'),
				focused: document.activeElement === anchor,
				anchorMoved: anchor.getBoundingClientRect().left !== anchorBefore,
				popupDisplacement: after.left - before.left,
				popupWidthChange: after.width - before.width,
			};
			window.ashActionWidgetIntegration.show(['Replacement']);
			return state;
		});
		expect(closing).toEqual({
			inert: true, attached: true, pointerEvents: 'none', expanded: 'false', focused: true,
			anchorMoved: true, popupDisplacement: 0, popupWidthChange: 0,
		});
		await expect(trigger).toHaveAttribute('aria-expanded', 'false');
		await expect(page.getByRole('menuitemradio', { name: 'Replacement' })).toBeFocused();
		await page.keyboard.press('Escape');
		await trigger.press('Enter');
		await page.getByRole('menuitem', { name: 'Run', exact: true }).click();
		await expect(page.locator('.ash-action-widget')).toHaveCount(0);
		await expect(trigger).toBeFocused();
		await expect(trigger).toHaveAttribute('aria-expanded', 'false');
	});

	test('motion policy disables popup animation in every theme', async function () {
		const { page } = browserTests;
		await page.goto('/actionWidget.html');
		for (const scheme of ['light', 'dark', 'hcDark', 'hcLight'] as const) {
			await page.evaluate(scheme => {
				window.ashActionWidgetIntegration.theme(scheme);
				document.body.classList.add('ash-enable-motion');
				window.ashActionWidgetIntegration.show(['Run']);
			}, scheme);
			await expect(page.locator('.ash-action-widget')).toHaveCSS('animation-name', 'ash-action-widget-scale-open');
			await page.locator('body').evaluate(element => {
				element.classList.remove('ash-enable-motion');
				element.classList.add('ash-reduce-motion');
			});
			await expect(page.locator('.ash-action-widget')).toHaveCSS('animation-name', 'none');
			await expect(page.getByRole('menuitemradio', { name: 'Run' })).toBeFocused();
			await page.keyboard.press('Escape');
			await page.locator('body').evaluate(element => element.classList.remove('ash-reduce-motion'));
		}
	});

	test('cascading action menus use the same surface and row styles', async function () {
		const { page } = browserTests;
		await page.goto('/actionWidget.html');
		for (const scheme of ['light', 'dark', 'hcDark', 'hcLight'] as const) {
			await page.evaluate(scheme => {
				window.ashActionWidgetIntegration.theme(scheme);
				window.ashActionWidgetIntegration.showSubmenu();
			}, scheme);
			await page.getByRole('menuitem', { name: 'Remote', exact: true }).press('ArrowRight');
			const panel = page.locator('.ash-context-view-menu:has(> .ash-action-widget-submenu)');
			await expect(panel).toBeVisible();
			const styles = await page.evaluate(() => {
				const properties = (element: Element, keys: readonly string[]) =>
					keys.map(key => getComputedStyle(element).getPropertyValue(key));
				const parent = document.querySelector('.ash-action-widget')!;
				const submenu = document.querySelector('.ash-action-widget-submenu')!;
				const panelKeys = ['background-color', 'border-top-color', 'border-top-width', 'border-radius', 'box-shadow', 'font-size'];
				const rowKeys = ['height', 'padding-inline-start', 'padding-inline-end', 'border-radius', 'font-size'];
				return {
					parent: properties(parent, panelKeys),
					child: properties(submenu.parentElement!, panelKeys),
					parentRow: properties(parent.querySelector('.ash-menu .ash-button')!, rowKeys),
					childRow: properties(submenu.querySelector('.ash-button')!, rowKeys),
					rowTopDifference: submenu.querySelector('.ash-button')!.getBoundingClientRect().top
						- parent.querySelector('.ash-menu .ash-button')!.getBoundingClientRect().top,
				};
			});
			expect(styles.child).toEqual(styles.parent);
			expect(styles.childRow).toEqual(styles.parentRow);
			expect(Math.abs(styles.rowTopDifference)).toBeLessThanOrEqual(0.5);
			await page.getByRole('menuitemradio', { name: 'SSH' }).press('ArrowLeft');
			await page.keyboard.press('Escape');
		}
	});

	test('single-line action menu rows use the standard 22px height and pitch', async function () {
		const { page } = browserTests;
		const testInfo = browserTests.info;

		await page.setViewportSize({ width: 1000, height: 700 });
		await page.goto('/actionWidget.html');
		await page.locator('body').evaluate(element => { element.style.lineHeight = '1.4'; });
		const labels = Array.from({ length: 19 }, (_, index) => `Configuration ${index + 1}`);
		await page.evaluate(labels => window.ashActionWidgetIntegration.show(labels, { showFilter: true, focusFilterOnOpen: true }), labels);
		const widget = page.locator('.ash-action-widget');
		const rows = widget.getByRole('menuitemradio');
		await expect(rows).toHaveCount(labels.length);
		const geometry = await rows.evaluateAll(elements => elements.map((element, index) => {
			const bounds = element.getBoundingClientRect();
			const previous = elements[index - 1]?.getBoundingClientRect();
			return { height: bounds.height, pitch: previous ? bounds.top - previous.top : bounds.height };
		}));
		expect(geometry).toEqual(labels.map(() => ({ height: 22, pitch: 22 })));
		await expect(rows.first()).toHaveAttribute('aria-checked', 'true');
		const search = widget.getByRole('searchbox');
		await expect(search).toBeFocused();
		await search.fill('Configuration 19');
		await expect(rows).toHaveCount(1);
		await expect(rows).toHaveCSS('height', '22px');
		await search.press('ArrowDown');
		await expect(rows).toBeFocused();
		await page.keyboard.press('Enter');
		await expect(page.getByRole('status', { name: 'Selection' })).toHaveText('Configuration 19');
		await expect(page.getByRole('button', { name: 'Open actions' })).toBeFocused();
		await page.evaluate(labels => window.ashActionWidgetIntegration.show(labels, { showFilter: true }), labels);
		await widget.screenshot({ path: testInfo.outputPath('action-menu-standard-row-height.png') });
	});

	for (const presentation of ['menu', 'details'] as const) {
		test(`action widget ${presentation} rows share one leading slot for the check and command icon`, async function () {
			const { page } = browserTests;
			await page.goto('/actionWidget.html');
			await page.evaluate(presentation => window.ashActionWidgetIntegration.show(['First', 'Second'], { presentation }, 'Description'), presentation);
			const selected = page.getByRole('menuitemradio', { name: 'First', checked: true });
			const unselected = page.getByRole('menuitemradio', { name: 'Second', checked: false });
			const check = selected.locator('[data-ash-icon-id="check"]');
			const icon = unselected.locator('[data-ash-icon-id="unlimited"]');
			await expect(check).toBeVisible();
			await expect(icon).toBeVisible();
			await expect(selected.locator('[data-ash-icon-id="unlimited"]')).toBeHidden();
			await expect(unselected.locator('[data-ash-icon-id="check"]')).toBeHidden();
			const checkBox = (await check.boundingBox())!;
			const iconBox = (await icon.boundingBox())!;
			const label = presentation === 'details' ? '.ash-action-widget-label' : '.ash-button-label';
			const labelBox = (await selected.locator(label).boundingBox())!;
			expect(checkBox.x).toBeCloseTo(iconBox.x, 0);
			expect(checkBox.x + checkBox.width).toBeLessThanOrEqual(labelBox.x);
			expect((await unselected.locator(label).boundingBox())!.x).toBe(labelBox.x);
			if (presentation === 'details') {
				expect((await selected.locator('.ash-action-widget-summary').boundingBox())!.x).toBe(labelBox.x);
			}
		});

		test(`action widget ${presentation} rows inherit trailing checks and keep their leading action icon`, async function () {
			const { page } = browserTests;
			await page.goto('/actionWidget.html?trailingChecks');
			await page.evaluate(presentation => window.ashActionWidgetIntegration.show(['First', 'Second'], { presentation }, 'Description'), presentation);
			const row = page.getByRole('menuitemradio', { name: 'First', checked: true });
			const icon = row.locator('[data-ash-icon-id="unlimited"]');
			const check = row.locator('[data-ash-icon-id="check"]');
			await expect(icon).toBeVisible();
			await expect(check).toBeVisible();
			const label = row.locator(presentation === 'details' ? '.ash-action-widget-label' : '.ash-button-label');
			const [iconBounds, labelBounds, checkBounds] = await Promise.all([icon.boundingBox(), label.boundingBox(), check.boundingBox()]);
			expect(iconBounds!.x + iconBounds!.width).toBeLessThanOrEqual(labelBounds!.x);
			expect(labelBounds!.x + labelBounds!.width).toBeLessThanOrEqual(checkBounds!.x);
			await row.press('ArrowDown');
			await expect(page.getByRole('menuitemradio', { name: 'Second', checked: false })).toBeFocused();
		});
	}

	for (const presentation of [undefined, 'details'] as const) {
		test(`a filtered ${presentation ?? 'standard'} dropdown puts the check at the end without a leading icon column`, async function () {
			const { page } = browserTests;
			await page.goto('/actionWidget.html?trailingChecks');
			await page.evaluate(presentation => window.ashActionWidgetIntegration.mountDropdown({ showFilter: true, presentation }), presentation);
			const trigger = page.getByRole('button', { name: 'Choose action', exact: true });
			await trigger.press('Enter');
			const row = page.getByRole('menuitemradio', { name: 'Run', checked: true });
			const label = row.locator(presentation === 'details' ? '.ash-action-widget-label' : '.ash-button-label');
			const check = row.locator('[data-ash-icon-id="check"]');
			await expect(check).toBeVisible();
			await expect(row.locator('.ash-menu-leading-slot, .ash-action-widget-command-icon')).toBeHidden();
			const bounds = await label.evaluate(element => {
				const button = element.closest('button')!;
				return {
					leftInset: element.getBoundingClientRect().left - button.getBoundingClientRect().left,
					padding: parseFloat(getComputedStyle(button).paddingInlineStart),
				};
			});
			expect(bounds.leftInset).toBeCloseTo(bounds.padding, 0);
			const [labelBounds, checkBounds] = await Promise.all([label.boundingBox(), check.boundingBox()]);
			expect(labelBounds!.x + labelBounds!.width).toBeLessThanOrEqual(checkBounds!.x);
			await page.keyboard.press('Escape');
			await expect(trigger).toBeFocused();
		});
	}

	test('action menu grows with content, respects width limits and truncates long labels', async function () {
		const { page } = browserTests;

		await page.goto('/actionWidget.html');
		const widget = page.locator('.ash-action-widget');
		await page.evaluate(() => window.ashActionWidgetIntegration.show(['Run', 'Plan']));
		const shortWidth = await widget.evaluate(element => element.getBoundingClientRect().width);
		expect(shortWidth).toBeGreaterThanOrEqual(100);
		expect(shortWidth).toBeLessThan(240);
		await page.keyboard.press('Escape');
		await expect(page.getByRole('button', { name: 'Open actions' })).toBeFocused();
		await page.evaluate(() => window.ashActionWidgetIntegration.show(['Run'], { minWidth: 220 }));
		await expect(widget).toHaveCSS('width', '220px');
		const label = 'Run the selected action with a longer descriptive label';
		await page.evaluate(text => window.ashActionWidgetIntegration.show([text]), label);
		expect(await widget.evaluate(element => element.getBoundingClientRect().width)).toBeGreaterThan(shortWidth);
		await page.evaluate(text => window.ashActionWidgetIntegration.show([text], { maxWidth: 200 }), label);
		await expect(widget).toHaveCSS('width', '200px');
		await expect(widget.getByRole('menuitemradio', { name: label })).toBeFocused();
		const overflow = await widget.evaluate(element => {
			const label = element.querySelector('.ash-button-label')!;
			return {
				popup: element.scrollWidth - element.clientWidth,
				truncated: label.scrollWidth > label.clientWidth,
				ellipsis: getComputedStyle(label).textOverflow,
			};
		});
		expect(overflow).toEqual({ popup: 0, truncated: true, ellipsis: 'ellipsis' });
		await page.keyboard.press('Enter');
		await expect(page.getByRole('status', { name: 'Selection' })).toHaveText(label);
		await expect(widget).toHaveCount(0);
		await expect(page.getByRole('button', { name: 'Open actions' })).toBeFocused();
	});

	test('menu switches fit inside the trailing edge and toggle in place', async function () {
		const { page } = browserTests;
		await page.goto('/actionWidget.html');
		await page.evaluate(() => window.ashActionWidgetIntegration.showToggle());
		await page.keyboard.press('ArrowDown');
		const row = page.getByRole('menuitemcheckbox', { name: 'New worktree' });
		await expect(row).toBeFocused();
		await expect(row).toHaveAttribute('aria-checked', 'false');
		const track = row.locator('.ash-switch-track');
		await expect(track).toHaveCSS('width', '34px');
		const fits = await track.evaluate(element => {
			const trackBounds = element.getBoundingClientRect();
			const rowBounds = element.closest('button')!.getBoundingClientRect();
			const labelBounds = element.closest('button')!.querySelector('.ash-action-widget-label')!.getBoundingClientRect();
			return trackBounds.left > labelBounds.right && trackBounds.right < rowBounds.right;
		});
		expect(fits).toBe(true);
		const originalTrack = (await track.elementHandle())!;
		await page.keyboard.press('Space');
		await expect(row).toHaveAttribute('aria-checked', 'true');
		await expect(row).toBeFocused();
		expect(await originalTrack.evaluate(element => element.isConnected)).toBe(true);
		await track.click();
		await expect(row).toHaveAttribute('aria-checked', 'false');
		expect(await originalTrack.evaluate(element => element.isConnected)).toBe(true);
	});

	for (const trailingChecks of [false, true]) test(`menu descriptions remain accessible in row tooltips (${trailingChecks ? 'trailing' : 'leading'} checks)`, async function () {
		const { page } = browserTests;
		const parent = '/a/long/parent/directory/for/a/workspace';
		await page.goto(trailingChecks ? '/actionWidget.html?trailingChecks' : '/actionWidget.html');
		await page.evaluate(description => window.ashActionWidgetIntegration.show(
			['Project'], { showRowTooltips: true }, description,
		), parent);
		const row = page.getByRole('menuitemradio', { name: 'Project' });
		await expect(row).toBeFocused();
		await expect(row).toHaveAttribute('aria-description', parent);
		await expect(row).toHaveText('Project');
		await expect(row).toHaveAttribute('title', `Project · ${parent}`);
		if (trailingChecks) {
			await expect(row.locator('.ash-menu-leading-slot .ash-menu-action-icon')).toBeVisible();
			await expect(row.locator('.ash-menu-trailing-check')).toBeVisible();
		}
		await page.keyboard.press('Enter');
		await expect(page.getByRole('status', { name: 'Selection' })).toHaveText('Project');
	});

	test('action menu follows the viewport width when the window shrinks and grows', async function () {
		const { page } = browserTests;

		await page.setViewportSize({ width: 1000, height: 600 });
		await page.goto('/actionWidget.html');
		await page.evaluate(() => window.ashActionWidgetIntegration.show(['A long action label '.repeat(15)]));
		const widget = page.locator('.ash-action-widget');
		await expect(widget).toHaveCSS('width', '800px');
		await page.setViewportSize({ width: 320, height: 600 });
		await expect(widget).toHaveCSS('width', '256px');
		expect(await widget.evaluate(element => ({
			hasOverflow: element.scrollWidth > element.clientWidth,
			insideViewport: element.getBoundingClientRect().left >= 0 && element.getBoundingClientRect().right <= innerWidth,
		}))).toEqual({ hasOverflow: false, insideViewport: true });
		await page.setViewportSize({ width: 1000, height: 600 });
		await expect(widget).toHaveCSS('width', '800px');
	});

	test('filtering keeps the full menu width and keyboard focus', async function () {
		const { page } = browserTests;

		await page.goto('/actionWidget.html');
		await page.evaluate(() => window.ashActionWidgetIntegration.show(['Run', 'Run the selected action with a longer descriptive label'], { showFilter: true }));
		const widget = page.locator('.ash-action-widget');
		expect(await widget.locator('.ash-action-widget-filter').evaluate(element =>
			getComputedStyle(element, '::after').content
		)).toBe('none');
		const width = await widget.evaluate(element => element.getBoundingClientRect().width);
		await page.keyboard.press('ControlOrMeta+f');
		const search = widget.getByRole('searchbox');
		await expect(search).toBeFocused();
		await search.fill('selected');
		await expect(widget.getByRole('menuitemradio')).toHaveCount(1);
		expect(await widget.evaluate(element => element.getBoundingClientRect().width)).toBe(width);
		await search.press('ArrowDown');
		await expect(widget.getByRole('menuitemradio')).toBeFocused();
		await page.keyboard.press('Escape');
		await expect(widget).toHaveCount(0);
		await expect(page.getByRole('button', { name: 'Open actions' })).toBeFocused();
	});

	test('action widgets show themed row focus after pointer opening and keyboard navigation', async function () {
		const { page } = browserTests;
		await page.goto('/actionWidget.html');
		const trigger = page.getByRole('button', { name: 'Open actions' });
		await trigger.evaluate(button => button.addEventListener('click', () => window.ashActionWidgetIntegration.show(['Run', 'Plan'])));
		const run = page.getByRole('menuitemradio', { name: 'Run' });
		const plan = page.getByRole('menuitemradio', { name: 'Plan' });
		for (const scheme of ['light', 'dark', 'hcDark', 'hcLight'] as const) {
			await page.evaluate(scheme => window.ashActionWidgetIntegration.theme(scheme), scheme);
			await trigger.click();
			await expect(run).toBeFocused();
			const highlight = await run.evaluate(element => getComputedStyle(element).backgroundColor);
			if (scheme === 'hcDark' || scheme === 'hcLight') {
				await expect(run).not.toHaveCSS('outline-color', 'rgba(0, 0, 0, 0)');
			}
			await expect(plan).not.toHaveCSS('background-color', highlight);
			await page.keyboard.press('ArrowDown');
			await expect(plan).toBeFocused();
			await expect(plan).toHaveCSS('background-color', highlight);
			await expect(plan).toHaveCSS('outline-style', 'solid');
			await expect(plan).not.toHaveCSS('outline-color', 'rgba(0, 0, 0, 0)');
			await page.keyboard.press('Escape');
			await expect(trigger).toBeFocused();
		}
	});

	test('switching tabs recomputes the menu width without replacing its owner', async function () {
		const { page } = browserTests;

		await page.goto('/actionWidget.html');
		await page.evaluate(() => window.ashActionWidgetIntegration.showTabs());
		const widget = page.locator('.ash-action-widget');
		const shortWidth = await widget.evaluate(element => element.getBoundingClientRect().width);
		await widget.getByRole('tab', { name: 'Long' }).click();
		await expect(widget.getByRole('menuitemradio')).toHaveText('Run the selected action with a longer descriptive label');
		expect(await widget.evaluate(element => element.getBoundingClientRect().width)).toBeGreaterThan(shortWidth);
		await widget.getByRole('tab', { name: 'Short' }).click();
		expect(await widget.evaluate(element => element.getBoundingClientRect().width)).toBe(shortWidth);
		await page.keyboard.press('ArrowDown');
		await expect(widget.getByRole('menuitemradio', { name: 'Run' })).toBeFocused();
		await page.keyboard.press('ArrowRight');
		await expect(widget.getByRole('button', { name: 'Back', exact: true })).toBeFocused();
		await expect(widget.getByRole('tabpanel')).toBeHidden();
		await widget.getByRole('button', { name: 'Back', exact: true }).click();
		await expect(widget.getByRole('menuitemradio', { name: 'Run' })).toBeFocused();
		await page.keyboard.press('Escape');
		await expect(page.getByRole('button', { name: 'Open actions', exact: true })).toBeFocused();
	});

	for (const kind of ['select', 'action dropdown'] as const) {
		test(`the ${kind} keeps its trigger interactive and shields adjacent controls`, async () => {
			const { page } = browserTests;
			await page.goto('/actionWidget.html');
			await page.evaluate(type => {
				if (type === 'select') window.ashActionWidgetIntegration.mountSelect();
				else window.ashActionWidgetIntegration.mountDropdown();
			}, kind);
			const trigger = kind === 'select' ? page.getByRole('combobox', { name: 'Select mode' }) : page.getByRole('button', { name: 'Choose action' });
			const outside = page.getByRole('button', { name: 'Open actions', exact: true });
			await outside.hover();
			expect(await outside.evaluate(button => button.matches(':hover'))).toBe(true);
			const { x, y, width, height } = (await outside.boundingBox())!;
			await trigger.click();
			await expect(trigger).toHaveAttribute('aria-expanded', 'true');
			expect(await trigger.evaluate(button => button.matches(':hover'))).toBe(true);
			await page.mouse.move(x + width / 2, y + height / 2);
			expect(await outside.evaluate(button => button.matches(':hover'))).toBe(false);
			await page.mouse.down();
			await page.mouse.up();
			await expect(trigger).toHaveAttribute('aria-expanded', 'false');
			await expect(trigger).toBeFocused();
		});
	}

	test('select options and action menu rows share control geometry and retain keyboard focus across themes', async function () {
		const { page } = browserTests;

		await page.goto('/actionWidget.html');
		await page.evaluate(() => window.ashActionWidgetIntegration.mountSelect());
		const trigger = page.getByRole('combobox', { name: 'Select mode' });
		for (const scheme of ['light', 'dark', 'hcDark', 'hcLight'] as const) {
			await page.evaluate(scheme => window.ashActionWidgetIntegration.theme(scheme), scheme);
			await page.evaluate(() => window.ashActionWidgetIntegration.show(['Alpha', 'Beta']));
			const menuRow = page.getByRole('menuitemradio', { name: 'Beta' });
			await menuRow.hover();
			await expect(menuRow).toHaveCSS('border-radius', '4px');
			await expect(menuRow).toHaveCSS('height', '22px');
			await page.keyboard.press('Escape');
			await trigger.press('ArrowDown');
			const before = await trigger.textContent();
			const alpha = page.getByRole('option', { name: 'Alpha', exact: true });
			const beta = page.getByRole('option', { name: 'Beta', exact: true });
			await page.getByRole('option', { name: 'Unavailable', exact: true }).click({ force: true });
			await expect(trigger).toHaveAttribute('aria-expanded', 'true');
			await expect(trigger).toHaveText(before!);
			await page.keyboard.press('Home');
			await expect(alpha).toBeFocused();
			await expect(alpha).toHaveCSS('outline-style', 'solid');
			await page.getByRole('option', { name: 'Unavailable', exact: true }).hover();
			await expect(alpha).toHaveCSS('outline-style', 'none');
			await beta.hover();
			await expect(beta).toHaveCSS('border-radius', '4px');
			await expect(beta).toHaveCSS('height', '22px');
			await expect(alpha).toHaveCSS('outline-style', 'none');
			await expect(beta).toHaveAttribute('aria-selected', scheme === 'light' ? 'false' : 'true');
			await alpha.press('Shift');
			await expect(alpha).toHaveCSS('outline-style', 'none');
			await page.keyboard.press('ArrowUp');
			await expect(alpha).toBeFocused();
			await expect(alpha).toHaveCSS('outline-style', 'solid');
			await page.keyboard.press('End');
			await expect(beta).toBeFocused();
			await page.keyboard.press('Enter');
			await expect(trigger).toBeFocused();
			await expect(trigger).toHaveAttribute('aria-expanded', 'false');
			await expect(trigger).toHaveText('Beta');
			await expect(page.getByRole('status', { name: 'Selection' })).toHaveText('beta');
		}
	});
});
