import { StatusbarService } from '../../../../browser/parts/statusbar/statusbarPart.js';
import { IWorkingCopyService } from '../../../../services/workingCopy/common/workingCopyService.js';
import { IFileTextModelService } from '../../../../services/textmodelResolver/common/textModelResourceService.js';
import { BrowserWorkingCopyService } from '../../../../services/workingCopy/browser/browserWorkingCopyService.js';
import { TestUriIdentityServices } from '../../../../../platform/uriIdentity/test/common/uriIdentityTestServices.js';
import assert from 'node:assert/strict';
import { test, suiteTeardown } from 'mocha';
import { JSDOM } from 'jsdom';
import { setIconResolver } from '../../../../../base/browser/ui/lxicons/lxicon.js';
import { scheduleAtNextAnimationFrame } from '../../../../../base/browser/dom.js';
import { type CancellationToken } from '../../../../../base/common/cancellation.js';
import { Event } from '../../../../../base/common/event.js';
import { DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { URI } from '../../../../../base/common/uri.js';
import { Range } from '../../../../../editor/common/core/range.js';
import { TextEditorSelectionSource } from '../../../../../platform/editor/common/editor.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IMenuService, MenuId } from '../../../../../platform/actions/common/actions.js';
import { IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { ActiveEditorContext } from '../../../../common/contextkeys.js';
import { getIconDefinition } from '../../../../../platform/theme/common/iconRegistry.js';
import { CodeEditorConfiguration } from '../../common/editorConfiguration.js';
import { EditorLineWrapping, EditorOption, RenderLineNumbersType } from '../../../../../editor/common/config/editorOptions.js';
import { ICodeEditorService } from '../../../../../editor/browser/services/codeEditorService.js';
import { AccessibleViewRegistry } from '../../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { AccessibilityVerbositySettingId } from '../../../../../platform/accessibility/browser/accessibleView.js';
import { type DiffEditorWidget } from '../../../../../editor/browser/widget/diffEditor/diffEditorWidget.js';
import { IEditorPartsService } from '../../../../browser/parts/editor/editorParts.js';
import { IEditorPart } from '../../../../browser/parts/editor/editorPart.js';
import { emptyEditorGroupsService } from '../../../../test/common/testWorkbenchContextKeys.js';
import { IEditorGroupsService } from '../../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { type IDocumentDiff, type IDocumentDiffProvider, type IDocumentDiffProviderOptions } from '../../../../../editor/common/diff/documentDiffProvider.js';
import { DefaultLinesDiffComputer } from '../../../../../editor/common/diff/defaultLinesDiffComputer/defaultLinesDiffComputer.js';
import { type ITextModel } from '../../../../../editor/common/model.js';
import { LanguageService } from '../../../../../editor/common/services/languageService.js';
import { LanguageFeaturesService } from '../../../../../editor/common/services/languageFeaturesService.js';
import type { LanguageTokenResult } from '../../../../../editor/common/tokens/languageTokens.js';
import { createTextModelFeatures } from '../../../../../editor/common/model/modelFeatures.js';
import { registerTextModelFeatures } from '../../../../../editor/common/model/textModelFeatures.js';

import { EditorPaneSelectionChangeReason, type IResourceEditorInput } from '../../../../common/editor.js';
import { TextFileContentSource, type ResolvedTextFileContent, type TextFileResolveRequest } from '../../../../services/textfile/common/textFileService.js';
import { type ITextFileService } from '../../../../services/textfile/common/textfiles.js';

import { IStatusbarService, StatusbarAlignment } from '../../../../services/statusbar/browser/statusbar.js';

const uriIdentityServices = new TestUriIdentityServices();
suiteTeardown(() => uriIdentityServices.dispose());

const browserEnvironment = new JSDOM('<!doctype html><body></body>');
browserEnvironment.window.HTMLCanvasElement.prototype.getContext = () => null;
for (const [name, value] of Object.entries({
	window: browserEnvironment.window,
	document: browserEnvironment.window.document,
	Node: browserEnvironment.window.Node,
	Element: browserEnvironment.window.Element,
	HTMLElement: browserEnvironment.window.HTMLElement,
	Event: browserEnvironment.window.Event,
})) {
	Object.defineProperty(globalThis, name, { configurable: true, value });
}

const { EditorStatusContribution } = await import('../../../../browser/parts/editor/editorStatus.js');
const { TextDiffEditor: DiffEditorPane } = await import('../../../../browser/parts/editor/textDiffEditor.js');
await import('../../../../../editor/contrib/diffEditorBreadcrumbs/browser/contribution.js');
await import('../../../../../editor/browser/widget/diffEditor/diffEditor.contribution.js');
await import('../../../../contrib/accessibility/browser/accessibilityConfiguration.js');
await import('../../browser/toggleWordWrap.js');
const { createCodeEditorServices } = await import('../../../../../editor/test/browser/testCodeEditor.js');
const { registerTestComponentServices } = await import('../../../../test/common/testEditorServices.js');
function createDiffServices(resources: DisposableStore) {
	const services = registerTestComponentServices(createCodeEditorServices(resources));
	services.registerInstance(IWorkingCopyService, resources.add(uriIdentityServices.createInstance(BrowserWorkingCopyService)));
	return services;
}

const { BrowserTextModelService } = await import('../../../../services/textmodelResolver/browser/browserTextModelService.js');
const { BrowserTextResourceStore } = await import('../../browser/browserTextResourceStore.js');
const { createDiffEditorInput, isDiffEditorInput } = await import('../../../../common/editor/diffEditorInput.js');
const { DiffEditorCommandsService, IDiffEditorCommandsService } = await import('../../../../browser/parts/editor/diffEditorCommandsService.js');
const { DIFF_FOCUS_SECONDARY_SIDE, DIFF_OPEN_SIDE, DIFF_SWAP_SIDES, GOTO_NEXT_CHANGE, SET_DIFF_VIEW_MODE_INLINE, SET_DIFF_VIEW_MODE_SIDE_BY_SIDE, SET_DIFF_VIEW_MODE_AUTOMATIC, TOGGLE_DIFF_IGNORE_TRIM_WHITESPACE, registerDiffEditorCommands } = await import('../../../../browser/parts/editor/diffEditorCommands.js');
registerDiffEditorCommands();

test('Diff pane prepares its provider before resolving models and owns it across input changes', async () => {
	const dom = createTestDom();
	try {
		const resourceStore = new BrowserTextResourceStore(new BootstrapTextFiles());
		using models = uriIdentityServices.createInstance(BrowserTextModelService, resourceStore, {});
		using resources = new DisposableStore();
		const services = createDiffServices(resources);
		let created = 0, disposed = 0;
		using pane = services.createInstance(DiffEditorPane, resourceStore, {
			modelService: models,
			createComputationService: () => {
				created++;
				return new class extends PaneTestDiffComputationService {
					override dispose(): void { disposed++; }
				}();
			},
		});
		assert.equal(created, 1, 'preparation begins before setInput acquires either model');
		pane.create(requiredElement<HTMLElement>(dom.window.document, 'main'));
		for (let index = 0; index < 2; index++) {
			await pane.setInput(createDiffEditorInput(
				{ resource: URI.file(`/provider-before-${index}.txt`), initialText: 'before' },
				{ resource: URI.file(`/provider-after-${index}.txt`), initialText: 'after' },
			), new AbortController().signal);
			pane.clearInput();
			assert.equal(created, 1);
			assert.equal(disposed, 0, 'clearing a session cancels its model without closing the pane provider');
		}
		pane.dispose();
		assert.equal(disposed, 1);
	} finally { dom.window.close(); }
});

test('Diff commands navigate and focus the active comparison through the Workbench service', async () => {
	const dom = createTestDom();
	const parent = requiredElement<HTMLElement>(dom.window.document, 'main');
	const resourceStore = new BrowserTextResourceStore(new BootstrapTextFiles());
	using models = uriIdentityServices.createInstance(BrowserTextModelService, resourceStore, {});
	using services = new DisposableStore();
	const container = createDiffServices(services);
	const pane = container.createInstance(DiffEditorPane, resourceStore, {
		modelService: models,
		createComputationService: () => new PaneTestDiffComputationService(),
	});
	pane.create(parent);
	pane.layout({ width: 600, height: 300 });
	const input = createDiffEditorInput(
		{ resource: URI.file('/command-before.ts'), initialText: 'before\nshared', label: 'before.ts' },
		{ resource: URI.file('/command-after.ts'), initialText: 'after\nshared', label: 'after.ts' },
	);
	await pane.setInput(input, new AbortController().signal);
	await Promise.resolve();
	const opened: unknown[] = [];
	const closed: unknown[] = [];
	const activatedGroups: number[] = [];
	container.registerInstance(IEditorPart, {
		activeInput: input,
		activePane: pane,
		closeEditor: async (editor: unknown) => { closed.push(editor); return true; },
		activateGroup: (id: number) => activatedGroups.push(id),
	} as never);
	container.registerInstance(IEditorGroupsService, { ...emptyEditorGroupsService, activateGroup: container.get(IEditorPart).activateGroup });
	container.registerInstance(IEditorService, { openEditor: async (next: unknown) => { opened.push(next); } } as never);
	container.registerSingleton(IDiffEditorCommandsService, () => container.createInstance(DiffEditorCommandsService));
	const commands = container.get(ICommandService);
	const menuContext = container.get(IContextKeyService);
	menuContext.setContext(ActiveEditorContext.key, pane.id);
	const menus = container.get(IMenuService);
	const runMenuAction = async (menu: MenuId, id: string): Promise<void> => {
		const action = menus.getMenuActions(menu, menuContext, { arg: { groupId: 1 } }).flatMap(([, actions]) => actions).find(action => action.id === id);
		assert.ok(action?.enabled);
		await action.run();
	};
	const widget = pane.getControl();
	assert.ok(widget);
	const fontConfiguration = container.get(IConfigurationService);
	await fontConfiguration.updateValue(CodeEditorConfiguration.fontFamily, 'Arial');
	await fontConfiguration.updateValue(CodeEditorConfiguration.fontSize, 18);
	await fontConfiguration.updateValue(CodeEditorConfiguration.lineHeight, 28);
	await fontConfiguration.updateValue(CodeEditorConfiguration.fontLigatures, true);
	assert.equal(pane.getControl(), widget);
	assert.deepEqual([widget.originalEditor, widget.modifiedEditor].map(editor => ({
		family: editor.getOption(EditorOption.fontFamily),
		size: editor.getOption(EditorOption.fontSize),
		lineHeight: editor.getOption(EditorOption.lineHeight),
		ligatures: editor.getOption(EditorOption.fontLigatures),
	})), Array(2).fill({ family: 'Arial', size: 18, lineHeight: 28, ligatures: '"liga" on, "calt" on' }));
	await fontConfiguration.updateValue(CodeEditorConfiguration.fontSize, undefined);
	await fontConfiguration.updateValue(CodeEditorConfiguration.lineHeight, undefined);
	await commands.executeCommand(GOTO_NEXT_CHANGE, { groupId: 1 });
	assert.ok(widget.currentChangeRow >= 0);
	assert.deepEqual(activatedGroups, [1]);
	await runMenuAction(MenuId.DiffEditorViewSubmenu, SET_DIFF_VIEW_MODE_INLINE);
	assert.equal(widget.viewMode, 'inline');
	assert.equal(parent.querySelector('.stanza-diff-inline-original-line')?.textContent, 'before');
	await runMenuAction(MenuId.DiffEditorViewSubmenu, SET_DIFF_VIEW_MODE_SIDE_BY_SIDE);
	assert.equal(widget.viewMode, 'sideBySide');
	assert.equal(parent.querySelector('.stanza-diff-inline-original-line'), null);
	await runMenuAction(MenuId.DiffEditorViewSubmenu, SET_DIFF_VIEW_MODE_AUTOMATIC);
	pane.layout({ width: 480, height: 300 });
	assert.equal(widget.viewMode, 'inline');
	pane.layout({ width: 800, height: 300 });
	assert.equal(widget.viewMode, 'inline');
	await container.get(IConfigurationService).updateValue('diffEditor.renderSideBySideInlineBreakpoint', 700);
	assert.equal(widget.viewMode, 'sideBySide');
	await container.get(IConfigurationService).updateValue('diffEditor.renderSideBySideInlineBreakpoint', 900);
	assert.equal(widget.viewMode, 'inline');
	pane.layout({ width: 1_000, height: 300 });
	assert.equal(widget.viewMode, 'sideBySide');
	const configuration = container.get(IConfigurationService);
	await configuration.updateValue('diffEditor.splitViewDefaultRatio', 0.3);
	const availableWidth = widget.originalEditor.getLayoutInfo().width + widget.modifiedEditor.getLayoutInfo().width;
	const centerWidth = Number.parseFloat(widget.element.style.getPropertyValue('--ash-diff-center-width'));
	assert.equal(widget.element.style.getPropertyValue('--stanza-diff-original-width'), `${Math.floor((availableWidth + centerWidth) * 0.3) - centerWidth}px`);
	const sash = widget.element.querySelector('.stanza-diff-sash') as HTMLElement;
	sash.focus();
	await configuration.updateValue('diffEditor.enableSplitViewResizing', false);
	assert.equal(sash.hidden, true);
	assert.equal(widget.modifiedEditor.getDomNode().contains(dom.window.document.activeElement), true);
	await configuration.updateValue('diffEditor.enableSplitViewResizing', true);
	assert.equal(sash.hidden, false);
	await commands.executeCommand(DIFF_FOCUS_SECONDARY_SIDE);
	assert.equal(widget.originalEditor.getDomNode().contains(dom.window.document.activeElement), true);
	const help = AccessibleViewRegistry.getImplementations().find(implementation => implementation.name === 'diffEditorHelp')?.getProvider(container);
	assert.match(help?.provideContent() ?? '', /Press F7/);
	assert.match(help?.provideContent() ?? '', /More Actions menu/);
	help?.dispose();
	const view = AccessibleViewRegistry.getImplementations().find(implementation => implementation.name === 'diffEditorView')?.getProvider(container);
	assert.match(view?.provideContent() ?? '', /Original line 1: before/);
	assert.match(view?.provideContent() ?? '', /Modified line 1: after/);
	view?.dispose();
	assert.match(widget.element.getAttribute('aria-description') ?? '', /Alt\+F1/);
	await configuration.updateValue(AccessibilityVerbositySettingId.DiffEditor, false);
	assert.equal(widget.element.hasAttribute('aria-description'), false);
	await configuration.updateValue(AccessibilityVerbositySettingId.DiffEditor, true);
	assert.match(widget.element.getAttribute('aria-description') ?? '', /Alt\+F1/);
	await commands.executeCommand('editor.action.accessibleDiffViewer.next');
	const accessibleViewer = requiredElement<HTMLElement>(dom.window.document, '.stanza-accessible-diff-viewer');
	assert.equal(accessibleViewer.hidden, false);
	assert.match((accessibleViewer.querySelector('textarea') as HTMLTextAreaElement).value, /Original line 1: before/);
	(accessibleViewer.querySelector('.stanza-accessible-diff-toolbar button:last-child') as HTMLButtonElement).click();
	assert.equal(accessibleViewer.hidden, true);
	await commands.executeCommand(DIFF_OPEN_SIDE);
	assert.deepEqual(opened, [input.original]);
	await runMenuAction(MenuId.EditorTitle, TOGGLE_DIFF_IGNORE_TRIM_WHITESPACE);
	assert.equal(container.get(IConfigurationService).getValue('diffEditor.ignoreTrimWhitespace'), false);
	await runMenuAction(MenuId.EditorTitle, DIFF_SWAP_SIDES);
	const swapped = opened[1] as IResourceEditorInput;
	assert.ok(isDiffEditorInput(swapped));
	assert.equal(swapped.original.resource.toString(), input.modified.resource.toString());
	assert.deepEqual(closed, [input]);
	assert.deepEqual(activatedGroups, Array(6).fill(1));
	pane.dispose();
	dom.window.close();
});

test('Stanza diff pane rejects a missing Workbench diff computation service', () => {
	using services = new DisposableStore();
	assert.throws(() => createDiffServices(services).createInstance(DiffEditorPane, new BrowserTextResourceStore(new BootstrapTextFiles()), undefined as never), /requires a Workbench diff computation service/);
});

test('Stanza diff pane acquires both models, lays out the review view, and releases both references', async () => {
	const dom = createTestDom();
	const parent = requiredElement<HTMLElement>(dom.window.document, 'main');
	const textFiles = new BootstrapTextFiles();
	const resourceStore = new BrowserTextResourceStore(textFiles);
	using models = uriIdentityServices.createInstance(BrowserTextModelService, resourceStore, {});
	using services = new DisposableStore();
	const container = createDiffServices(services);
	const codeEditorService = container.get(ICodeEditorService);
	const pane = container.createInstance(DiffEditorPane, resourceStore, {
		modelService: models,
		createComputationService: () => new PaneTestDiffComputationService(),
		lineHeight: 24,
		fontFamily: 'Test Mono',
		fontSize: 15,
		fontLigatures: true,
		showLineNumbers: false,
		showInlineChanges: false,
		loopChanges: false,
	});
	pane.create(parent);
	pane.layout({ width: 640, height: 480 });
	await pane.setInput(createDiffEditorInput(
		{ resource: URI.file('C:\\project\\before.ts'), initialText: 'const oldValue = 1;', label: 'before.ts' },
		{ resource: URI.file('C:\\project\\after.ts'), initialText: 'const newValue = 2;', label: 'after.ts' },
	), new AbortController().signal);

	assert.equal(parent.querySelectorAll('.stanza-diff-editor-pane').length, 1);
	assert.equal(parent.querySelectorAll('.stanza-diff-editor').length, 1);
	const editor = requiredElement<HTMLElement>(dom.window.document, '.stanza-diff-editor');
	const diffWidget = codeEditorService.listDiffEditors()[0] as DiffEditorWidget;
	assert.equal(editor.querySelectorAll('.stanza-editor').length, 2);
	assert.equal(diffWidget.originalEditor.getOption(EditorOption.lineNumbers).renderType, RenderLineNumbersType.Off);
	assert.equal(diffWidget.modifiedEditor.getOption(EditorOption.lineNumbers).renderType, RenderLineNumbersType.Off);
	await container.get(IConfigurationService).updateValue('editor.fontSize', 16);
	assert.equal(diffWidget.originalEditor.getOption(EditorOption.lineNumbers).renderType, RenderLineNumbersType.Off);
	assert.equal(diffWidget.modifiedEditor.getOption(EditorOption.lineNumbers).renderType, RenderLineNumbersType.Off);
	assert.equal(diffWidget.modifiedEditor.getOption(EditorOption.fontFamily), 'Test Mono');
	assert.equal(diffWidget.modifiedEditor.getOption(EditorOption.fontSize), 15);
	assert.match(diffWidget.modifiedEditor.getOption(EditorOption.fontLigatures), /"liga" on/);
	const selectionReasons: EditorPaneSelectionChangeReason[] = [];
	using selectionListener = pane.onDidChangeSelection(reason => selectionReasons.push(reason));
	diffWidget.modifiedEditor.setSelection(new Range(1, 2, 1, 2), 'keyboard');
	pane.restoreSelection(new Range(1, 5, 1, 5), TextEditorSelectionSource.NAVIGATION);
	assert.equal(pane.getSelection()?.startColumn, 5);
	pane.restoreSelection(new Range(1, 4, 1, 4), TextEditorSelectionSource.JUMP);
	assert.equal(pane.getSelection()?.startColumn, 4);
	diffWidget.modifiedEditor.executeEdits('keyboard', [{ range: new Range(1, 5, 1, 5), text: 'x' }]);
	assert.ok(selectionReasons.includes(EditorPaneSelectionChangeReason.USER));
	assert.ok(selectionReasons.includes(EditorPaneSelectionChangeReason.NAVIGATION));
	assert.ok(selectionReasons.includes(EditorPaneSelectionChangeReason.JUMP));
	assert.ok(selectionReasons.includes(EditorPaneSelectionChangeReason.EDIT));
	assert.equal(pane.workingCopy?.resource.toString(), URI.file('C:\\project\\after.ts').toString());
	assert.equal(pane.workingCopy?.isDirty, true);
	await pane.save();
	assert.equal(pane.workingCopy?.isDirty, false);
	assert.match(parent.querySelector('.stanza-diff-editor')?.getAttribute('aria-label') ?? '', /before\.ts/);
	assert.equal(codeEditorService.listDiffEditors().length, 1);
	pane.focus();
	assert.equal(editor.contains(dom.window.document.activeElement), true);
	pane.setVisible(false);
	assert.equal((parent.firstElementChild as HTMLElement).hidden, true);
	let detachedBeforeModelDisposal = false;
	using modelDisposalListener = diffWidget.modifiedEditor.getModel()!.onWillDispose(() => {
		detachedBeforeModelDisposal = codeEditorService.listDiffEditors().length === 0;
	});
	pane.clearInput();
	assert.equal(detachedBeforeModelDisposal, true);
	assert.equal(parent.querySelectorAll('.stanza-diff-editor').length, 0);
	assert.equal(codeEditorService.listDiffEditors().length, 0);
	pane.dispose();
	assert.equal(parent.children.length, 0);
	dom.window.close();
});

test('Diff pane honors a readonly modified resource and preserves shared text when closed', async () => {
	const dom = createTestDom();
	try {
		const resourceStore = new BrowserTextResourceStore(new BootstrapTextFiles());
		using models = uriIdentityServices.createInstance(BrowserTextModelService, resourceStore, {});
		using services = new DisposableStore();
		const container = createDiffServices(services);
		using pane = container.createInstance(DiffEditorPane, resourceStore, {
			modelService: models,
			createComputationService: () => new PaneTestDiffComputationService(),
		});
		const modified = { resource: URI.file('/readonly-after.ts'), initialText: 'after', readOnly: true };
		using shared = await models.acquire(modified, new AbortController().signal);
		pane.create(requiredElement<HTMLElement>(dom.window.document, 'main'));
		await pane.setInput(createDiffEditorInput(
			{ resource: URI.file('/readonly-before.ts'), initialText: 'before' }, modified,
		), new AbortController().signal);
		const widget = pane.getControl();
		assert.ok(widget);
		assert.equal(widget.modifiedEditor.getOption(EditorOption.readOnly), true);
		await container.get(IConfigurationService).updateValue('editor.fontSize', 16);
		assert.equal(widget.modifiedEditor.getOption(EditorOption.readOnly), true);
		await container.get(IConfigurationService).updateValue('editor.minimap.enabled', true);
		await container.get(IConfigurationService).updateValue('diffEditor.codeLens', true);
		for (const editor of [widget.originalEditor, widget.modifiedEditor]) {
			assert.equal(editor.getOption(EditorOption.minimap).enabled, false);
			assert.equal(editor.getOption(EditorOption.folding), false);
			assert.equal(editor.getOption(EditorOption.codeLens), true);
		}
		assert.equal(pane.workingCopy, undefined);
		assert.equal(widget.modifiedEditor.getModel(), shared.model);
		pane.clearInput();
		assert.equal(shared.model.isDisposed(), false);
		shared.dispose();
		assert.equal(shared.model.isDisposed(), true);
	} finally {
		dom.window.close();
	}
});

for (const failedSide of ['original', 'modified'] as const) {
	test(`Diff pane starts both acquisitions and releases a late reference when ${failedSide} fails`, async () => {
		const dom = createTestDom();
		try {
			const resourceStore = new BrowserTextResourceStore(new BootstrapTextFiles());
			using models = uriIdentityServices.createInstance(BrowserTextModelService, resourceStore, {});
			using services = new DisposableStore();
			const container = createDiffServices(services);
			const failureGate = new DeferredPromise<void>();
			const lateGate = new DeferredPromise<void>();
			const failure = new Error('One side failed to load');
			const started: string[] = [];
			let siblingSignal: AbortSignal | undefined;
			let sibling: ReturnType<typeof models.acquire> | undefined;
			using pane = container.createInstance(DiffEditorPane, resourceStore, {
				modelService: {
					_serviceBrand: undefined,
					acquire: (input: IResourceEditorInput, signal: AbortSignal) => {
						const side = input.resource.path.includes('original') ? 'original' : 'modified';
						started.push(side);
						if (side === failedSide) return failureGate.p.then(() => { throw failure; });
						siblingSignal = signal;
						// Model providers may settle a successful acquisition after cancellation.
						return sibling = models.acquire(input, new AbortController().signal).then(async reference => {
							await lateGate.p;
							return reference;
						});
					},
					dispose() { },
					[Symbol.dispose]() { },
				},
				createComputationService: () => new PaneTestDiffComputationService(),
			});
			pane.create(requiredElement<HTMLElement>(dom.window.document, 'main'));
			const loading = pane.setInput(createDiffEditorInput(
				{ resource: URI.file('/parallel-original.ts'), initialText: 'before' },
				{ resource: URI.file('/parallel-modified.ts'), initialText: 'after' },
			), new AbortController().signal);
			const rejected = assert.rejects(loading, error => error === failure);
			assert.deepEqual(started, ['original', 'modified']);
			await failureGate.complete();
			await rejected;
			assert.equal(siblingSignal?.aborted, true);
			await lateGate.complete();
			const reference = await sibling!;
			await Promise.resolve();
			assert.equal(reference.model.isDisposed(), true);
			assert.equal(pane.getControl(), undefined);
		} finally { dom.window.close(); }
	});
}

for (const phase of ['acquisition', 'computation']) {
	test(`Diff pane releases both references when loading is cancelled during ${phase}`, async () => {
		const dom = createTestDom();
		dom.window.HTMLCanvasElement.prototype.getContext = () => null;
		try {
			const resourceStore = new BrowserTextResourceStore(new BootstrapTextFiles());
			using models = uriIdentityServices.createInstance(BrowserTextModelService, resourceStore, {});
			using services = new DisposableStore();
			const container = createDiffServices(services);
			const cancellation = new AbortController();
			const acquired: ITextModel[] = [];
			using pane = container.createInstance(DiffEditorPane, resourceStore, {
				modelService: {
					_serviceBrand: undefined,
					acquire: async (input: IResourceEditorInput, signal: AbortSignal) => {
						const reference = await models.acquire(input, signal);
						acquired.push(reference.model);
						if (acquired.length === 2 && phase === 'acquisition') {
							cancellation.abort();
						}
						return reference;
					},
					dispose() { },
					[Symbol.dispose]() { },
				},
				createComputationService: () => phase === 'acquisition' ? new PaneTestDiffComputationService() : new class extends PaneTestDiffComputationService {
					override async computeDiff(original: ITextModel, modified: ITextModel, options: IDocumentDiffProviderOptions, token: CancellationToken): Promise<IDocumentDiff> {
						await Promise.resolve();
						cancellation.abort();
						return super.computeDiff(original, modified, options, token);
					}
				}(),
			});
			pane.create(requiredElement<HTMLElement>(dom.window.document, 'main'));
			await assert.rejects(pane.setInput(createDiffEditorInput(
				{ resource: URI.file('/cancelled-before.ts'), initialText: 'before' },
				{ resource: URI.file('/cancelled-after.ts'), initialText: 'after' },
			), cancellation.signal), { name: 'CancellationError' });
			assert.deepEqual(acquired.map(model => model.isDisposed()), [true, true]);
			assert.equal(pane.getControl(), undefined);
		} finally {
			dom.window.close();
		}
	});
}

for (const cancelled of [false, true]) test(`Diff pane overlaps control creation with lexical setup and ${cancelled ? 'releases a cancelled candidate' : 'waits for syntax before publication'}`, async () => {
	const dom = createTestDom();
	try {
		using modelFeatures = registerTextModelFeatures(createTextModelFeatures);
		using languageService = new LanguageService();
		using language = languageService.registerLanguage({ id: 'demo' });
		using languageFeaturesService = new LanguageFeaturesService();
		const tokens = new DeferredPromise<LanguageTokenResult>();
		let tokenCalls = 0;
		using provider = languageFeaturesService.syntaxProvider.register({
			id: 'test.diff-syntax-overlap', languageIds: ['demo'], provideTokens: () => { tokenCalls++; return tokens.p; },
		});
		const resourceStore = new BrowserTextResourceStore(new BootstrapTextFiles());
		using models = uriIdentityServices.createInstance(BrowserTextModelService, resourceStore, { languageService, languageFeaturesService });
		using services = new DisposableStore();
		const container = createDiffServices(services);
		const editors = container.get(ICodeEditorService);
		const created = new DeferredPromise<void>();
		services.add(editors.onDiffEditorAdd(() => { void created.complete(); }));
		using pane = container.createInstance(DiffEditorPane, resourceStore, {
			modelService: models, createComputationService: () => new PaneTestDiffComputationService(),
		});
		const host = requiredElement<HTMLElement>(dom.window.document, 'main');
		host.hidden = true;
		pane.create(host);
		const controller = new AbortController();
		const opening = pane.setInput(createDiffEditorInput(
			{ resource: URI.file('/syntax-before.demo'), initialText: 'const before = 1;', languageId: 'demo' },
			{ resource: URI.file('/syntax-after.demo'), initialText: 'const after = 2;', languageId: 'demo' },
		), controller.signal);
		await Promise.race([created.p, opening.then(() => { throw new Error('Input published before syntax readiness'); })]);
		assert.equal(pane.getControl(), undefined, 'pending controls do not publish the input before lexical setup');
		assert.equal(editors.listDiffEditors().length, 1, 'the control is already constructed while syntax is blocked');
		if (cancelled) {
			controller.abort();
			await assert.rejects(opening, { name: 'CancellationError' });
			assert.deepEqual([editors.listDiffEditors().length, models.getModels().length], [0, 0]);
			await tokens.complete({ tokens: [] });
		} else {
			await tokens.complete({ tokens: [{ range: new Range(1, 1, 1, 6), tokenType: 'keyword', modifiers: [] }] });
			await opening;
			assert.equal(tokenCalls, 2);
			const model = pane.getControl()?.modifiedEditor.getModel();
			assert.equal(model?.tokenization.getLanguageTokens(0)[0]?.tokenType, 'keyword');
			pane.clearInput();
			assert.deepEqual([editors.listDiffEditors().length, models.getModels().length], [0, 0]);
		}
	} finally {
		dom.window.close();
	}
});

test('Diff pane recomputes an open comparison when ignore-trim-whitespace changes', async () => {
	const dom = createTestDom();
	const parent = requiredElement<HTMLElement>(dom.window.document, 'main');
	const resourceStore = new BrowserTextResourceStore(new BootstrapTextFiles());
	using models = uriIdentityServices.createInstance(BrowserTextModelService, resourceStore, {});
	using services = new DisposableStore();
	const container = createDiffServices(services);
	const configuration = container.get(IConfigurationService);
	const seenLimits: number[] = [];
	const pane = container.createInstance(DiffEditorPane, resourceStore, {
		modelService: models,
		createComputationService: () => new PaneTestDiffComputationService(options => seenLimits.push(options.maxComputationTimeMs)),
	});
	pane.create(parent);
	await pane.setInput(createDiffEditorInput(
		{ resource: URI.file('/before.ts'), initialText: 'word', label: 'before.ts' },
		{ resource: URI.file('/after.ts'), initialText: 'word ', label: 'after.ts' },
	), new AbortController().signal);
	await Promise.resolve();
	const diffWidget = container.get(ICodeEditorService).listDiffEditors()[0] as DiffEditorWidget;
	assert.equal(diffWidget.diff?.hunks.length, 0);
	await configuration.updateValue(CodeEditorConfiguration.diffIgnoreTrimWhitespace, false);
	await Promise.resolve();
	assert.equal(diffWidget.diff?.hunks.length, 1);
	await configuration.updateValue(CodeEditorConfiguration.diffMaxComputationTime, 17);
	await Promise.resolve();
	assert.deepEqual(seenLimits, [5_000, 5_000, 17]);
	pane.dispose();
	dom.window.close();
});

test('Diff pane recomputes moved blocks when the setting changes in an open comparison', async () => {
	const dom = createTestDom();
	const resourceStore = new BrowserTextResourceStore(new BootstrapTextFiles());
	using models = uriIdentityServices.createInstance(BrowserTextModelService, resourceStore, {});
	using services = new DisposableStore();
	const container = createDiffServices(services);
	const seen: boolean[] = [];
	using pane = container.createInstance(DiffEditorPane, resourceStore, {
		modelService: models,
		createComputationService: () => new PaneTestDiffComputationService(options => seen.push(options.computeMoves)),
	});
	pane.create(requiredElement<HTMLElement>(dom.window.document, 'main'));
	pane.layout({ width: 1200, height: 300 });
	await pane.setInput(createDiffEditorInput(
		{ resource: URI.file('/before.ts'), initialText: 'head\nmove A\nmove B\nkeep A\nkeep B\nkeep C\ntail', label: 'before.ts' },
		{ resource: URI.file('/after.ts'), initialText: 'head\nkeep A\nkeep B\nkeep C\nmove A\nmove B\ntail', label: 'after.ts' },
	), new AbortController().signal);
	await Promise.resolve();
	const widget = container.get(ICodeEditorService).listDiffEditors()[0] as DiffEditorWidget;
	assert.equal(widget.diff?.moves.length, 0);
	await container.get(IConfigurationService).updateValue('diffEditor.experimental.showMoves', true);
	await Promise.resolve();
	assert.equal(widget.diff?.moves.length, 1);
	assert.equal(widget.element.querySelectorAll('.ash-diff-moved-links > svg > path').length, 1);
	await container.get(IConfigurationService).updateValue('diffEditor.experimental.showMoves', false);
	await Promise.resolve();
	assert.deepEqual({ calls: seen, moves: widget.diff?.moves.length }, { calls: [false, true, false], moves: 0 });
	pane.dispose();
	dom.window.close();
});

test('Diff pane follows the modified language override and language changes', async () => {
	const dom = createTestDom();
	const parent = requiredElement<HTMLElement>(dom.window.document, 'main');
	const resourceStore = new BrowserTextResourceStore(new BootstrapTextFiles());
	using models = uriIdentityServices.createInstance(BrowserTextModelService, resourceStore, {});
	using services = new DisposableStore();
	const container = createDiffServices(services);
	const configuration = container.get(IConfigurationService);
	await configuration.updateValue(CodeEditorConfiguration.diffIgnoreTrimWhitespace, false, { overrideIdentifier: 'typescript' });
	let computations = 0;
	const pane = container.createInstance(DiffEditorPane, resourceStore, {
		modelService: models,
		createComputationService: () => new PaneTestDiffComputationService(() => computations++),
	});
	pane.create(parent);
	const modifiedInput = { resource: URI.file('/language-after.ts'), initialText: 'word ', languageId: 'typescript', label: 'after.ts' };
	await pane.setInput(createDiffEditorInput(
		{ resource: URI.file('/language-before.ts'), initialText: 'word', label: 'before.ts' },
		modifiedInput,
	), new AbortController().signal);
	await Promise.resolve();
	const diffWidget = container.get(ICodeEditorService).listDiffEditors()[0] as DiffEditorWidget;
	assert.equal(diffWidget.diff?.hunks.length, 1);
	assert.equal(computations, 1);
	await configuration.updateValue(CodeEditorConfiguration.diffIgnoreTrimWhitespace, true, { overrideIdentifier: 'javascript' });
	assert.equal(computations, 1);
	using modified = await models.acquire(modifiedInput, new AbortController().signal);
	modified.model.setLanguage('javascript');
	await Promise.resolve();
	assert.equal(diffWidget.diff?.hunks.length, 0);
	assert.equal(computations, 2);
	await configuration.updateValue(CodeEditorConfiguration.diffIgnoreTrimWhitespace, false, { overrideIdentifier: 'javascript' });
	await Promise.resolve();
	assert.equal(diffWidget.diff?.hunks.length, 1);
	pane.dispose();
	dom.window.close();
});

test('Diff pane follows configured word wrap and keeps its temporary toggle in the open view', async () => {
	const dom = createTestDom();
	const parent = requiredElement<HTMLElement>(dom.window.document, 'main');
	const resourceStore = new BrowserTextResourceStore(new BootstrapTextFiles());
	using models = uriIdentityServices.createInstance(BrowserTextModelService, resourceStore, {});
	using services = new DisposableStore();
	const container = createDiffServices(services);
	const configuration = container.get(IConfigurationService);
	await configuration.updateValue(CodeEditorConfiguration.wordWrap, EditorLineWrapping.On);
	const pane = container.createInstance(DiffEditorPane, resourceStore, {
		modelService: models,
		createComputationService: () => new PaneTestDiffComputationService(),
	});
	pane.create(parent);
	pane.layout({ width: 400, height: 200 });
	await pane.setInput(createDiffEditorInput(
		{ resource: URI.file('/wrap-before.ts'), initialText: 'old ' + 'value '.repeat(40) },
		{ resource: URI.file('/wrap-after.ts'), initialText: 'new ' + 'value '.repeat(40) },
	), new AbortController().signal);
	await Promise.resolve();
	const editor = requiredElement<HTMLElement>(dom.window.document, '.stanza-diff-editor');
	assert.equal(editor.classList.contains('word-wrapped'), true);
	container.registerInstance(IEditorPartsService, { activePane: pane } as unknown as IEditorPartsService);
	await container.get(ICommandService).executeCommand('editor.action.toggleWordWrap');
	assert.equal(editor.classList.contains('word-wrapped'), false);
	await configuration.updateValue('diffEditor.wordWrap', 'off');
	assert.equal(editor.classList.contains('word-wrapped'), false);
	pane.toggleWordWrap();
	assert.equal(editor.classList.contains('word-wrapped'), false);
	await configuration.updateValue('diffEditor.wordWrap', 'on');
	assert.equal(editor.classList.contains('word-wrapped'), true);
	pane.dispose();
	dom.window.close();
});

test('Diff pane preserves language-specific wrapping modes and columns through configuration and language changes', async () => {
	const dom = createTestDom();
	using resources = new DisposableStore();
	const services = createDiffServices(resources);
	const configuration = services.get(IConfigurationService);
	const store = new BrowserTextResourceStore(new BootstrapTextFiles());
	using models = uriIdentityServices.createInstance(BrowserTextModelService, store, {});
	await configuration.updateValue('editor.wordWrap', 'off');
	await configuration.updateValue('editor.wordWrap', 'bounded', { overrideIdentifier: 'markdown' });
	await configuration.updateValue('editor.wordWrapColumn', 36, { overrideIdentifier: 'markdown' });
	using pane = services.createInstance(DiffEditorPane, store, {
		modelService: models,
		createComputationService: () => new PaneTestDiffComputationService(),
	});
	try {
		pane.create(requiredElement<HTMLElement>(dom.window.document, 'main'));
		pane.layout({ width: 1000, height: 300 });
		await pane.setInput(createDiffEditorInput(
			{ resource: URI.file('/before.md'), initialText: 'old ' + 'word '.repeat(50), languageId: 'markdown' },
			{ resource: URI.file('/after.md'), initialText: 'new ' + 'word '.repeat(50), languageId: 'markdown' },
		), new AbortController().signal);
		const diff = pane.getControl()!;
		for (const editor of [diff.originalEditor, diff.modifiedEditor]) {
			assert.equal(editor.getOption(EditorOption.wordWrap), 'bounded');
			assert.equal(editor.getOption(EditorOption.wordWrapColumn), 36);
		}
		await configuration.updateValue('editor.wordWrap', 'wordWrapColumn', { overrideIdentifier: 'markdown' });
		assert.equal(diff.modifiedEditor.getOption(EditorOption.wordWrap), 'wordWrapColumn');
		await configuration.updateValue('diffEditor.wordWrap', 'off', { overrideIdentifier: 'markdown' });
		assert.equal(diff.modifiedEditor.getOption(EditorOption.wordWrap), 'off');
		pane.toggleWordWrap();
		assert.equal(diff.modifiedEditor.getOption(EditorOption.wordWrap), 'on');
		await configuration.updateValue('diffEditor.wordWrap', 'inherit', { overrideIdentifier: 'markdown' });
		assert.equal(diff.modifiedEditor.getOption(EditorOption.wordWrap), 'on');
		pane.toggleWordWrap();
		assert.equal(diff.modifiedEditor.getOption(EditorOption.wordWrap), 'wordWrapColumn');
		diff.modifiedEditor.getModel()!.setLanguage('plaintext');
		assert.equal(diff.modifiedEditor.getOption(EditorOption.wordWrap), 'off');
	} finally {
		pane.dispose();
		dom.window.close();
	}
});

test('Diff pane reveals its first change after layout and keeps an explicit selection on later layouts', async () => {
	const dom = createTestDom();
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	try {
		const parent = requiredElement<HTMLElement>(dom.window.document, 'main');
		const resourceStore = new BrowserTextResourceStore(new BootstrapTextFiles());
		using models = uriIdentityServices.createInstance(BrowserTextModelService, resourceStore, {});
		using resources = new DisposableStore();
		const services = createDiffServices(resources);
		using pane = services.createInstance(DiffEditorPane, resourceStore, {
			modelService: models,
			createComputationService: () => new PaneTestDiffComputationService(),
		});
		pane.create(parent);
		const lines = Array.from({ length: 100 }, (_, index) => `shared ${index + 1}`);
		const modified = [...lines];
		modified[59] = 'first change';
		modified[89] = 'second change';
		const input = createDiffEditorInput(
			{ resource: URI.file('/initial-before.ts'), initialText: lines.join('\n') },
			{ resource: URI.file('/initial-after.ts'), initialText: modified.join('\n') },
		);
		await pane.setInput(input, new AbortController().signal);
		const editor = pane.getControl()!;
		assert.equal(editor.currentChangeRow, -1);
		pane.layout({ width: 800, height: 300 });
		assert.equal(editor.modifiedEditor.getPosition()?.lineNumber, 60);
		assert.ok(editor.modifiedEditor.getScrollTop() > 0);
		assert.equal(editor.nextChange(), 89);
		pane.restoreSelection(new Range(10, 1, 10, 1), TextEditorSelectionSource.JUMP);
		pane.layout({ width: 900, height: 300 });
		assert.equal(editor.modifiedEditor.getPosition()?.lineNumber, 10);
		pane.layout({ width: 0, height: 0 });
		await pane.setInput(input, new AbortController().signal);
		pane.restoreSelection(new Range(20, 1, 20, 1), TextEditorSelectionSource.JUMP);
		pane.layout({ width: 800, height: 300 });
		assert.equal(pane.getControl()?.modifiedEditor.getPosition()?.lineNumber, 20);
	} finally {
		dom.window.close();
	}
});

test('Diff collapse command toggles hidden unchanged regions and follows settings changes', async () => {
	const dom = createTestDom();
	const parent = requiredElement<HTMLElement>(dom.window.document, 'main');
	const resourceStore = new BrowserTextResourceStore(new BootstrapTextFiles());
	using models = uriIdentityServices.createInstance(BrowserTextModelService, resourceStore, {});
	using services = new DisposableStore();
	const container = createDiffServices(services);
	const configuration = container.get(IConfigurationService);
	const pane = container.createInstance(DiffEditorPane, resourceStore, {
		modelService: models,
		createComputationService: () => new PaneTestDiffComputationService(),
	});
	pane.create(parent);
	pane.layout({ width: 800, height: 300 });
	const lines = Array.from({ length: 36 }, (_, index) => `shared ${index + 1}`);
	await pane.setInput(createDiffEditorInput(
		{ resource: URI.file('/hidden-before.ts'), initialText: lines.join('\n') },
		{ resource: URI.file('/hidden-after.ts'), initialText: [...lines.slice(0, -1), 'changed'].join('\n') },
	), new AbortController().signal);
	await Promise.resolve();
	const regions = () => parent.querySelectorAll('.ash-diff-hidden-region');
	assert.equal(regions().length, 0);
	await configuration.updateValue(CodeEditorConfiguration.diffHideUnchangedRegionsContextLineCount, 1);
	await configuration.updateValue(CodeEditorConfiguration.diffHideUnchangedRegionsMinimumLineCount, 3);
	await configuration.updateValue(CodeEditorConfiguration.diffHideUnchangedRegionsRevealLineCount, 2);
	await container.get(ICommandService).executeCommand('diffEditor.toggleCollapseUnchangedRegions');
	assert.equal(configuration.getValue(CodeEditorConfiguration.diffHideUnchangedRegionsEnabled), true);
	assert.equal(regions().length, 2);
	// The leading block retains one context line adjacent to the final changed line.
	await new Promise<void>(resolve => scheduleAtNextAnimationFrame(dom.window as unknown as Window, () => resolve(), -1000));
	assert.equal(regions()[0]?.querySelector('.ash-diff-hidden-region-count')?.textContent, '34 hidden lines');
	await configuration.updateValue(CodeEditorConfiguration.diffHideUnchangedRegionsMinimumLineCount, 100);
	assert.equal(regions().length, 0);
	await configuration.updateValue(CodeEditorConfiguration.diffHideUnchangedRegionsMinimumLineCount, 3);
	assert.equal(regions().length, 2);
	await container.get(ICommandService).executeCommand('diffEditor.toggleCollapseUnchangedRegions');
	assert.equal(configuration.getValue(CodeEditorConfiguration.diffHideUnchangedRegionsEnabled), false);
	assert.equal(regions().length, 0);
	pane.dispose();
	dom.window.close();
});

class BootstrapTextFiles implements ITextFileService {
	declare readonly _serviceBrand: undefined;
	readonly onDidSave = Event.None;
	readonly onDidChangeFiles = () => ({ dispose() { }, [Symbol.dispose]() { } });

	async resolve(request: TextFileResolveRequest): Promise<ResolvedTextFileContent> {
		return {
			resource: request.resource,
			text: request.bootstrapText ?? '',
			source: request.bootstrapText === undefined ? TextFileContentSource.FileSystem : TextFileContentSource.Bootstrap,
			revision: undefined,
			encoding: 'utf8',
		};
	}

	async save(): Promise<{ readonly revision: string | undefined; }> {
		return { revision: undefined };
	}
}

class PaneTestDiffComputationService implements IDocumentDiffProvider {
	readonly onDidChange = Event.None;
	constructor(private readonly observe?: (options: IDocumentDiffProviderOptions) => void) { }

	async computeDiff(original: ITextModel, modified: ITextModel, options: IDocumentDiffProviderOptions, token: CancellationToken): Promise<IDocumentDiff> {
		assert.equal(token.isCancellationRequested, false);
		this.observe?.(options);
		const result = new DefaultLinesDiffComputer().computeDiff(original.getLinesContent(), modified.getLinesContent(), options);
		return { identical: original.getValue() === modified.getValue(), quitEarly: result.hitTimeout, changes: result.changes, moves: result.moves };
	}

	dispose(): void { }

	[Symbol.dispose](): void {
		this.dispose();
	}
}

function createTestDom(): JSDOM {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	setIconResolver(dom.window.document, icon => getIconDefinition(icon));
	return dom;
}

function requiredElement<T extends Element>(ownerDocument: Document, selector: string): T {
	const element = ownerDocument.querySelector<T>(selector);
	if (!element) throw new Error(`Missing ${selector}`);
	return element;
}


test('Diff editor status follows the selected side and ignores the inactive side', async () => {
	const dom = createTestDom();
	using closeWindow = toDisposable(() => dom.window.close());
	dom.window.HTMLCanvasElement.prototype.getContext = () => null;
	const parent = requiredElement<HTMLElement>(dom.window.document, 'main');
	const resourceStore = new BrowserTextResourceStore(new BootstrapTextFiles());
	using models = uriIdentityServices.createInstance(BrowserTextModelService, resourceStore, {});
	using services = new DisposableStore();
	const container = createDiffServices(services);
	using pane = container.createInstance(DiffEditorPane, resourceStore, {
		modelService: models,
		createComputationService: () => new PaneTestDiffComputationService()
	});
	pane.create(parent);
	pane.layout({ width: 600, height: 300 });
	const input = createDiffEditorInput(
		{ resource: URI.file('/status-before.txt'), initialText: 'before\nshared', readOnly: true },
		{ resource: URI.file('/status-after.txt'), initialText: 'after\nshared' },
	);
	await pane.setInput(input, new AbortController().signal);
	const widget = pane.getControl();
	assert.ok(widget);
	using statusbar = new StatusbarService();
	container.registerInstance(IFileTextModelService, models);
	const statusPart = { domNode: parent, activeInput: input, activePane: pane, onDidChangeEditors: Event.None } as unknown as IEditorPart;
	using statusServices = container.createChild();
	statusServices.registerInstance(IEditorPart, statusPart);
	statusServices.registerInstance(IStatusbarService, statusbar);
	using status = statusServices.createInstance(EditorStatusContribution);
	const cursorStatus = () => statusbar.getEntries(StatusbarAlignment.Right).find(item => item.id === 'ash.status.editor.cursor')?.entry.text;
	assert.equal(cursorStatus(), 'Ln 1, Col 1');
	widget.modifiedEditor.focus();
	widget.modifiedEditor.setSelection(new Range(2, 3, 2, 3));
	assert.equal(cursorStatus(), 'Ln 2, Col 3');
	widget.originalEditor.focus();
	widget.originalEditor.setSelection(new Range(1, 4, 1, 4));
	assert.equal(cursorStatus(), 'Ln 1, Col 4');
	widget.modifiedEditor.setSelection(new Range(2, 1, 2, 1));
	assert.equal(cursorStatus(), 'Ln 1, Col 4');
	widget.modifiedEditor.focus();
	assert.equal(cursorStatus(), 'Ln 2, Col 1');
});
