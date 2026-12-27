import { ContextKeyService } from '../../../contextkey/browser/contextKeyService.js';
import { InstantiationService } from '../../../instantiation/common/instantiationService.js';
import { IConfigurationService } from '../../../configuration/common/configuration.js';
import assert from 'node:assert/strict';
import { test, suite } from 'mocha';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { JSDOM } from 'jsdom';
import { InMemoryConfigurationService } from '../../../configuration/common/inMemoryConfigurationService.js';
import { Extensions as ConfigurationExtensions, type IConfigurationRegistry } from '../../../configuration/common/configurationRegistry.js';
import { Registry } from '../../../registry/common/platform.js';
import { ListConfiguration, WorkbenchTable, WorkbenchList, WorkbenchObjectTree, WorkbenchCompressibleAsyncDataTree, type WorkbenchCompressibleAsyncDataTreeOptions, type ResourceOpenEvent } from '../../browser/listService.js';
import { h } from '../../../../base/browser/dom.js';
import type { IListElementRenderDetails } from '../../../../base/browser/ui/list/list.js';

const configurationRegistry = Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration);

interface TestItem {
	readonly id: string;
}

test('WorkbenchObjectTree projects dynamic children into a native log and tracks nested focus by identity', () => {
	const dom = new JSDOM('<!doctype html><body><div><div role="log"></div></div></body>');
	using configuration = new InMemoryConfigurationService();
	const viewport = dom.window.document.querySelector('div')!;
	const host = viewport.querySelector('div')!;
	const rows = new Map<string, HTMLElement>();
	using tree = new WorkbenchObjectTree<TestItem>(host, {
		configurationService: configuration,
		modelOptions: { identityProvider: { getId: item => item.id } },
		supportDynamicHeights: true, viewport, userSelection: true, getHeight: () => 20,
		renderRow: item => {
			let row = rows.get(item.id);
			if (!row) {
				row = h(host.ownerDocument, 'div', {}, h(host.ownerDocument, 'button', {}, item.id));
				rows.set(item.id, row);
			}
			return row;
		},
		disposeItem: id => rows.delete(id),
	});
	const render = (top: number) => { viewport.scrollTop = top; tree.layout(39); };
	const request = { element: { id: 'request' }, collapsible: false, children: [{ element: { id: 'reply' } }] };
	tree.setChildren([request, { element: { id: 'next' } }]);
	render(0);
	assert.equal(tree.model.getParent('reply')?.element, request.element);
	assert.equal(tree.collapse('request'), false);
	assert.equal(tree.hasUnrenderedNeighbor('reply', 'next'), true);
	assert.equal(host.getAttribute('role'), 'log');
	assert.equal(host.querySelector('[role="treeitem"], .ash-list-row, .ash-scrollbar-viewport'), null);
	const button = rows.get('reply')!.querySelector('button')!;
	button.focus();
	assert.equal(tree.focus?.id, 'reply');
	assert.equal(host.hasAttribute('aria-activedescendant'), false);
	tree.withScrollAnchorAtBottom(() => tree.measureRows(500, [['reply', 45]]));
	assert.equal(tree.contentHeight, 85);
	assert.equal(tree.elementAt(64)?.id, 'reply');
	assert.equal(tree.getElementTop('next'), 65);
	tree.setChildren([{ element: { id: 'earlier' } }, request, { element: { id: 'next' } }]);
	render(0);
	assert.equal(tree.focus?.id, 'reply');
	assert.equal(tree.indexOfId('reply'), 2);
	assert.equal(tree.getElementTop('next'), 85);
	assert.equal(host.ownerDocument.activeElement, button);
	tree.setNodeChildren('request', [{ element: { id: 'replacement' } }]);
	render(40);
	assert.equal(tree.focus, undefined);
	assert.equal(rows.has('reply'), false);
	assert.equal(tree.elementAt(40)?.id, 'replacement');
	assert.equal(tree.contentHeight, 80);
	dom.window.close();
});

test('WorkbenchObjectTree owns native row measurements, scroll anchors, sticky headers and Tab across gaps', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		const document = dom.window.document;
		using configuration = new InMemoryConfigurationService();
		const rows = new Map<string, HTMLElement>();
		using tree = new WorkbenchObjectTree<TestItem>(document.body, {
			configurationService: configuration,
			modelOptions: { identityProvider: { getId: item => item.id } },
			supportDynamicHeights: true, getHeight: () => 20,
			renderRow: item => {
				const previous = rows.get(item.id);
				if (previous) return previous;
				const button = h(document, 'button', {}, item.id);
				const row = h(document, 'div', {}, button);
				row.style.marginBottom = '4px';
				row.getBoundingClientRect = () => new dom.window.DOMRect(0, 0, 200, 26);
				Object.defineProperty(button, 'getClientRects', { value: () => [row.getBoundingClientRect()] });
				rows.set(item.id, row);
				return row;
			},
			disposeItem: id => rows.delete(id),
		});
		const viewport = tree.scrollElement;
		Object.defineProperties(viewport, { clientHeight: { value: 15 }, scrollHeight: { value: 100 } });
		Object.defineProperty(tree.element, 'clientWidth', { value: 200 });
		tree.element.style.paddingTop = '5px';
		const items = ['a', 'b', 'c'].map(id => ({ id }));
		tree.setChildren(items.map(element => ({ element })));
		tree.layout(15);
		tree.layoutViewport();
		assert.equal(tree.getElementTop('b'), 35);
		assert.deepEqual(tree.getViewportAnchor(), { id: 'a', viewportTop: 5 });
		assert.deepEqual(tree.getStickyScrollState(items), { index: -1, pinned: false });
		const button = rows.get('a')!.querySelector('button')!;
		button.focus();
		assert.equal(rows.has('b'), false);
		button.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
		assert.equal(tree.focus?.id, 'b');
		assert.equal(tree.scrollTop, 35);
		assert.deepEqual(tree.getViewportAnchor('bottom'), { id: 'b', viewportTop: 0 });
		assert.deepEqual(tree.getStickyScrollState(items), { index: 1, pinned: false });
		tree.scrollTop = 40;
		assert.deepEqual(tree.getStickyScrollState(items), { index: 1, pinned: true });
		tree.layoutViewport({ id: 'c', viewportTop: 2 });
		assert.equal(tree.scrollTop, 63);
		assert.equal(rows.has('c'), true);
		tree.scrollTop = 0;
		assert.equal(rows.has('a'), true);
		assert.equal(rows.has('c'), false);
	} finally { dom.window.close(); }
});

test('Platform List owns and validates its shared interaction configuration', () => {
	assert.equal(configurationRegistry.owns(ListConfiguration.openMode), true);
	const openMode = configurationRegistry.getConfiguration(ListConfiguration.openMode);
	assert.ok(openMode);
	assert.equal(openMode.defaultValue, 'singleClick');
	assert.equal(openMode.parse('doubleClick'), 'doubleClick');
	assert.throws(() => openMode.parse('hover'), /Unknown list open mode/);
	assert.equal(configurationRegistry.owns(ListConfiguration.treeExpandMode), true);
	const treeExpandMode = configurationRegistry.getConfiguration(ListConfiguration.treeExpandMode);
	assert.ok(treeExpandMode);
	assert.equal(treeExpandMode.defaultValue, 'singleClick');
	assert.equal(treeExpandMode.parse('doubleClick'), 'doubleClick');
	assert.throws(() => treeExpandMode.parse('hover'), /Unknown tree expand mode/);
	const indent = configurationRegistry.getConfiguration(ListConfiguration.treeIndent)!;
	assert.equal(indent.defaultValue, 8);
	for (const invalid of [3, 41, NaN, Infinity, '8']) assert.throws(() => indent.parse(invalid), /between 4 and 40/);
	const guides = configurationRegistry.getConfiguration(ListConfiguration.treeRenderIndentGuides)!;
	assert.equal(guides.defaultValue, 'onHover');
	assert.throws(() => guides.parse('hover'), /Unknown tree indent guide mode/);
	const smoothScrolling = configurationRegistry.getConfiguration(ListConfiguration.smoothScrolling)!;
	assert.equal(smoothScrolling.defaultValue, false);
	assert.equal(smoothScrolling.parse(true), true);
	assert.equal(smoothScrolling.parse(false), false);
	for (const invalid of [0, 1, 'true', null]) assert.throws(() => smoothScrolling.parse(invalid), /must be a boolean/);
});

test('Workbench tree settings update retained rows and highlight only the selected branch', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using configuration = new InMemoryConfigurationService();
	using tree = new WorkbenchObjectTree<TestItem>(dom.window.document.body, {
		configurationService: configuration,
		modelOptions: { identityProvider: { getId: item => item.id } },
		reuseRows: true,
		renderElement: item => {
			const label = h(dom.window.document, 'span');
			label.textContent = item.id;
			return label;
		},
	});
	tree.setChildren([
		{ element: { id: 'first' }, collapsed: false, children: [{ element: { id: 'child' } }] },
		{ element: { id: 'second' }, collapsed: false, children: [{ element: { id: 'other' } }] },
	]);
	const child = tree.domNode.querySelector<HTMLElement>('[data-tree-id="child"].ash-tree-row')!;
	tree.setSelection(['child']);
	assert.deepEqual([...tree.domNode.querySelectorAll<HTMLElement>('.ash-tree-indent-guide.active')].map(guide => guide.dataset.treeParentId), ['first']);
	await configuration.updateValue(ListConfiguration.treeIndent, 20);
	await configuration.updateValue(ListConfiguration.treeRenderIndentGuides, 'none');
	assert.equal(tree.element.style.getPropertyValue('--ash-tree-indent'), '20px');
	assert.ok(tree.element.classList.contains('ash-tree-indent-guides-none'));
	assert.equal(tree.domNode.querySelector('[data-tree-id="child"].ash-tree-row'), child);
	assert.equal(tree.selection[0]?.id, 'child');
	tree.setFocus('second');
	assert.equal(tree.domNode.querySelectorAll('.ash-tree-indent-guide.active').length, 2);
	tree.collapse('second');
	assert.deepEqual([...tree.domNode.querySelectorAll<HTMLElement>('.ash-tree-indent-guide.active')].map(guide => guide.dataset.treeParentId), ['first']);
	dom.window.close();
});

test('Workbench trees apply smooth scrolling at creation and on setting changes while respecting a widget override', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using configuration = new InMemoryConfigurationService();
	await configuration.updateValue(ListConfiguration.smoothScrolling, true);
	const options = {
		configurationService: configuration,
		getHeight: () => 22,
		modelOptions: { identityProvider: { getId: (item: TestItem) => item.id } },
		renderElement: (item: TestItem) => { const label = h(dom.window.document, 'span'); label.textContent = item.id; return label; },
	};
	using configured = new WorkbenchObjectTree<TestItem>(dom.window.document.body, options);
	using overridden = new WorkbenchObjectTree<TestItem>(dom.window.document.body, { ...options, smoothScrolling: false });
	const viewports = [configured, overridden].map(tree => {
		const viewport = tree.domNode.querySelector<HTMLElement>('.ash-scrollbar-viewport')!;
		Object.defineProperties(viewport, { clientWidth: { value: 100 }, clientHeight: { value: 100 }, scrollHeight: { value: 2_200 } });
		tree.setChildren(Array.from({ length: 100 }, (_, index) => ({ element: { id: String(index) } })));
		return viewport;
	});
	const wheel = () => new dom.window.WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 120 });
	for (const viewport of viewports) viewport.dispatchEvent(wheel());
	assert.deepEqual(viewports.map(viewport => viewport.scrollTop), [0, 120]);
	await configuration.updateValue(ListConfiguration.smoothScrolling, false);
	for (const viewport of viewports) viewport.dispatchEvent(wheel());
	assert.deepEqual(viewports.map(viewport => viewport.scrollTop), [120, 240]);
	await configuration.updateValue(ListConfiguration.smoothScrolling, true);
	for (const viewport of viewports) viewport.dispatchEvent(wheel());
	assert.deepEqual(viewports.map(viewport => viewport.scrollTop), [120, 360]);
	dom.window.close();
});

test('WorkbenchList leaves hosted rows in the native viewport and preserves nested keyboard focus', () => {
	const dom = new JSDOM('<!doctype html><body><div role="grid"><div role="rowgroup"></div></div></body>');
	using configurationService = new InMemoryConfigurationService();
	const viewport = dom.window.document.querySelector('div')!;
	const host = viewport.querySelector('div')!;
	const rows = new Map<string, HTMLElement>();
	using list = new WorkbenchList<string>('Rows', host, {
		configurationService,
		supportDynamicHeights: true, viewport, getId: id => id, getHeight: () => 20,
		renderRow: id => {
			let row = rows.get(id);
			if (!row) {
				row = h(host.ownerDocument, 'div', { attributes: { role: 'row' } }, h(host.ownerDocument, 'button', {}, id));
				rows.set(id, row);
			}
			return row;
		},
		disposeItem: id => rows.delete(id),
	});
	const opened: string[] = [];
	using listener = list.onDidOpen(event => opened.push(event.element));
	list.items = ['one', 'two'];
	list.layout(50);
	assert.equal(host.getAttribute('role'), 'rowgroup');
	assert.equal(host.querySelector('.ash-scrollbar-viewport, .ash-list-row'), null);
	const button = rows.get('one')!.querySelector('button')!;
	button.focus();
	list.splice(0, 0, ['zero']);
	list.layout(50);
	assert.equal(list.activeItem, 'one');
	assert.equal(host.ownerDocument.activeElement, button);
	assert.equal(button.dispatchEvent(keyboard(dom, 'ArrowDown', { cancelable: true })), true);
	assert.equal(button.dispatchEvent(keyboard(dom, 'Enter', { cancelable: true })), true);
	assert.deepEqual(opened, []);
	list.splice(1, 1);
	list.layout(50);
	assert.equal(rows.has('one'), false);
	assert.equal(list.activeItem, undefined);
	dom.window.close();
});

test('WorkbenchList opens resources once per input and follows changes to the open mode', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using configuration = new InMemoryConfigurationService();
	using list = new WorkbenchList<TestItem>('Resources', dom.window.document.body, {
		getHeight: () => 28,
		getTemplateId: () => 'resource',
	}, [{
		templateId: 'resource',
		renderTemplate: container => container,
		renderElement: (item, _index, row: HTMLElement) => { row.textContent = item.id; },
		disposeTemplate: () => { },
	}], { configurationService: configuration, getId: item => item.id });
	const first = { id: 'readme' };
	const second = { id: 'source' };
	const viewport = list.domNode.querySelector<HTMLElement>('.ash-scrollbar-viewport')!;
	Object.defineProperties(viewport, { clientWidth: { value: 200 }, clientHeight: { value: 100 } });
	list.splice(0, 0, [first, second]);
	const opens: ResourceOpenEvent<TestItem>[] = [];
	using listener = list.onDidOpen(event => opens.push(event));
	list.row(0)!.dispatchEvent(mouse(dom, 'click', { detail: 1 }));
	assertOpen(opens[0], first, false, true, false);
	list.element.dispatchEvent(keyboard(dom, 'ArrowDown'));
	assert.equal(list.activeItem, second);
	assertOpen(opens[1], second, false, true, false);
	list.element.dispatchEvent(keyboard(dom, 'Enter', { metaKey: true }));
	assertOpen(opens[2], second, true, false, true);
	list.element.dispatchEvent(keyboard(dom, ' '));
	assertOpen(opens[3], second, false, true, false);
	await configuration.updateValue(ListConfiguration.openMode, 'doubleClick');
	list.row(0)!.dispatchEvent(mouse(dom, 'click', { detail: 1 }));
	list.row(0)!.dispatchEvent(mouse(dom, 'click', { detail: 2 }));
	assert.equal(opens.length, 4);
	list.row(0)!.dispatchEvent(mouse(dom, 'dblclick', { detail: 2 }));
	assertOpen(opens[4], first, true, false, false);
	dom.window.close();
});

test('WorkbenchList recycles templates by kind and separates command focus from activation', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using configuration = new InMemoryConfigurationService();
	const disposed: string[] = [];
	const rendered: string[] = [];
	const delegate = {
		getHeight: (item: string) => item === 'group' ? 40 : 32,
		getTemplateId: (item: string) => item === 'group' ? 'heading' : 'command',
	};
	{
		using list = new WorkbenchList<string>('Actions', dom.window.document.body, delegate, ['heading', 'command'].map(templateId => ({
			templateId,
			renderTemplate(container: HTMLElement) {
				const label = h(container.ownerDocument, 'span');
				container.append(label);
				return label;
			},
			renderElement(item: string, index: number, label: HTMLElement, details?: IListElementRenderDetails) {
				label.textContent = item;
				rendered.push(`${index}-${item}-${details?.height}`);
			},
			disposeElement(item: string) { disposed.push(item); },
			disposeTemplate() { disposed.push(templateId); },
		})), {
			configurationService: configuration, selectionNavigation: false, getId: item => item,
			accessibilityProvider: { getRole: item => item === 'group' ? 'presentation' : 'option' },
		});
		const opens: string[] = [];
		using listener = list.onDidOpen(event => opens.push(event.element));
		const viewport = list.domNode.querySelector<HTMLElement>('.ash-scrollbar-viewport')!;
		Object.defineProperties(viewport, { clientWidth: { value: 200 }, clientHeight: { value: 72 } });
		list.splice(0, 0, ['group', 'first']);
		assert.equal(list.row(0)!.hasAttribute('aria-selected'), false);
		const label = list.row(1)!.firstElementChild!;
		list.element.dispatchEvent(keyboard(dom, 'ArrowDown'));
		assert.deepEqual(opens, []);
		list.element.dispatchEvent(keyboard(dom, 'Enter'));
		assert.deepEqual(opens, ['first']);
		list.splice(1, 1, ['second']);
		assert.equal(list.row(1)!.firstElementChild, label);
		assert.equal(label.textContent, 'second');
		assert.equal(list.row(1)!.getAttribute('aria-selected'), 'false');
		assert.deepEqual(rendered, ['0-group-40', '1-first-32', '1-second-32']);
		assert.deepEqual(disposed, ['first']);
	}
	assert.deepEqual(disposed.slice(1, 3).sort(), ['group', 'second']);
	assert.deepEqual(disposed.slice(3).sort(), ['command', 'heading']);
	dom.window.close();
});

test('WorkbenchList reports the measured height and reason when releasing virtual rows', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		using configuration = new InMemoryConfigurationService();
		const released = new Map<number, IListElementRenderDetails | undefined>();
		using list = new WorkbenchList<number>('Resources', dom.window.document.body, {
			getHeight: () => 24,
			getTemplateId: () => 'row',
		}, [{
			templateId: 'row',
			renderTemplate: container => container,
			renderElement: (item, _index, row: HTMLElement) => { row.textContent = String(item); },
			disposeElement: (item, _index, _row, details) => released.set(item, details),
			disposeTemplate: () => { },
		}], { configurationService: configuration });
		const viewport = list.domNode.querySelector<HTMLElement>('.ash-scrollbar-viewport')!;
		Object.defineProperties(viewport, {
			clientWidth: { value: 200 }, clientHeight: { value: 48 }, scrollHeight: { value: 2400 },
		});
		list.splice(0, 0, Array.from({ length: 100 }, (_, index) => index));
		list.updateElementHeight(0, 36);
		viewport.scrollTop = 1200;
		viewport.dispatchEvent(new dom.window.Event('scroll'));
		assert.deepEqual(released.get(0), { height: 36, onScroll: true });
		assert.equal(list.row(50)!.getAttribute('aria-setsize'), '100');
		assert.equal(list.row(50)!.getAttribute('aria-posinset'), '51');
		list.splice(50, 1, [100]);
		assert.deepEqual(released.get(50), { height: 24, onScroll: false });
	} finally { dom.window.close(); }
});

test('WorkbenchObjectTree derives preview, pinned, and side-by-side open intent', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using configuration = new InMemoryConfigurationService();
	using tree = new WorkbenchObjectTree<TestItem>(dom.window.document.body, {
		ariaLabel: 'Resources',
		configurationService: configuration,
		modelOptions: { identityProvider: { getId: (item) => item.id } },
		renderElement: (item) => {
			const label = h(dom.window.document, 'span');
			label.textContent = item.id;
			return label;
		},
	});
	const first = { id: 'readme' };
	const second = { id: 'source' };
	tree.setChildren([{ element: first }, { element: second }]);
	const opens: ResourceOpenEvent<TestItem>[] = [];
	using listener = tree.onDidOpen((event) => opens.push(event));
	const firstRow = tree.element.querySelector<HTMLElement>('[data-tree-id="readme"]')!;

	firstRow.dispatchEvent(mouse(dom, 'click', { detail: 1 }));
	assertOpen(opens[0], first, false, true, false);

	firstRow.dispatchEvent(mouse(dom, 'click', { detail: 1, ctrlKey: true }));
	assertOpen(opens[1], first, false, true, true);

	firstRow.dispatchEvent(mouse(dom, 'auxclick', { detail: 1, button: 1 }));
	assertOpen(opens[2], first, true, true, false);

	firstRow.dispatchEvent(mouse(dom, 'click', { detail: 2 }));
	assert.equal(opens.length, 3);
	firstRow.dispatchEvent(mouse(dom, 'dblclick', { detail: 2 }));
	assertOpen(opens[3], first, true, false, false);

	tree.setFocus('readme');
	tree.element.dispatchEvent(keyboard(dom, 'Enter', { metaKey: true }));
	assertOpen(opens[4], first, true, false, true);
	tree.element.dispatchEvent(keyboard(dom, ' '));
	assertOpen(opens[5], first, false, true, false);

	tree.setSelection(['source'], keyboard(dom, 'ArrowDown'));
	assertOpen(opens[6], second, false, true, false);

	await configuration.updateValue(ListConfiguration.openMode, 'doubleClick');
	firstRow.dispatchEvent(mouse(dom, 'click', { detail: 1 }));
	assert.equal(opens.length, 7);
	dom.window.close();
});

function assertOpen(event: ResourceOpenEvent<TestItem> | undefined, element: TestItem, pinned: boolean, preserveFocus: boolean, sideBySide: boolean): void {
	assert.equal(event?.element, element);
	assert.deepEqual(event?.editorOptions, { pinned, preserveFocus });
	assert.equal(event?.sideBySide, sideBySide);
}

function mouse(dom: JSDOM, type: string, init: MouseEventInit): MouseEvent {
	return new dom.window.MouseEvent(type, { bubbles: true, ...init }) as unknown as MouseEvent;
}

function keyboard(dom: JSDOM, key: string, init: KeyboardEventInit = {}): KeyboardEvent {
	return new dom.window.KeyboardEvent('keydown', { bubbles: true, key, ...init }) as unknown as KeyboardEvent;
}


suite('compressed Tree service assembly', () => {
	ensureNoDisposablesAreLeakedInTestSuite();
	test('compressed Workbench trees resolve their configuration dependency before creation', async () => {
		const dom = new JSDOM('<!doctype html><body></body>');
		try {
			using services = new InstantiationService();
			using configuration = new InMemoryConfigurationService();
			const source = { hasChildren: () => true, getChildren: () => [{ id: 'leaf' }] };
			const options: WorkbenchCompressibleAsyncDataTreeOptions<TestItem> = {
				identityProvider: { getId: item => item.id },
				renderCompressedElements: () => dom.window.document.createElement('span'),
			};
			assert.throws(() => services.createInstance(WorkbenchCompressibleAsyncDataTree<null, TestItem>, dom.window.document.body, source, options), /configurationService/);
			services.registerInstance(IConfigurationService, configuration);
			using tree = services.createInstance(WorkbenchCompressibleAsyncDataTree<null, TestItem>, dom.window.document.body, source, options);
			await tree.setInput(null);
			assert.equal(tree.getInput(), null);
		} finally { dom.window.close(); }
	});

});

test('WorkbenchTable opens the selected row with keyboard and double click and routes context menus', () => {
	const { window } = new JSDOM('<!doctype html><body></body>');
	try {
		using config = new InMemoryConfigurationService();
		using keys = new ContextKeyService();
		using table = new WorkbenchTable<string>('Test table', window.document.body, { headerRowHeight: 20, getHeight: () => 24 },
			[{ label: 'Port', weight: 1, templateId: 'text', project: value => value }],
			[{ templateId: 'text', renderTemplate: cell => cell, renderElement: (value, _, cell) => { (cell as HTMLElement).textContent = String(value); }, disposeTemplate() { } }],
			{ configurationService: config, openOnSingleClick: false }, keys);
		const viewport = table.domNode.querySelector<HTMLElement>('.ash-scrollbar-viewport')!;
		Object.defineProperties(viewport, { clientWidth: { value: 400 }, clientHeight: { value: 180 } });
		table.layout(200, 400);
		table.splice(0, 0, ['one', 'two']);
		const opened: string[] = [];
		using open = table.onDidOpen(e => opened.push(e.element));
		using menu = table.onContextMenu(e => opened.push('menu ' + e.element));
		const row = table.domNode.querySelectorAll<HTMLElement>('.ash-table-row')[1]!;
		row.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
		row.dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true }));
		row.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
		row.dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true }));
		assert.deepEqual(opened, ['two', 'two', 'menu two']);
		assert.equal(table.contextKeyService.getValue('listHasSelectionOrFocus'), true);
	} finally {
		window.close();
	}
});
