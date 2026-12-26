import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { EditorContextKeys } from '../../../common/editorContextKeys.js';
import { KeybindingWeight } from '../../../../platform/keybinding/common/keybindingsRegistry.js';
import { KeyChord, KeyCode, KeyMod } from '../../../../base/common/keyCodes.js';
import { localize, localize2 } from '../../../../nls.js';
import { isNumber, isObject } from '../../../../base/common/types.js';
import type { ICommandMetadata } from '../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { AccessibilitySignal, IAccessibilitySignalService } from '../../../../platform/accessibilitySignal/browser/accessibilitySignalService.js';
import { RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { DisposableStore, Disposable, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { Emitter } from '../../../../base/common/event.js';
import type { FoldingRange, FoldingRangeProvider } from '../../../common/languages.js';
import type { IModelDeltaDecoration, ITextModel } from '../../../common/model.js';
import { type ICodeEditor, type IEditorMouseEvent, MouseTargetType } from '../../../browser/editorBrowser.js';
import { EditorFoldingModel, type CollapseMemento } from './foldingModel.js';
import { EditorFoldingRangeSource, type EditorFoldingRange, type EditorFoldingRegion } from './foldingRanges.js';
import { Position } from '../../../common/core/position.js';
import { Selection } from '../../../common/core/selection.js';
import { type View } from '../../../browser/view.js';
import { type ILanguageConfigurationService } from '../../../common/languages/languageConfigurationRegistry.js';
import { type ILanguageFeaturesService } from '../../../common/services/languageFeatures.js';
import { TextEditorCapability } from '../../textEditorCapabilities.js';
import {
	EditorAction,
	registerEditorAction,
	registerEditorContribution,
	registerInstantiatedEditorAction,
	type ServicesAccessor,
} from '../../../browser/editorFeatureRegistration.js';
import { EditorHiddenRangeModel } from './hiddenRangeModel.js';
import { IndentIndex, foldingKernel, unpackRanges } from './foldingIndex.js';
import { computeEditorIndentFoldingRanges, type EditorIndentFoldingOptions } from './indentRangeProvider.js';
import { computeEditorLanguageFoldingRanges, mergeEditorFoldingRanges } from './syntaxRangeProvider.js';
import { FoldingRangeService } from '../common/languageFoldingRanges.js';
import { FoldingDecorationProvider } from './foldingDecorations.js';
import { EditorOption } from '../../../common/config/editorOptions.js';
import { Range } from '../../../common/core/range.js';
import './folding.css';

const foldingEnabled = new RawContextKey<boolean>('foldingEnabled', false);

export type FoldingRangeProviderSelector = (providers: FoldingRangeProvider[], document: ITextModel) => FoldingRangeProvider[] | undefined;

// Registrations live in one JavaScript realm; each editor owns its change subscription.
const providerSelectors: { readonly select: FoldingRangeProviderSelector; }[] = [];
const providerSelectionChanged = new Emitter<void>();

interface FoldingStateMemento {
	readonly collapsedRegions?: CollapseMemento;
	readonly lineCount?: number;
}

class FoldingDecorationPresenter extends Disposable {
	private readonly controls;
	private renderedRegions?: readonly EditorFoldingRegion[];
	private visibleWindow = '';

	constructor(private readonly editor: ICodeEditor, private readonly folding: EditorFoldingModel, private readonly decorations: FoldingDecorationProvider) {
		super();
		this.controls = editor.createDecorationsCollection();
		this._register(folding.onDidChange(() => this.refresh(false)));
		this._register(folding.model.onDidChangeContent(change => {
			// An Enter at a header's end moves its tracked decoration into the body.
			// Reanchor visible controls to physical headers when line structure changes.
			if (change.changes.some(edit => edit.range.startLineNumber !== edit.range.endLineNumber || /[\r\n]/u.test(edit.text))) this.refresh();
		}));
		this._register(editor.onDidScrollChange(() => this.refresh(false)));
		this._register(editor.onDidLayoutChange(() => this.refresh(false)));
		this._register(editor.onDidChangeConfiguration(event => {
			if (event.hasChanged(EditorOption.showFoldingControls) || event.hasChanged(EditorOption.foldingHighlight)) this.refresh();
		}));
		this._register(toDisposable(() => this.controls.clear()));
		this.refresh();
	}

	private refresh(force = true): void {
		const visible = this.editor.getVisibleRanges();
		const window = visible.map(range => `${range.startLineNumber}:${range.endLineNumber}`).join(',');
		// Updating hidden lines can synchronously deliver a layout event before
		// the folding event. Both describe the same immutable region snapshot.
		const regions = this.folding.regions;
		if (!force && window === this.visibleWindow && regions === this.renderedRegions) return;
		this.renderedRegions = regions;
		this.visibleWindow = window;
		this.decorations.showFoldingControls = this.editor.getOption(EditorOption.showFoldingControls);
		this.decorations.showFoldingHighlights = this.editor.getOption(EditorOption.foldingHighlight);
		let hiddenThrough = -1;
		// The folding model retains every region. Offscreen gutter controls need
		// no tracked decorations; scrolling installs their presentation on demand.
		const next: IModelDeltaDecoration[] = [];
		let viewport = 0;
		for (const region of regions) {
			const startLineNumber = region.startLineIndex + 1;
			const endLineNumber = region.endLineIndex + 1;
			const hidden = region.endLineIndex <= hiddenThrough;
			if (region.collapsed && region.endLineIndex > hiddenThrough) hiddenThrough = region.endLineIndex;
			if (hidden) continue;
			while (viewport < visible.length && visible[viewport].endLineNumber < startLineNumber) viewport++;
			if (viewport === visible.length) break;
			if (visible[viewport].startLineNumber > startLineNumber) continue;
			next.push({
				range: new Range(
					startLineNumber,
					this.folding.model.getLineMaxColumn(startLineNumber),
					endLineNumber,
					this.folding.model.getLineMaxColumn(endLineNumber),
				),
				options: this.decorations.getDecorationOption(
					region.collapsed,
					hidden,
					region.source === EditorFoldingRangeSource.Manual,
				),
			});
		}
		this.controls.set(next);
	}
}

class FoldingRangeSource extends Disposable {
	private index?: IndentIndex;
	private activeProviders: readonly FoldingRangeProvider[] = [];
	private lastProviderResult?: { input: readonly FoldingRange[]; output: readonly EditorFoldingRange[]; total: number; };
	private request: CancellationTokenSource | undefined;
	private readonly providerListeners = this._register(new DisposableStore());
	private readonly scheduledRefresh = this._register(new RunOnceScheduler(() => this.refresh(), 200));

	constructor(
		private readonly editor: ICodeEditor,
		private readonly folding: EditorFoldingModel,
		private readonly service: FoldingRangeService,
		private readonly limitReporter: RangesLimitReporter,
		private readonly options: {
			readonly configuration?: IConfigurationService;
			readonly configurations: ILanguageConfigurationService;
			readonly languageFeaturesService: ILanguageFeaturesService;
			readonly onError: (error: unknown) => void;
		},
	) {
		super();
		// Tracked folds move with each edit. Resolve the provider ranges once the
		// burst settles, or immediately if a fold command needs the local ranges.
		this._register(toDisposable(() => this.index?.dispose()));
		this._register(folding.model.onDidChangeContent(change => {
			this.index?.change(change, folding.model.lineCount);
			this.request?.dispose(true);
			this.scheduledRefresh.schedule();
		}));
		this._register(folding.onWillChangeFoldState(() => {
			if (this.scheduledRefresh.isScheduled()) this.refresh(true);
		}));
		const reset = () => {
			this.index?.dispose();
			this.index = undefined;
			this.lastProviderResult = undefined;
			this.refresh();
		};
		this._register(folding.model.onDidChangeLanguage(reset));
		this._register(folding.model.onDidChangeOptions(event => { if (event.tabSize) reset(); }));
		this._register(folding.model.onDidChangeTokens(() => { if (!folding.model.tokenization.syntaxTree) this.scheduledRefresh.schedule(); }));
		this._register(options.configurations.onDidChange(reset));
		if (options.configuration) this._register(options.configuration.onDidChangeConfiguration(event => { if (event.affectsConfiguration('editor.defaultFoldingRangeProvider')) this.refresh(); }));
		this._register(options.languageFeaturesService.foldingRangeProvider.onDidChange(() => this.refresh()));
		this._register(providerSelectionChanged.event(() => this.refresh()));
		this._register(editor.onDidChangeConfiguration(event => {
			if (event.hasChanged(EditorOption.folding) || event.hasChanged(EditorOption.foldingStrategy) || event.hasChanged(EditorOption.foldingMaximumRegions)) reset();
		}));
		this._register(toDisposable(() => this.request?.dispose(true)));
		this.refresh();
	}

	private refresh(immediate = false): void {
		this.scheduledRefresh.cancel();
		this.request?.dispose(true);
		this.providerListeners.clear();
		if (!this.editor.getOption(EditorOption.folding)) {
			this.activeProviders = [];
			this.limitReporter.update(0, false);
			this.folding.setRanges([]);
			return;
		}
		const indentationOnly = this.editor.getOption(EditorOption.foldingStrategy) === 'indentation';
		const model = this.folding.model;
		const kernel = foldingKernel();
		const local = () => {
			const rules = this.options.configurations.getLanguageConfiguration(model.getLanguageId()).foldingRules;
			const limit = this.limitReporter.limit;
			const options: EditorIndentFoldingOptions = {
				markers: rules?.markers, offSide: rules?.offSide, limit,
				report: total => this.limitReporter.update(total, total > limit ? limit : false),
			};
			if (kernel) this.index ??= new IndentIndex(kernel, options, limit);
			const indentation = this.index?.compute(model) ?? computeEditorIndentFoldingRanges(model, options);
			if (indentationOnly) {
				this.publish(this.index ? indentation : [...indentation].sort((a, b) => a.startLineIndex - b.startLineIndex));
			} else {
				this.applyRanges(false, computeEditorLanguageFoldingRanges(model, model.getLanguageId(), this.options.configurations), indentation);
			}
		};
		if (indentationOnly || !this.options.languageFeaturesService.foldingRangeProvider.has(model)) {
			this.activeProviders = [];
			local();
			return;
		}
		// Pending extensions must not leave a newly attached editor without controls.
		const provisional = immediate || (!model.tokenization.syntaxTree && !this.folding.regions.length);
		if (provisional) local();
		const request = this.request = new CancellationTokenSource();
		let selected = FoldingController.getFoldingRangeProviders(this.options.languageFeaturesService, this.folding.model);
		const preferred = this.options.configuration?.getValue<string | null>('editor.defaultFoldingRangeProvider', { overrideIdentifier: this.folding.model.getLanguageId(), resource: this.folding.model.uri });
		if (preferred) selected = selected.filter(provider => provider.id === preferred);
		for (const provider of selected) {
			if (provider.onDidChange) this.providerListeners.add(provider.onDidChange(() => this.scheduledRefresh.schedule()));
		}
		void this.service.provideFoldingRanges(this.folding.model.getLanguageId(), request.token, selected, this.options.onError).then(ranges => {
			if (request.token.isCancellationRequested || this.request !== request) return;
			if (ranges === undefined) {
				this.activeProviders = [];
				if (!provisional) local();
				return;
			}
			const sameSource = selected.length === this.activeProviders.length && selected.every((provider, i) => provider === this.activeProviders[i]);
			this.activeProviders = selected;
			if (sameSource && this.lastProviderResult?.input === ranges) {
				const { total, output } = this.lastProviderResult;
				const limit = this.limitReporter.limit;
				this.limitReporter.update(total, total > limit ? limit : false);
				this.publish(output, total <= limit);
				return;
			}
			const output = this.applyRanges(sameSource, ranges.map(range => ({ startLineIndex: range.start - 1, endLineIndex: range.end - 1 })));
			this.lastProviderResult = { input: ranges, output, total: this.limitReporter.computed };
		}).catch(error => {
			if (!request.token.isCancellationRequested) this.options.onError(error);
		});
	}

	private publish(ranges: readonly EditorFoldingRange[], recover = false): void {
		this.folding.setProviderRanges(ranges, this.editor.getSelections() ?? [], recover);
	}

	private applyRanges(recover: boolean, ...ranges: readonly (readonly EditorFoldingRange[])[]): readonly EditorFoldingRange[] {
		const limit = this.limitReporter.limit;
		const kernel = foldingKernel();
		if (kernel) {
			const input = new Uint32Array(ranges.reduce((size, source) => size + source.length * 2, 0));
			let i = 0;
			for (const source of ranges) for (const range of source) {
				input[i++] = range.startLineIndex;
				input[i++] = range.endLineIndex;
			}
			const result = kernel.merge_ranges(input, this.folding.model.lineCount, limit);
			this.limitReporter.update(result[0], result[0] > limit ? limit : false);
			const output = unpackRanges(result, 1);
			this.publish(output, recover && result[0] <= limit);
			return output;
		}
		const ordered = mergeEditorFoldingRanges(...ranges);
		this.limitReporter.update(ordered.length, ordered.length > limit ? limit : false);
		if (ordered.length <= limit) {
			this.publish(ordered, recover);
			return ordered;
		}
		const enclosingEnds: number[] = [];
		const ranked = ordered.map((range, index) => {
			while (enclosingEnds.length && enclosingEnds.at(-1)! < range.startLineIndex) {
				enclosingEnds.pop();
			}
			const depth = enclosingEnds.length;
			enclosingEnds.push(range.endLineIndex);
			return { range, depth, index };
		});
		const selected = ranked.sort((left, right) => left.depth - right.depth || left.index - right.index).slice(0, limit);
		const output = selected.sort((left, right) => left.index - right.index).map(item => item.range);
		this.publish(output);
		return output;
	}
}

/** Applies editor actions and gutter controls to the existing folding model. */
export class FoldingController extends Disposable {
	public static readonly ID = 'editor.contrib.folding';

	public static getFoldingRangeProviders(languageFeaturesService: ILanguageFeaturesService, model: ITextModel): FoldingRangeProvider[] {
		const providers = languageFeaturesService.foldingRangeProvider.ordered(model);
		return providerSelectors.at(-1)?.select(providers, model) ?? providers;
	}

	public static setFoldingRangeProviderSelector(selector: FoldingRangeProviderSelector): IDisposable {
		const registration = { select: selector };
		providerSelectors.push(registration);
		providerSelectionChanged.fire();
		return toDisposable(() => {
			// Host teardown can follow transport disposal. Removing policy must not start new requests.
			providerSelectors.splice(providerSelectors.indexOf(registration), 1);
		});
	}

	public static get(editor: ICodeEditor): FoldingController | null {
		return editor.getContribution<FoldingController>(FoldingController.ID);
	}

	private readonly viewport: View;
	private readonly editor: ICodeEditor;
	private readonly folding: EditorFoldingModel;

	constructor(
		editor: ICodeEditor,
		viewport: View,
		folding: EditorFoldingModel,
		public readonly limitReporter: RangesLimitReporter,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IAccessibilitySignalService signals: IAccessibilitySignalService,
	) {
		super();
		this.viewport = viewport;
		this.editor = editor;
		this.folding = folding;
		try {
			if (this.viewport.textModel !== this.editor.getModel() || this.viewport.textModel !== this.folding.model) {
				throw new TypeError('Stanza folding dependencies must share one text model');
			}
			if (folding.model.largeFile.tooLargeForTokenization) return;
			const enabled = foldingEnabled.bindTo(contextKeyService);
			const updateEnabled = (): void => enabled.set(editor.getOption(EditorOption.folding));
			updateEnabled();
			this._register(toDisposable(() => enabled.reset()));
			this._register(this.editor.onMouseDown(event => this.handleGutterPointerDown(event)));
			this._register(editor.onDidChangeConfiguration(event => {
				if (event.hasChanged(EditorOption.folding)) updateEnabled();
			}));
			let previousFold: number | undefined;
			const cue = this._register(new RunOnceScheduler(() => {
				if (!editor.hasTextFocus()) { return; }
				const line = editor.getPosition()?.lineNumber;
				const folded = line !== undefined && folding.regions.some(region => region.collapsed && region.startLineIndex === line - 1);
				if (folded && previousFold !== line) { void signals.playSignal(AccessibilitySignal.foldedArea); }
				previousFold = folded ? line : undefined;
			}, 250));
			this._register(editor.onDidChangeCursorPosition(() => cue.schedule()));
			this._register(folding.onDidChange(() => cue.schedule()));
			this._register(editor.onDidFocusEditorText(() => cue.schedule()));
			this._register(editor.onDidBlurEditorText(() => { cue.cancel(); previousFold = undefined; }));
		} catch (error) {
			this.dispose();
			throw error;
		}
	}

	public saveViewState(): FoldingStateMemento {
		if (!this.editor.getModel() || !this.editor.getOption(EditorOption.folding)
			|| this.folding.model.largeFile.tooLargeForTokenization) return {};
		const collapsedRegions = this.folding.getMemento();
		return {
			...(collapsedRegions ? { collapsedRegions } : {}),
			lineCount: this.folding.model.lineCount,
		};
	}

	public restoreViewState(state: FoldingStateMemento | undefined): void {
		if (!state?.collapsedRegions?.length || !this.editor.getOption(EditorOption.folding)
			|| this.folding.model.largeFile.tooLargeForTokenization) return;
		this.folding.applyMemento(state.collapsedRegions);
	}

	private handleGutterPointerDown(event: IEditorMouseEvent): void {
		if (!this.editor.getOption(EditorOption.folding)) return;
		const target = event.target;
		const foldingMarker = target.element?.closest('.folding-control');
		if (target.type !== MouseTargetType.GUTTER_LINE_DECORATIONS || !foldingMarker || !target.position) return;
		const lineIndex = target.position.lineNumber - 1;
		event.event.preventDefault();
		event.event.stopPropagation();
		this.viewport.domNode.domNode.focus({ preventScroll: true });
		const region = this.folding.toggleAtLine(lineIndex);
		if (region?.collapsed) this.relocateHiddenSelections([region]);
	}

	public setContainingFoldCollapsed(collapsed: boolean, options: FoldingArguments = {}): void {
		if (!this.editor.getOption(EditorOption.folding)) return;
		const lines = options.selectionLines ?? this.editor.getSelections()?.map(selection => selection.startLineNumber - 1) ?? [];
		let scope: { levels: number; direction: 'up' | 'down'; } | undefined;
		if (!collapsed || options.levels !== undefined || options.direction !== undefined) {
			scope = { levels: options.levels || 1, direction: options.direction === 'up' ? 'up' : 'down' };
		}
		this.folding.setContainingLinesCollapsed(lines, collapsed, scope);
		if (collapsed) this.relocateHiddenSelections(this.folding.regions);
		this.revealPosition();
	}

	public setAllCollapsed(collapsed: boolean): void {
		if (!this.editor.getOption(EditorOption.folding)) return;
		if (!this.folding.setAllCollapsed(collapsed)) return;
		if (collapsed) this.relocateHiddenSelections(this.folding.regions);
		this.revealPosition();
	}

	public setContainingFoldRecursively(collapsed: boolean): void {
		if (!this.editor.getOption(EditorOption.folding)) return;
		const lines = new Set(this.editor.getSelections()?.map(selection => selection.startLineNumber - 1));
		for (const line of lines) {
			if (collapsed) this.folding.collapseContainingRegionRecursively(line);
			else this.folding.expandContainingRegionRecursively(line);
		}
		if (collapsed) this.relocateHiddenSelections(this.folding.regions);
		this.revealPosition();
	}

	public createManualRanges(): void {
		if (!this.editor.getOption(EditorOption.folding)) return;
		const selections = this.editor.getSelections();
		if (!selections) return;
		const next = selections.map(selection => {
			const endLineIndex = selection.endColumn === 1 && selection.endLineNumber > selection.startLineNumber
				? selection.endLineNumber - 2
				: selection.endLineNumber - 1;
			const region = this.folding.addManualRange(selection.startLineNumber - 1, endLineIndex);
			return region ? Selection.fromPositions(new Position(selection.startLineNumber, 1)) : selection;
		});
		this.editor.setSelections(next, 'folding');
		this.revealPosition();
	}

	public removeManualRanges(): void {
		if (!this.editor.getOption(EditorOption.folding)) return;
		this.folding.removeManualRanges(this.editor.getSelections() ?? []);
		this.revealPosition();
	}

	public setCollapsedToLevel(level: number): void {
		if (!this.editor.getOption(EditorOption.folding)) return;
		const lines = this.editor.getSelections()?.map(selection => selection.startLineNumber - 1) ?? [];
		if (!this.folding.collapseToLevel(level, lines)) return;
		this.revealPosition();
	}

	private relocateHiddenSelections(regions: readonly EditorFoldingRegion[]): void {
		const relocate = (position: Position): Position => {
			const line = position.lineNumber - 1;
			for (const region of regions) {
				if (region.startLineIndex >= line) break;
				if (region.collapsed && line <= region.endLineIndex) {
					return new Position(region.startLineIndex + 1, this.folding.model.getLineMaxColumn(region.startLineIndex + 1));
				}
			}
			return position;
		};
		const selections = this.editor.getSelections() ?? [];
		const next = selections.map(selection => Selection.fromPositions(
			relocate(selection.getSelectionStart()), relocate(selection.getPosition())));
		if (next.some((selection, index) => !selection.equalsSelection(selections[index]!))) {
			this.editor.setSelections(next, 'folding');
		}
	}

	private revealPosition(): void {
		const position = this.editor.getPosition();
		if (position) this.editor.revealPositionInCenterIfOutsideViewport(position);
	}
}

registerEditorContribution({
	id: FoldingController.ID,
	configure: context => {
		const folding = context.register(new EditorFoldingModel(context.model));
		const hidden = context.register(new EditorHiddenRangeModel(context.model, folding));
		context.provideService(TextEditorCapability.folding, folding);
		const syncHiddenAreas = (): void => context.viewModel.setHiddenAreas(hidden.hiddenRanges);
		syncHiddenAreas();
		context.register(toDisposable(() => context.viewModel.setHiddenAreas([])));
		context.register(hidden.onDidChange(syncHiddenAreas));
	},
	install: context => {
		if (context.kind !== 'text' || context.model.largeFile.tooLargeForTokenization) return;
		const folding = context.getService(TextEditorCapability.folding);
		const service = context.register(new FoldingRangeService(context.model, context.languageFeaturesService.foldingRangeProvider, context.model.uri));
		const reporter = context.register(new RangesLimitReporter(context.editor));
		context.register(new FoldingRangeSource(context.editor, folding, service, reporter, {
			configuration: context.getOptionalService(IConfigurationService),
			configurations: context.configurations,
			languageFeaturesService: context.languageFeaturesService,
			onError: context.onLanguageError,
		}));
		context.register(new FoldingDecorationPresenter(context.editor, folding, new FoldingDecorationProvider(context.editor)));
		return context.instantiationService.createInstance(FoldingController, context.editor, context.view, folding, reporter);
	},
});

/** Exposes the range source's result before its existing priority-based truncation. */
export class RangesLimitReporter extends Disposable {
	private readonly changed = this._register(new Emitter<void>());
	public readonly onDidChange = this.changed.event;
	private value: { computed: number; limited: number | false; } = { computed: 0, limited: false };
	constructor(private readonly editor: ICodeEditor) { super(); }
	public get limit(): number { return this.editor.getOption(EditorOption.foldingMaximumRegions); }
	public get computed(): number { return this.value.computed; }
	public get limited(): number | false { return this.value.limited; }
	public update(computed: number, limited: number | false): void {
		if (computed === this.value.computed && limited === this.value.limited) return;
		this.value = { computed, limited };
		this.changed.fire();
	}
}

interface FoldingArguments {
	levels?: number;
	direction?: 'up' | 'down';
	selectionLines?: number[];
}

function foldingArgumentsConstraint(args: unknown): boolean {
	if (args === undefined) {
		return true;
	}
	if (!isObject(args)) {
		return false;
	}
	const options = args as FoldingArguments;
	return (options.levels === undefined || isNumber(options.levels))
		&& (options.direction === undefined || typeof options.direction === 'string')
		&& (options.selectionLines === undefined || Array.isArray(options.selectionLines) && options.selectionLines.every(isNumber));
}

function createFoldingMetadata(collapsed: boolean): ICommandMetadata {
	return {
		description: collapsed
			? localize2('folding.fold.description', 'Collapse the selected folding ranges.')
			: localize2('folding.unfold.description', 'Expand the selected folding ranges.'),
		args: [{
			name: localize('folding.arguments', 'Folding options'),
			description: localize('folding.arguments.description', 'levels sets the number of levels (default: 1). direction selects up or down. selectionLines supplies zero-based lines instead of the current selections. Fold without levels or direction finds the first expanded range at each line or above it.'),
			constraint: foldingArgumentsConstraint,
			schema: {
				type: 'object',
				properties: {
					levels: collapsed ? { type: 'number' } : { type: 'number', default: 1 },
					direction: collapsed
						? { type: 'string', enum: ['up', 'down'] }
						: { type: 'string', enum: ['up', 'down'], default: 'down' },
					selectionLines: { type: 'array', items: { type: 'number' } },
				},
			},
		}],
	};
}

class FoldAction extends EditorAction {
	constructor() {
		super({
			id: 'editor.fold',
			label: localize2('fold', 'Fold'),
			metadata: createFoldingMetadata(true),
			precondition: foldingEnabled.isEqualTo(true),
			kbOpts: {
				primary: KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.BracketLeft,
				mac: { primary: KeyMod.CtrlCmd | KeyMod.Alt | KeyCode.BracketLeft },
				weight: KeybindingWeight.EditorContrib,
				kbExpr: EditorContextKeys.editorTextFocus.isEqualTo(true),
			},
		});
	}

	public run(_accessor: ServicesAccessor, editor: ICodeEditor, args: FoldingArguments): void {
		FoldingController.get(editor)?.setContainingFoldCollapsed(true, args);
	}
}

class UnfoldAction extends EditorAction {
	constructor() {
		super({
			id: 'editor.unfold',
			label: localize2('unfold', 'Unfold'),
			metadata: createFoldingMetadata(false),
			precondition: foldingEnabled.isEqualTo(true),
			kbOpts: {
				primary: KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.BracketRight,
				mac: { primary: KeyMod.CtrlCmd | KeyMod.Alt | KeyCode.BracketRight },
				weight: KeybindingWeight.EditorContrib,
				kbExpr: EditorContextKeys.editorTextFocus.isEqualTo(true),
			},
		});
	}

	public run(_accessor: ServicesAccessor, editor: ICodeEditor, args: FoldingArguments): void {
		FoldingController.get(editor)?.setContainingFoldCollapsed(false, args);
	}
}

registerEditorAction(FoldAction);
registerEditorAction(UnfoldAction);

function registerFoldChord(
	id: string,
	label: ReturnType<typeof localize2>,
	key: KeyCode,
	run: (controller: FoldingController) => void,
): void {
	registerInstantiatedEditorAction(new class extends EditorAction {
		constructor() {
			super({
				id,
				label,
				precondition: foldingEnabled.isEqualTo(true),
				kbOpts: {
					primary: KeyChord(KeyMod.CtrlCmd | KeyCode.KeyK, KeyMod.CtrlCmd | key),
					weight: KeybindingWeight.EditorContrib,
					kbExpr: EditorContextKeys.editorTextFocus.isEqualTo(true),
				},
			});
		}

		run(_accessor: ServicesAccessor, editor: ICodeEditor): void {
			const controller = FoldingController.get(editor);
			if (controller) run(controller);
		}
	}());
}

registerFoldChord(
	'editor.foldAll', localize2('foldAll', 'Fold All'), KeyCode.Digit0,
	controller => controller.setAllCollapsed(true),
);
registerFoldChord(
	'editor.unfoldAll', localize2('unfoldAll', 'Unfold All'), KeyCode.KeyJ,
	controller => controller.setAllCollapsed(false),
);
registerFoldChord(
	'editor.foldRecursively', localize2('foldRecursively', 'Fold Recursively'), KeyCode.BracketLeft,
	controller => controller.setContainingFoldRecursively(true),
);
registerFoldChord(
	'editor.unfoldRecursively', localize2('unfoldRecursively', 'Unfold Recursively'), KeyCode.BracketRight,
	controller => controller.setContainingFoldRecursively(false),
);
registerFoldChord(
	'editor.createFoldingRangeFromSelection', localize2('createManualFoldRange', 'Create Folding Range from Selection'), KeyCode.Comma,
	controller => controller.createManualRanges(),
);
registerFoldChord(
	'editor.removeManualFoldingRanges', localize2('removeManualFoldRanges', 'Remove Manual Folding Ranges'), KeyCode.Period,
	controller => controller.removeManualRanges(),
);
for (let level = 1; level <= 7; level++) {
	registerFoldChord(
		`editor.foldLevel${level}`, localize2('foldLevel', 'Fold Level {0}', level), KeyCode.Digit0 + level,
		controller => controller.setCollapsedToLevel(level),
	);
}
