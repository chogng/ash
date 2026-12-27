import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { EditorPartInPartGridContext, EditorPartMovableContext } from '../../../../common/contextkeys.js';
import { PART_GRID_TOP_STRIP_CLASS } from '../../../../browser/parts/editor/partGridClass.js';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { test } from 'mocha';
import type { IDimension } from '../../../../../base/browser/dom.js';
import { getWindowById } from '../../../../../base/browser/window.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { installEditorTestDom } from '../../../../../editor/test/browser/editorTestGlobals.js';
import type { IEditorPart } from '../../../../browser/parts/editor/editorPart.js';
import { PartGrid } from '../../../../browser/parts/partGrid/partGrid.js';
import { ChatWindowGrid } from '../../../../contrib/chatWindow/browser/chatWindowGrid.js';
import { ChatWindowLayoutMode, ChatWindowTerminalPosition } from '../../../../contrib/chatWindow/common/chatWindowLayout.js';

ensureNoDisposablesAreLeakedInTestSuite();

function createPart(document: Document) {
	const domNode = document.createElement('div');
	const title = document.createElement('div');
	title.className = PART_GRID_TOP_STRIP_CLASS;
	title.draggable = true;
	domNode.append(title, document.createElement('input'));
	let size: IDimension = { width: 0, height: 0 };
	const part = { domNode, groups: [{ inputs: ['file'] }], layout(dimension: IDimension) { size = dimension; } } as unknown as IEditorPart;
	return { part, title, get size() { return size; } };
}

test('PartGrid moves live parts while keeping focus, inner sashes, edge order and dimensions', () => {
	const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://ash.test' });
	using globals = installEditorTestDom(dom, ['Node', 'Element', 'HTMLElement', 'Event', 'MouseEvent']);
	const { document } = dom.window;
	try {
		const chat = createPart(document);
		const main = createPart(document);
		const terminal = createPart(document);
		const first = createPart(document);
		const second = createPart(document);
		using keys = new ContextKeyService();
		using chatScope = keys.createScoped(chat.part.domNode);
		using mainScope = keys.createScoped(main.part.domNode);
		using terminalScope = keys.createScoped(terminal.part.domNode);
		using firstScope = keys.createScoped(first.part.domNode);
		using secondScope = keys.createScoped(second.part.domNode);
		using host = new ChatWindowGrid(document.body, chat.part, main.part, terminal.part, keys);
		for (const part of [chat.part, main.part, terminal.part]) {
			assert.equal(PartGrid.findPart(part), host.partGrid);
			assert.equal(keys.getContext(part.domNode).getValue(EditorPartInPartGridContext.key), true);
			assert.equal(keys.getContext(part.domNode).getValue(EditorPartMovableContext.key), false);
		}
		host.layout({ width: 1200, height: 900 });
		host.showMain();
		host.setChatVisible(false);
		assert.equal(main.size.width, 1200);
		assert.equal(main.size.height, 900);
		host.setTerminalsVisible(true);
		host.hideMain();
		assert.equal(terminal.size.width, 1200);
		assert.equal(terminal.size.height, 900);
		host.setChatVisible(true);
		host.showMain();
		assert.ok(chat.size.width > 0 && main.size.width < 1200);
		host.setTerminalPosition(ChatWindowTerminalPosition.UnderEditor);
		const grid = host.partGrid;
		const sash = grid.element.querySelector('.ash-chat-window-terminal-split .ash-sash');
		assert.ok(sash);
		grid.addPart(first.part, { edge: 'left' }, 250);
		grid.addPart(second.part, { edge: 'bottom' }, 210);
		const input = first.part.domNode.querySelector('input')!;
		input.focus();
		grid.moveCell(first.part, { edge: 'right' });
		assert.equal(PartGrid.findPart(first.part), grid);
		assert.equal(firstScope.getValue(EditorPartMovableContext.key), true);
		assert.deepEqual(grid.createdParts, [second.part, first.part]);
		assert.equal(document.activeElement, input);
		assert.equal(first.size.width, 250);
		assert.equal(second.size.height, 210);
		assert.equal(first.part.domNode.dataset.partGridEdge, 'right');
		assert.equal(grid.element.querySelector('.ash-chat-window-terminal-split .ash-sash'), sash);
		host.setLayoutMode(ChatWindowLayoutMode.Stacked);
		assert.equal(first.size.width, 250);
		assert.equal(document.activeElement, input);
		grid.removeCell(first.part);
		assert.equal(PartGrid.findPart(first.part), undefined);
		assert.equal(firstScope.getValue(EditorPartInPartGridContext.key), false);
		assert.equal(firstScope.getValue(EditorPartMovableContext.key), false);
		assert.equal(mainScope.getValue(EditorPartInPartGridContext.key), true);
		assert.equal(grid.element.contains(first.part.domNode), false);
		assert.equal(second.size.width, 1200);
		host.dispose();
		assert.equal(PartGrid.findPart(main.part), undefined);
		assert.equal(PartGrid.findPart(second.part), undefined);
		assert.equal(mainScope.getValue(EditorPartInPartGridContext.key), false);
		assert.equal(secondScope.getValue(EditorPartMovableContext.key), false);
	} finally {
		getWindowById(1)?.disposables.dispose();
		dom.window.close();
	}
});

test('PartGrid title drag previews the target, cancels on Escape and leaves tabs alone', () => {
	const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://ash.test' });
	using globals = installEditorTestDom(dom, ['Node', 'Element', 'HTMLElement', 'Event', 'MouseEvent']);
	const { document } = dom.window;
	try {
		using keys = new ContextKeyService();
		using grid = new PartGrid(document.body, keys);
		const center = createPart(document);
		const { part, title } = createPart(document);
		grid.arrange(() => grid.partCell(center.part));
		grid.layout(900, 600);
		grid.addPart(part, { edge: 'left' }, 250);
		grid.element.getBoundingClientRect = () => new dom.window.DOMRect(0, 0, 900, 600);
		const tab = document.createElement('div');
		tab.setAttribute('role', 'tab');
		title.append(tab);
		const pointer = (target: EventTarget, type: string, x: number) => {
			const event = new dom.window.MouseEvent(type, { bubbles: true, clientX: x, clientY: 200, cancelable: true });
			Object.defineProperties(event, { isPrimary: { value: true }, pointerId: { value: 1 } });
			target.dispatchEvent(event);
		};
		for (const source of [tab, title]) {
			pointer(source, 'pointerdown', 100);
			pointer(document, 'pointermove', 895);
			assert.equal(!!grid.element.querySelector('[data-edge="right"]'), source === title);
			document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape' }));
			pointer(document, 'pointerup', 895);
			assert.equal(part.domNode.dataset.partGridEdge, 'left');
			assert.equal(grid.element.querySelector('[data-edge]'), null);
		}
		pointer(title, 'pointerdown', 100);
		pointer(document, 'pointermove', 895);
		pointer(document, 'pointerup', 895);
		assert.equal(part.domNode.dataset.partGridEdge, 'right');
	} finally {
		getWindowById(1)?.disposables.dispose();
		dom.window.close();
	}
});

test('Nested parts keep their parent share after a merge and transfer failures roll back', async () => {
	const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://ash.test' });
	using globals = installEditorTestDom(dom, ['Node', 'Element', 'HTMLElement', 'Event', 'MouseEvent']);
	const { document } = dom.window;
	try {
		using keys = new ContextKeyService();
		using grid = new PartGrid(document.body, keys);
		grid.arrange(() => grid.partCell(createPart(document).part));
		grid.layout(1200, 800);
		const parent = createPart(document);
		const below = createPart(document);
		const other = createPart(document);
		const failure = new Error('Move vetoed');
		let veto = true;
		const errors: unknown[] = [];
		const makeGroup = (inputs: string[]) => ({
			inputs,
			moveEditorTo: async (input: string, target: { inputs: string[]; }, index: number) => {
				if (input === 'two' && veto) throw failure;
				inputs.splice(inputs.indexOf(input), 1);
				target.inputs.splice(index, 0, input);
			},
			focus() { },
		});
		const source = makeGroup(['one', 'two']);
		const destination = makeGroup(['three']);
		Object.assign(parent.part, { groups: [source] });
		Object.assign(below.part, { activeGroup: destination });
		grid.setPartFactory({
			accepts: () => true,
			reportError: error => errors.push(error),
			createPart: () => { throw new Error('Merging must reuse the destination'); },
			removeIfEmpty: part => { if (!part.groups.some(group => group.inputs.length)) grid.removeCell(part); },
		});
		grid.addPart(parent.part, { edge: 'right' }, 400);
		grid.addPart(below.part, { edge: 'bottom', reference: parent.part }, 300);
		grid.addPart(other.part, { edge: 'top', reference: parent.part }, 200);
		assert.equal(below.size.width, 400);
		assert.equal(other.size.height, 200);
		await grid.mergeCell(parent.part, below.part);
		assert.deepEqual(errors, [failure]);
		assert.deepEqual(destination.inputs, ['three']);
		assert.deepEqual(source.inputs, ['one', 'two']);
		assert.equal(grid.createdParts.length, 3);
		veto = false;
		await grid.mergeCell(parent.part, below.part);
		assert.deepEqual(destination.inputs, ['three', 'one', 'two']);
		assert.deepEqual(grid.createdParts, [below.part, other.part]);
		assert.deepEqual(grid.createState(part => part === below.part ? 'below' : 'other'), [
			{ edge: 'right', size: 400, reference: undefined, editors: 'below' },
			{ edge: 'top', size: 200, reference: 0, editors: 'other' },
		]);
		assert.equal(below.size.width, 400);
		assert.equal(below.size.height, 600);
	} finally {
		getWindowById(1)?.disposables.dispose();
		dom.window.close();
	}
});

test('Chat window saves resized outer and terminal boundaries and keeps the editor share when changing docks', () => {
	const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://ash.test' });
	using globals = installEditorTestDom(dom, ['Node', 'Element', 'HTMLElement', 'Event', 'MouseEvent']);
	const { document } = dom.window;
	try {
		const chat = createPart(document), main = createPart(document), terminal = createPart(document), edge = createPart(document);
		using keys = new ContextKeyService();
		using host = new ChatWindowGrid(document.body, chat.part, main.part, terminal.part, keys);
		host.layout({ width: 1200, height: 900 });
		host.showMain();
		host.setTerminalsVisible(true);
		host.restoreSizes({ main: 500, terminals: 230 });
		assert.deepEqual(host.sizes, { main: 500, terminals: 230 });
		host.setTerminalPosition(ChatWindowTerminalPosition.UnderEditor);
		assert.equal(terminal.size.width, 500);
		assert.equal(terminal.size.height, 230);
		assert.equal(chat.size.height, 900);
		host.setTerminalPosition(ChatWindowTerminalPosition.FullWidth);
		host.partGrid.addPart(edge.part, { edge: 'right' }, 300);
		const press = (name: string, key: string) => {
			const sash = document.querySelector('.ash-' + name + ' > .ash-split-view > .ash-sash')!;
			sash.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key, bubbles: true }));
		};
		press('part-grid-edge-split', 'ArrowLeft');
		press('chat-window-terminal-split', 'ArrowUp');
		assert.ok(edge.size.width > 300);
		assert.ok(terminal.size.height > 230);
		assert.equal(host.partGrid.createState(() => 'edge')[0]!.size, edge.size.width);
		const height = terminal.size.height;
		host.setTerminalsVisible(false);
		host.setTerminalsVisible(true);
		assert.equal(terminal.size.height, height);
		host.setLayoutMode(ChatWindowLayoutMode.Stacked);
		assert.equal(terminal.size.height, height);
		assert.equal(main.size.width, chat.size.width);
		assert.equal(main.size.height + chat.size.height + terminal.size.height, 900);
	} finally {
		getWindowById(1)?.disposables.dispose();
		dom.window.close();
	}
});
