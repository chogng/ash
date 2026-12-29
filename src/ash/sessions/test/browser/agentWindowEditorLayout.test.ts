import '../../../editor/test/browser/testEditorDom.js';
import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { Orientation } from '../../../base/browser/ui/sash/sash.js';
import type { EditorWorkingSetLayout } from '../../../workbench/services/editor/common/editorWorkingSet.js';
import { URI } from '../../../base/common/uri.js';
import { EditorInputCapabilities } from '../../../workbench/common/editor.js';
import { AgentWindowEditorColumns, AgentWindowSideList, editorPaneWidth, layoutEditorRegion, planEditorTransfer, projectEditorWidth, type EditorRow, type EditorTitlebarSpace } from '../../browser/agentWindowEditorLayout.js';

suite('Agent Window editor layout', () => {
	const space: EditorTitlebarSpace = { start: 280, end: 1200, height: 44, gap: 0, controlsWidth: 64, centerMinimum: 44, padding: 12 };
	const tabs = { width: 200, height: 28 };
	const row: EditorRow = {
		bounds: { left: 600, right: 1200 }, leading: false, conversationVisible: true,
		columns: [{ bounds: { left: 600, right: 920 }, tabs }, { bounds: { left: 920, right: 1200 }, tabs }],
	};

	test('a single pixel of overflow at the caption edge moves both strips down', () => {
		const fits = layoutEditorRegion(row, { ...space, end: 1132 });
		assert.deepEqual(fits.slots, [{ offset: 0, width: 320 }, { offset: 320, width: 212 }]);
		assert.equal(fits.minimumWidth, 424);
		const clipped = layoutEditorRegion(row, { ...space, end: 1131 });
		assert.deepEqual(clipped.slots, []);
		assert.equal(clipped.visible, true, 'the empty region keeps conversation actions beside the divider');
		assert.equal(clipped.width, 531);
		assert.equal(clipped.minimumWidth, 0);
		assert.equal(layoutEditorRegion({ ...row, conversationVisible: false }, { ...space, end: 1131 }).visible, false);
	});

	test('a leading editor accounts for left controls and the gap before the conversation', () => {
		const leading = { ...row, leading: true };
		const layout = layoutEditorRegion(leading, { ...space, start: 708, gap: 4, end: 1400 });
		assert.deepEqual(layout.slots, [{ offset: 0, width: 212 }, { offset: 212, width: 276 }]);
		assert.deepEqual(layoutEditorRegion(leading, { ...space, start: 709, gap: 4, end: 1400 }).slots, []);
	});

	test('the conversation title and window actions retain their own space', () => {
		assert.equal(layoutEditorRegion(row, { ...space, start: 492 }).slots.length, 2);
		assert.equal(layoutEditorRegion(row, { ...space, start: 493 }).width, 0);
		const editorOnly = { ...row, conversationVisible: false };
		assert.equal(layoutEditorRegion(editorOnly, { ...space, start: 644 }).slots.length, 2);
		assert.equal(layoutEditorRegion(editorOnly, { ...space, start: 645 }).slots.length, 0);
	});

	test('a missing or taller strip keeps the entire row in the editor', () => {
		const first = row.columns[0]!;
		const second = row.columns[1]!;
		assert.deepEqual(layoutEditorRegion({ ...row, columns: [first, { ...second, tabs: undefined }] }, space).slots, []);
		assert.deepEqual(layoutEditorRegion(row, { ...space, height: 27 }).slots, []);
	});

	test('splitting only borrows available space and respects larger conversation minima', () => {
		assert.equal(editorPaneWidth(1016, 508, 560, 300), 560);
		assert.equal(projectEditorWidth(508, 560, { width: 508, minimumWidth: 300 }), 560);
		assert.equal(projectEditorWidth(440, 560, { width: 440, minimumWidth: 300 }), 560);
		assert.equal(projectEditorWidth(440, 560, { width: 439, minimumWidth: 300 }), undefined);
		assert.equal(projectEditorWidth(440, 560, { width: 440, minimumWidth: 340 }), undefined);
		assert.equal(projectEditorWidth(560, 560, undefined), 560);
		assert.equal(projectEditorWidth(559, 560, undefined), undefined);
	});

	test('a side list uses its own width requirement and preserves explicit positioning', () => {
		const list = new AgentWindowSideList(400);
		assert.equal(list.layout(400), false);
		assert.equal(list.presentation('left'), undefined);
		assert.equal(list.toggle(), false);
		assert.equal(list.layout(399), true);
		assert.deepEqual(list.presentation('left'), { position: 'floating', enabled: false });
		assert.equal(list.toggle(), true);
		assert.equal(list.layout(320), false);
		assert.deepEqual(list.presentation('left'), { position: 'floating', enabled: true });
		assert.equal(list.presentation('bottom'), undefined);
		assert.equal(list.presentation('floating'), undefined);
		assert.equal(list.toggle(), false);
		assert.deepEqual(list.presentation('right'), { position: 'floating', enabled: false });
		assert.equal(list.layout(400), true);
		assert.equal(list.presentation('right'), undefined);
	});

	test('only a move of every tab can reuse the source group', () => {
		const file = { resource: URI.file('/test.txt') };
		const terminal = { resource: URI.parse('vscode-terminal:/test/1'), capabilities: EditorInputCapabilities.Singleton };
		const source = [file, terminal];
		assert.deepEqual(planEditorTransfer(source, [file], false), { moveGroup: false, remaining: [terminal], incoming: [file] });
		assert.deepEqual(planEditorTransfer(source, [terminal, file], false), { moveGroup: true, remaining: [], incoming: source });
		assert.deepEqual(planEditorTransfer(source, [file], true), { moveGroup: false, remaining: source, incoming: [file] });
		assert.deepEqual(planEditorTransfer(source, source, true), { moveGroup: false, remaining: [file], incoming: source });
	});

	test('temporary stacking restores saved proportions only for the original groups', () => {
		const columns = new AgentWindowEditorColumns();
		const layout: EditorWorkingSetLayout = {
			width: 800, height: 600, orientation: Orientation.HORIZONTAL,
			root: {
				type: 'branch', size: 600, data: [
					{ type: 'leaf', data: { groupId: 1 }, size: 500 }, { type: 'leaf', data: { groupId: 2 }, size: 300 },
				]
			},
		};
		const resize = (width: number, ids = [1, 2]) => columns.resize(width, 560, ids, () => layout);
		assert.equal(resize(560), undefined);
		const stacked = resize(559)!;
		assert.equal(stacked.orientation, Orientation.VERTICAL);
		assert.deepEqual(stacked.root.data.map(leaf => leaf.size), [300, 300]);
		assert.equal(columns.preferredLayout, layout);
		assert.equal(resize(599), undefined);
		assert.equal(resize(600), layout);
		assert.deepEqual(layout.root.data.map(leaf => leaf.size), [500, 300]);
		assert.equal(resize(540)?.orientation, Orientation.VERTICAL);
		assert.equal(resize(800, [1, 3]), undefined);
		assert.equal(columns.preferredLayout, undefined);
	});
});
