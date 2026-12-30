import type { IResourceEditorInput, IEditorPane } from '../../../../common/editor.js';
import assert from 'node:assert/strict';
import { test, suiteTeardown } from 'mocha';
import { JSDOM } from 'jsdom';
import { DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { ICodeEditorService } from '../../../../../editor/browser/services/codeEditorService.js';
import { TextModel } from '../../../../../editor/common/model/textModel.js';
import { Range } from '../../../../../editor/common/core/range.js';
import { URI } from '../../../../../base/common/uri.js';
import { TextEditorSelectionSource } from '../../../../../platform/editor/common/editor.js';
import { IEditorService, type EditorOpenOptions, type EditorOpenTarget } from '../../common/editorService.js';
import { emptyEditorServiceState } from '../../../../test/common/testEditorService.js';

const environment = new JSDOM('<!doctype html><body></body>');
environment.window.HTMLCanvasElement.prototype.getContext = () => null;
for (const [name, value] of Object.entries({
	window: environment.window,
	document: environment.window.document,
	Node: environment.window.Node,
	Element: environment.window.Element,
	HTMLElement: environment.window.HTMLElement,
	Event: environment.window.Event,
})) {
	Object.defineProperty(globalThis, name, { configurable: true, value });
}
suiteTeardown(() => environment.window.close());

const { createTestCodeEditor } = await import('../../../../../editor/test/browser/testCodeEditor.js');
const { CodeEditorService } = await import('../../browser/codeEditorService.js');

function paneWithControl(getControl: IEditorPane['getControl']): IEditorPane {
	return { getControl } as IEditorPane;
}

test('active code editor follows the pane control when two editors share a model', () => {
	using resources = new DisposableStore();
	const services = resources.add(new InstantiationService());
	let control: ReturnType<IEditorPane['getControl']>;
	services.registerInstance(IEditorService, {
		...emptyEditorServiceState,
		get activeEditorPane() { return paneWithControl(() => control); },
	});
	services.registerSingleton(ICodeEditorService, () => services.createInstance(CodeEditorService));
	const service = services.get(ICodeEditorService);
	using model = new TextModel('shared');
	const firstContainer = document.createElement('div');
	const secondContainer = document.createElement('div');
	document.body.append(firstContainer, secondContainer);
	const options = {
		model,
		lineHeight: 20,
		instantiationService: services,
	};
	const first = resources.add(createTestCodeEditor({ ...options, container: firstContainer }));
	const second = resources.add(createTestCodeEditor({ ...options, container: secondContainer }));
	control = first;
	assert.equal(service.getActiveCodeEditor()?.getId(), first.getId());
	control = second;
	assert.equal(service.getActiveCodeEditor()?.getId(), second.getId());
	const diff = { getId: () => 'diff', getOriginalEditor: () => first, getModifiedEditor: () => second };
	service.addDiffEditor(diff);
	control = diff;
	assert.equal(service.getActiveCodeEditor(), second);
	second.dispose();
	assert.equal(service.getActiveCodeEditor(), null);
	service.removeDiffEditor(diff);
	control = first;
	assert.equal(service.getActiveCodeEditor()?.getId(), first.getId());
	control = undefined;
	assert.equal(service.getActiveCodeEditor(), null);
});

test('navigation within the modified side stays in the active diff unless opening to the side', async () => {
	using resources = new DisposableStore();
	const services = resources.add(new InstantiationService());
	const targets: (EditorOpenTarget | undefined)[] = [];
	services.registerInstance(IEditorService, {
		...emptyEditorServiceState,
		activeEditorPane: paneWithControl(() => diff),
		async openEditor(_input, _options, target) { targets.push(target); },
	});
	services.registerSingleton(ICodeEditorService, () => services.createInstance(CodeEditorService));
	const service = services.get(ICodeEditorService);
	using model = new TextModel('before\nafter');
	const container = document.createElement('div');
	document.body.append(container);
	resources.add(toDisposable(() => container.remove()));
	const original = resources.add(createTestCodeEditor({ container, model, instantiationService: services }));
	const modified = resources.add(createTestCodeEditor({ container, model, instantiationService: services }));
	const diff = { getId: () => 'diff', getOriginalEditor: () => original, getModifiedEditor: () => modified };
	service.addDiffEditor(diff);
	const request = { resource: model.uri, options: { selection: new Range(2, 1, 2, 4) } };
	assert.equal(await service.openCodeEditor(request, modified), modified);
	assert.equal(modified.getSelection()?.startLineNumber, 2);
	assert.equal(modified.getSelection()?.endColumn, 4);
	assert.deepEqual(targets, []);
	assert.equal(await service.openCodeEditor(request, modified, true), null);
	await service.openCodeEditor(request, original);
	await service.openCodeEditor({ ...request, resource: URI.file('/other.ts') }, modified);
	assert.deepEqual(targets, ['sideGroup', 'activeGroup', 'activeGroup']);
	service.removeDiffEditor(diff);
});

test('code editor services require their host and keep registrations within its scope', () => {
	using first = new InstantiationService();
	assert.throws(() => first.createInstance(CodeEditorService), /Unknown service: editorService/);
	using second = new InstantiationService();
	for (const services of [first, second]) {
		services.registerInstance(IEditorService, emptyEditorServiceState);
		services.registerSingleton(ICodeEditorService, () => services.createInstance(CodeEditorService));
	}
	assert.notEqual(first.get(ICodeEditorService), second.get(ICodeEditorService));
	first.dispose();
	assert.equal(second.get(ICodeEditorService).getActiveCodeEditor(), null);
});

test('code editor resource opening reaches the Workbench group with its selection and focus preferences', async () => {
	using resources = new DisposableStore();
	const services = resources.add(new InstantiationService());
	const requests: Array<{ input: IResourceEditorInput; options: EditorOpenOptions; target: EditorOpenTarget; }> = [];
	services.registerInstance(IEditorService, {
		...emptyEditorServiceState,
		openEditor: async (input, options = {}, target = 'activeGroup') => {
			requests.push({ input, options, target });
			if (!options.preserveFocus) control.focus();
			return paneWithControl(() => control);
		},
	});
	services.registerSingleton(ICodeEditorService, () => services.createInstance(CodeEditorService));
	const service = services.get(ICodeEditorService);
	using model = new TextModel('shared');
	const container = document.createElement('div');
	const source = document.createElement('button');
	document.body.append(container, source);
	resources.add(toDisposable(() => { container.remove(); source.remove(); }));
	const control = resources.add(createTestCodeEditor({ container, model, instantiationService: services }));
	source.focus();
	const resource = URI.file('/workspace/src/main.ts');
	const editor = await service.openCodeEditor({ resource, options: { pinned: true, preserveFocus: true, selection: { startLineNumber: 12, startColumn: 7, endLineNumber: 13, endColumn: 2 } } }, null, true);
	assert.equal(editor, control);
	assert.equal(requests[0]?.input.resource, resource);
	assert.equal(requests[0]?.target, 'sideGroup');
	assert.deepEqual(requests[0]?.options.selection, new Range(12, 7, 13, 2));
	assert.equal(requests[0]?.options.pinned, true);
	assert.equal(requests[0]?.options.preserveFocus, true);
	assert.equal(requests[0]?.options.selectionSource, TextEditorSelectionSource.NAVIGATION);
	assert.equal(document.activeElement, source);
	await service.openCodeEditor({ resource }, null);
	assert.equal(service.getFocusedCodeEditor(), control);
	assert.equal(requests[1]?.target, 'activeGroup');
});
