import { TestWebWorkerService } from '../../../../../platform/webWorker/test/browser/testWebWorkerService.js';
import '../../../../../editor/test/browser/testEditorDom.js';
import '../../browser/quickDiff.contribution.js';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import { JSDOM } from 'jsdom';
import { ICodeEditorService } from '../../../../../editor/browser/services/codeEditorService.js';
import { AbstractCodeEditorService } from '../../../../../editor/browser/services/abstractCodeEditorService.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { ServiceCollection } from '../../../../../platform/instantiation/common/serviceCollection.js';
import { getSingletonServiceDescriptors } from '../../../../../platform/instantiation/common/extensions.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IQuickDiffEditorControllerService, IQuickDiffModelService, IQuickDiffService } from '../../common/quickDiff.js';
import { IDiffService } from '../../../../services/diff/common/diffService.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { type CancellationToken } from '../../../../../base/common/cancellation.js';
import { URI } from '../../../../../base/common/uri.js';
import { TextModel } from '../../../../../editor/common/model/textModel.js';
import { type ITextModel } from '../../../../../editor/common/model.js';
import { type IDocumentDiffProviderOptions } from '../../../../../editor/common/diff/documentDiffProvider.js';
import { InMemoryConfigurationService } from '../../../../../platform/configuration/common/inMemoryConfigurationService.js';
import { DiffTestPort } from '../../../../../editor/test/browser/services/diffTestPort.js';
import { DiffService } from '../../../../services/diff/browser/diffService.js';
import { WorkerBasedDiffProviderFactoryService } from '../../../../../editor/browser/widget/diffEditor/diffProviderFactoryService.js';
import { QuickDiffDecorator } from '../../browser/quickDiffDecorator.js';
import { QuickDiffModelService } from '../../browser/quickDiffModel.js';
import { QuickDiffService } from '../../common/quickDiffService.js';
import { createTestCodeEditor } from '../../../../../editor/test/browser/testCodeEditor.js';
import { CodeEditorConfiguration } from '../../../codeEditor/common/editorConfiguration.js';

test('Quick Diff resolves registered window services and rejects a missing diff dependency', async () => {
	using configuration = new InMemoryConfigurationService();
	using incomplete = new InstantiationService(new ServiceCollection(...getSingletonServiceDescriptors()));
	incomplete.registerInstance(IConfigurationService, configuration);
	assert.throws(() => incomplete.get(IQuickDiffModelService), /diffService/);
	using services = new InstantiationService(new ServiceCollection(...getSingletonServiceDescriptors()));
	services.registerInstance(IConfigurationService, configuration);
	services.registerInstance(IDiffService, new DiffService(new WorkerBasedDiffProviderFactoryService(new TestWebWorkerService(() => new DiffTestPort()))));
	const quickDiffService = services.get(IQuickDiffService);
	let requests = 0;
	using registration = quickDiffService.addProvider({
		id: 'test', label: 'Index',
		async provideOriginalResource(resource) {
			requests++;
			return { providerId: 'test', providerLabel: 'Index', label: 'Index', originalResource: resource, revision: 1, text: 'before' };
		},
	});
	using model = new TextModel('after', { resource: URI.file('/workspace/registered.ts') });
	using reference = services.get(IQuickDiffModelService).createModelReference(model.uri, model);
	await waitFor(() => reference.object.state.changes.length === 1);
	assert.equal(requests, 1);
});

test('Quick Diff only starts a Worker once a file differs from its baseline', async () => {
	using quickDiffService = new QuickDiffService();
	using configuration = new InMemoryConfigurationService();
	let workerStarts = 0;
	using factory = new WorkerBasedDiffProviderFactoryService(new TestWebWorkerService(() => {
		workerStarts++;
		return new DiffTestPort();
	}));
	using models = new QuickDiffModelService(quickDiffService, new DiffService(factory), configuration);
	using model = new TextModel('before', { resource: URI.file('/workspace/clean.ts') });
	using reference = models.createModelReference(model.uri, model);
	await waitFor(() => !reference.object.state.loading);
	assert.equal(workerStarts, 0);

	using registration = quickDiffService.addProvider({
		id: 'test', label: 'Index',
		async provideOriginalResource(resource) {
			return { providerId: 'test', providerLabel: 'Index', label: 'Index', originalResource: resource, revision: 1, text: 'before' };
		},
	});
	await waitFor(() => reference.object.state.comparisons[0]?.model.state.kind === 'ready');
	assert.equal(workerStarts, 0);
	model.setValue('after');
	await waitFor(() => reference.object.state.changes.length === 1);
	assert.equal(workerStarts, 1);
});

test('Quick Diff shares one resource model and projects configurable editor targets', async () => {
	const fixture = baselineFixture();
	const provider = fixture.provider;
	using quickDiffService = new QuickDiffService();
	using providerRegistration = quickDiffService.addProvider(provider);
	using configuration = new InMemoryConfigurationService();
	using modelService = new QuickDiffModelService(quickDiffService, new DiffService(new WorkerBasedDiffProviderFactoryService(new TestWebWorkerService(() => new DiffTestPort()))), configuration);
	using model = new TextModel('same\nnew\nlast', { resource: URI.file('/workspace/src/file.ts') });
	const firstReference = modelService.createModelReference(URI.file('/workspace/src/file.ts'), model);
	const secondReference = modelService.createModelReference(URI.file('/workspace/src/file.ts'), model);
	assert.equal(firstReference.object, secondReference.object);
	firstReference.dispose();
	await configuration.updateValue('scm.diffDecorations', 'all');

	using editor = createTestCodeEditor({ container: document.createElement('main'), model, contributions: [] });
	using otherEditor = createTestCodeEditor({ container: document.createElement('main'), model, contributions: [], inDiffEditor: true });
	using source = new QuickDiffDecorator(editor, secondReference, configuration);
	await waitFor(() => model.getAllDecorations().length === 2);
	const decorations = model.getAllDecorations();

	assert.deepEqual(decorations.map(decoration => [decoration.options.linesDecorationsClassName, decoration.range.getStartPosition().lineNumber]), [
		['ash-quick-diff-gutter ash-quick-diff-modified', 2],
		['ash-quick-diff-gutter ash-quick-diff-deleted ash-quick-diff-deleted-before-line', 3],
	]);
	assert.ok(decorations.every(decoration => decoration.options.overviewRuler && decoration.options.minimap));
	assert.equal(editor.getLineDecorations(2)?.length, 1);
	assert.deepEqual(otherEditor.getLineDecorations(2), [], 'Git decorations do not leak into another editor sharing the working copy');
	await configuration.updateValue('scm.diffDecorations', 'none');
	assert.deepEqual(editor.getLineDecorations(2), []);
	await configuration.updateValue('scm.diffDecorations', 'gutter');
	assert.equal(editor.getLineDecorations(2)?.length, 1);
	assert.deepEqual(otherEditor.getLineDecorations(2), [], 'configuration updates retain the editor owner');
	assert.ok(secondReference.object.findChangeAtLine(2), 'the deletion gutter line resolves to its containing hunk');
	const baselineRequests = fixture.requests.length;
	model.setValue('same\nold\nremoved\nlast');
	await waitFor(() => secondReference.object.state.comparisons[0]?.model.state.kind === 'ready');
	assert.deepEqual(model.getAllDecorations(), [], 'unsaved edits are compared with the existing Git baseline');
	assert.equal(fixture.requests.length, baselineRequests, 'typing does not refetch Git or invoke a backend diff');

	secondReference.dispose();
	fixture.dispose();
});

test('Quick Diff places one openable marker above the first surviving line of a large deletion', async () => {
	using quickDiffService = new QuickDiffService();
	using registration = quickDiffService.addProvider({
		id: 'first-deletion', label: 'Index',
		async provideOriginalResource(resource) {
			return { providerId: 'first-deletion', providerLabel: 'Index', label: 'Index', originalResource: resource, revision: 1, text: 'deleted\n'.repeat(4_000) + 'last' };
		},
	});
	using configuration = new InMemoryConfigurationService();
	await configuration.updateValue('scm.diffDecorations', 'gutter');
	using models = new QuickDiffModelService(quickDiffService, new DiffService(new WorkerBasedDiffProviderFactoryService(new TestWebWorkerService(() => new DiffTestPort()))), configuration);
	using model = new TextModel('last', { resource: URI.file('/workspace/deletions.ts') });
	using reference = models.createModelReference(model.uri, model);
	using editor = createTestCodeEditor({ container: document.createElement('main'), model, contributions: [] });
	await waitFor(() => !!reference.object.state.comparisons[0]?.model.diff);
	const rows = reference.object.state.comparisons[0]!.model.diff!.rows;
	const getRow = rows.get.bind(rows);
	let rowReads = 0;
	rows.get = index => { rowReads++; return getRow(index); };
	using decorator = new QuickDiffDecorator(editor, reference, configuration);
	const [marker, ...rest] = model.getAllDecorations();
	assert.equal(rest.length, 0);
	assert.match(marker!.options.linesDecorationsClassName!, /ash-quick-diff-deleted-before-line/u);
	assert.deepEqual([marker!.range.startLineNumber, marker!.range.startColumn, marker!.range.endColumn], [1, 1, 1]);
	assert.equal(reference.object.findChangeAtLine(0)?.originalLineCount, 4_000);
	assert.equal(rowReads, 0);
});

test('Quick Diff whitespace option inherits Diff settings without refetching the baseline', async () => {
	using quickDiffService = new QuickDiffService();
	let baselineRequests = 0;
	using providerRegistration = quickDiffService.addProvider({
		id: 'test', label: 'Index',
		async provideOriginalResource(resource) {
			baselineRequests++;
			return { providerId: 'test', providerLabel: 'Index', label: 'Index', originalResource: resource, revision: 1, text: 'word' };
		},
	});
	using configuration = new InMemoryConfigurationService();
	using modelService = new QuickDiffModelService(quickDiffService, new DiffService(new WorkerBasedDiffProviderFactoryService(new TestWebWorkerService(() => new DiffTestPort()))), configuration);
	using model = new TextModel('word ', { resource: URI.file('/workspace/whitespace.ts') });
	using reference = modelService.createModelReference(URI.file('/workspace/whitespace.ts'), model);
	await waitFor(() => reference.object.state.changes.length === 1);
	await configuration.updateValue('scm.diffDecorationsIgnoreTrimWhitespace', 'inherit');
	await waitFor(() => reference.object.state.comparisons[0]?.model.state.kind === 'ready' && reference.object.state.changes.length === 0);
	await configuration.updateValue(CodeEditorConfiguration.diffIgnoreTrimWhitespace, false, { overrideIdentifier: 'typescript' });
	assert.equal(reference.object.state.changes.length, 0);
	model.setLanguage('typescript');
	await waitFor(() => reference.object.state.changes.length === 1);
	await configuration.updateValue(CodeEditorConfiguration.diffIgnoreTrimWhitespace, true, { overrideIdentifier: 'typescript' });
	await waitFor(() => reference.object.state.comparisons[0]?.model.state.kind === 'ready' && reference.object.state.changes.length === 0);
	await configuration.updateValue(CodeEditorConfiguration.diffIgnoreTrimWhitespace, false);
	assert.equal(reference.object.state.changes.length, 0);
	model.setLanguage('javascript');
	await waitFor(() => reference.object.state.changes.length === 1);
	assert.equal(baselineRequests, 1);
});

test('Quick Diff passes its standard one-second computation limit to the diff provider', async () => {
	using quickDiffService = new QuickDiffService();
	using providerRegistration = quickDiffService.addProvider({
		id: 'test', label: 'Index',
		async provideOriginalResource(resource) {
			return { providerId: 'test', providerLabel: 'Index', label: 'Index', originalResource: resource, revision: 1, text: 'before' };
		},
	});
	using configuration = new InMemoryConfigurationService();
	const limits: number[] = [];
	using modelService = new QuickDiffModelService(quickDiffService, {
		_serviceBrand: undefined,
		createComputationService: () => ({
			onDidChange: Event.None,
			async computeDiff(_original: ITextModel, _modified: ITextModel, options: IDocumentDiffProviderOptions, _token: CancellationToken) {
				limits.push(options.maxComputationTimeMs);
				return { identical: false, quitEarly: false, changes: [], moves: [] };
			},
			dispose() { },
			[Symbol.dispose]() { },
		}),
	}, configuration);
	using model = new TextModel('after', { resource: URI.file('/workspace/limit.ts') });
	using reference = modelService.createModelReference(URI.file('/workspace/limit.ts'), model);
	await waitFor(() => reference.object.state.comparisons[0]?.model.state.kind === 'ready');
	assert.deepEqual(limits, [1_000]);
});

test('Registered Quick Diff creates after first render and releases decorations on model detach', async () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	const globals = new Map<string, PropertyDescriptor | undefined>();
	for (const [name, value] of Object.entries({ window: dom.window, document: dom.window.document, Node: dom.window.Node, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement })) {
		globals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
		Object.defineProperty(globalThis, name, { configurable: true, value });
	}
	try {
		const { CodeEditorWidget } = await import('../../../../../editor/browser/widget/codeEditor/codeEditorWidget.js');
		const { createTestCodeEditor } = await import('../../../../../editor/test/browser/testCodeEditor.js');
		const { QuickDiffEditorController, QuickDiffEditorControllerService } = await import('../../browser/quickDiffWidget.js');
		await import('../../browser/quickDiff.contribution.js');
		const fixture = baselineFixture();
		const provider = fixture.provider;
		using quickDiffService = new QuickDiffService();
		using providerRegistration = quickDiffService.addProvider(provider);
		using configuration = new InMemoryConfigurationService();
		using modelService = new QuickDiffModelService(quickDiffService, new DiffService(new WorkerBasedDiffProviderFactoryService(new TestWebWorkerService(() => new DiffTestPort()))), configuration);
		using controllers = new QuickDiffEditorControllerService();
		await configuration.updateValue('scm.diffDecorations', 'all');
		using services = new InstantiationService();
		using codeEditors = new class extends AbstractCodeEditorService { getActiveCodeEditor() { return this.getFocusedCodeEditor(); } }();
		services.registerInstance(ICodeEditorService, codeEditors);
		services.registerInstance(IConfigurationService, configuration);
		services.registerInstance(IQuickDiffModelService, modelService);
		services.registerInstance(IQuickDiffEditorControllerService, controllers);
		using model = new TextModel('same\nnew\nlast', { resource: URI.file('/workspace/src/file.ts') });
		const errors: unknown[] = [];
		const onContributionError = (error: unknown): void => { errors.push(error); };
		using editor = createTestCodeEditor({
			container: dom.window.document.querySelector('main')!, model,
			instantiationService: services, onContributionError,
		});
		assert.deepEqual(fixture.requests, [], 'deferred construction must not fetch during attach');
		await waitFor(() => errors.length > 0 || model.getAllDecorations().some(decoration => decoration.options.linesDecorationsClassName?.includes('ash-quick-diff-gutter')));
		assert.deepEqual(errors, []);
		const controller = editor.getContribution('workbench.contrib.quickDiffEditorController');
		assert.ok(controller instanceof QuickDiffEditorController);
		using diffEditor = createTestCodeEditor({
			container: dom.window.document.createElement('main'), model, inDiffEditor: true,
			instantiationService: services, onContributionError,
		});
		assert.equal(diffEditor.getContribution('workbench.contrib.quickDiffEditorController'), null);
		assert.deepEqual(diffEditor.getLineDecorations(2), [], 'registered Quick Diff skips diff editor internals even with a shared working copy');
		editor.getDomNode().dispatchEvent(new dom.window.FocusEvent('focusin'));
		assert.equal(controllers.activeController, controller);
		assert.deepEqual(errors, []);
		controller.showNextChange();
		assert.ok(dom.window.document.querySelector('.ash-quick-diff-peek'));
		controller.close();
		assert.equal(dom.window.document.querySelector('.ash-quick-diff-peek'), null);
		editor.setModel(null);
		assert.equal(controller.isDisposed, true);
		assert.equal(controllers.activeController, undefined);
		assert.equal(model.getAllDecorations().length, 0);
		const requestCount = fixture.requests.length;
		editor.setModel(model);
		editor.setModel(null);
		await new Promise(resolve => setTimeout(resolve, 80));
		assert.equal(fixture.requests.length, requestCount, 'detach cancels pending first-render construction');
		assert.deepEqual(errors, []);
		fixture.dispose();
	} finally {
		for (const [name, descriptor] of globals) {
			if (descriptor) Object.defineProperty(globalThis, name, descriptor);
			else Reflect.deleteProperty(globalThis, name);
		}
		dom.window.close();
	}
});

async function waitFor(condition: () => boolean, timeoutMillis = 1_000): Promise<void> {
	const deadline = Date.now() + timeoutMillis;
	while (!condition()) {
		if (Date.now() >= deadline) throw new Error('Timed out waiting for Quick Diff');
		await new Promise(resolve => setTimeout(resolve, 0));
	}
}

// UI tests consume a provider-neutral baseline. Rust Git baseline selection is tested in the extension host.
function baselineFixture() {
	const requests: string[] = [];
	return {
		requests, provider: {
			id: 'test.baseline', label: 'Index', async provideOriginalResource(resource: URI) {
				requests.push(resource.toString());
				return { providerId: 'test.baseline', providerLabel: 'Index', label: 'Index', originalResource: resource, revision: 7, text: 'same\nold\nremoved\nlast' };
			}
		}, dispose() { }
	};
}
