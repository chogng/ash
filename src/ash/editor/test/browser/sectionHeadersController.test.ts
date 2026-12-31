import { registerTestCodeEditorFeatures } from '../../../../../test/fixtures/codeEditorFeatures.js';
import { after as afterCodeFeatures } from 'mocha';
import './testEditorDom.js';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import { Event, Emitter } from '../../../base/common/event.js';
import type { ICodeEditor } from '../../browser/editorBrowser.js';
import type { View } from '../../browser/view.js';
import { Range } from '../../common/core/range.js';
import { TextModel } from '../../common/model/textModel.js';
import { SectionHeadersController } from '../../contrib/sectionHeaders/browser/sectionHeadersController.js';
import { createTestLanguageConfigurationService } from '../common/modes/testLanguageConfigurationService.js';

test('section headers scan only visible chunks and reuse text candidates on token and layout events', () => {
	const lines = Array.from({ length: 100_000 }, () => 'const value = 1;');
	lines[95_004] = '// #region -- Visible --';
	using model = new TextModel(lines.join('\n'));
	model.setLanguage('javascript');
	using configurations = createTestLanguageConfigurationService();
	using layout = new Emitter<void>();
	const root = document.createElement('div');
	for (let index = 95_000; index < 95_010; index++) {
		const line = document.createElement('div');
		line.className = 'view-line';
		line.dataset.logicalLineIndex = String(index);
		root.append(line);
	}
	const view = { textModel: model, domNode: { domNode: root }, onDidChangeLayout: layout.event } as unknown as View;
	const editor = { getOption: () => ({ enabled: false }), onDidChangeConfiguration: Event.None, createDecorationsCollection: () => ({ clear() { }, set() { } }) } as unknown as ICodeEditor;
	const getLineContent = model.getLineContent;
	let reads = 0;
	model.getLineContent = line => { reads++; return getLineContent.call(model, line); };
	try {
		using controller = new SectionHeadersController(view, model, editor, configurations, () => ({ findRegionSectionHeaders: true, findMarkSectionHeaders: false, markSectionHeaderRegex: '' }));
		const header = root.children[4]!;
		assert.equal(header.getAttribute('data-section-header'), 'true');
		assert.ok(reads < 400, `${reads} line reads for a ten-line viewport`);
		reads = 0;
		const observer = new document.defaultView!.MutationObserver(() => { });
		observer.observe(root, { attributes: true, subtree: true });
		layout.fire();
		model.tokenization.setSemanticTokens(null, false);
		layout.fire();
		assert.equal(observer.takeRecords().length, 0, 'Unchanged rows must not rewrite marker attributes');
		observer.disconnect();
		assert.equal(reads, 0, 'unchanged text is not scanned again for token/layout notifications');
		model.applyOperations([{ range: new Range(95_005, 1, 95_005, model.getLineMaxColumn(95_005)), text: '// ordinary comment' }]);
		assert.equal(header.hasAttribute('data-section-header'), false, 'content edits invalidate the visible candidates');
		assert.ok(reads < 500);
		reads = 0;
		root.children[0]!.setAttribute('data-logical-line-index', '0');
		layout.fire();
		assert.equal(root.children[0]!.classList.contains('section-header'), false);
		assert.ok(reads < 500, 'folded gaps are not scanned');
	} finally {
		model.getLineContent = getLineContent;
	}
});

const codeFeatures = registerTestCodeEditorFeatures();
afterCodeFeatures(() => codeFeatures.dispose());

test('minimap scans discard an edited revision before publishing headers', async () => {
	using model = new TextModel('// #region Old\n' + 'x\n'.repeat(50_000) + '// #region Tail');
	model.setLanguage('javascript');
	using configurations = createTestLanguageConfigurationService();
	using layout = new Emitter<void>();
	const view = { textModel: model, domNode: { domNode: document.createElement('div') }, onDidChangeLayout: layout.event } as unknown as View;
	const published: string[][] = [];
	let complete!: () => void;
	const ready = new Promise<void>(resolve => complete = resolve);
	const editor = {
		getOption: () => ({ enabled: true, showRegionSectionHeaders: true }),
		onDidChangeConfiguration: Event.None,
		createDecorationsCollection: () => ({
			clear() { },
			set(items: { options: { minimap: { sectionHeaderText: string; }; }; }[]) {
				published.push(items.map(item => item.options.minimap.sectionHeaderText));
				complete();
			},
		}),
	} as unknown as ICodeEditor;
	const read = model.getLineContent.bind(model);
	let queued = false;
	model.getLineContent = line => {
		if (!queued) {
			queued = true;
			queueMicrotask(() => model.applyOperations([{ range: new Range(1, 12, 1, 15), text: 'New' }]));
		}
		return read(line);
	};
	let reads = 0;
	// An earlier listener can publish tokens or reflow the viewport before
	// the header contribution receives the corresponding content event.
	using early = model.onDidChangeContent(() => {
		model.tokenization.setSemanticTokens(null, false);
		layout.fire();
	});
	using controller = new SectionHeadersController(view, model, editor, configurations, () => {
		reads++;
		return { findRegionSectionHeaders: true, findMarkSectionHeaders: false, markSectionHeaderRegex: '' };
	});
	await ready;
	assert.deepEqual(published, [['New', 'Tail']]);
	reads = 0;
	model.applyOperations([{ range: new Range(1, 12, 1, 15), text: 'Next' }]);
	assert.equal(reads, 0, 'the new revision does not start a scan inside the edit');
});
