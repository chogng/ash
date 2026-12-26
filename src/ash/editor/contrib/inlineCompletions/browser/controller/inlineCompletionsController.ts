import { CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { canRename, renameSymbol } from '../model/renameSymbolProcessor.js';
import { SnippetController2 } from '../../../snippet/browser/snippetController2.js';
import { TextReplacement } from '../../../../common/core/edits/textEdit.js';
import { computeGhostText } from '../model/computeGhostText.js';
import { Position } from '../../../../common/core/position.js';
import '../media/inlineCompletions.css';
import { getSecondaryEdits, getInlineSuggestion, partialAcceptText, type InlineCompletionStatus, type InlineSuggestion } from '../model/inlineCompletionsModel.js';
import { localize } from '../../../../../nls.js';
import type { InlineEditAction } from '../view/inlineEdits/components/gutterIndicatorView.js';
import { InlineSuggestionsView } from '../view/inlineSuggestionsView.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { registerEditorContribution } from '../../../../browser/editorFeatureRegistration.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { Range } from '../../../../common/core/range.js';
import { Selection } from '../../../../common/core/selection.js';
import { type ICodeEditor } from '../../../../browser/editorBrowser.js';
import { ICodeEditorService } from '../../../../browser/services/codeEditorService.js';
import { IInlineCompletionsService } from '../../../../browser/services/inlineCompletionsService.js';
import { type View } from '../../../../browser/view.js';
import { isCompletionsEnabledFromObject } from '../../../../common/services/completionsEnablement.js';
import { type Event } from '../../../../../base/common/event.js';
import { type EditorCommandEvent } from '../../../../browser/editorFeatureRegistration.js';
import { TriggerInlineEditCommandsRegistry } from '../../../../browser/triggerInlineEditCommandsRegistry.js';
import { TextModelChangeReason, type TextModelChange } from '../../../../common/core/textChange.js';
import { TrackedRangeStickiness } from '../../../../common/model.js';
import { type TextModel } from '../../../../common/model/textModel.js';
import { type LanguageFeatureRegistry } from '../../../../common/languageFeatureRegistry.js';
import { TypingInterval } from '../model/typingSpeed.js';
import { InlineCompletionsSource } from '../model/inlineCompletionsSource.js';
import { provideInlineCompletions } from '../model/provideInlineCompletions.js';
import { InlineCompletionTriggerKind, type Command, type IInlineCompletionChangeHint, type InlineCompletionsProvider, type TextEdit } from '../../../../common/languages.js';
import { EditSources } from '../../../../common/textModelEditSource.js';
import { RunOnceScheduler } from '../../../../../base/common/async.js';
import { StopWatch } from '../../../../../base/common/stopwatch.js';
import { ILanguageFeatureDebounceService, type IFeatureDebounceInformation } from '../../../../common/services/languageFeatureDebounce.js';
import { ILanguageConfigurationService } from '../../../../common/languages/languageConfigurationRegistry.js';
import { EditorOption } from '../../../../common/config/editorOptions.js';
import { IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { type IObservable, observableValue } from '../../../../../base/common/observable.js';
import { bindContextKey } from '../../../../../platform/observable/common/platformObservableUtils.js';
import { InlineCompletionContextKeys } from './inlineCompletionContextKeys.js';
import { DataChannelForwardingTelemetryService } from '../../../../../platform/dataChannel/browser/forwardingTelemetryService.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { AccessibilitySignal, IAccessibilitySignalService } from '../../../../../platform/accessibilitySignal/browser/accessibilitySignalService.js';

type CompletionEndOfLife = { accepted: boolean; durationMs: number; };
type CompletionEndOfLifeClassification = {
	owner: 'lanxi';
	comment: 'Inline completion lifecycle without document or suggestion content.';
	accepted: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the suggestion was accepted.'; };
	durationMs: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; comment: 'Time the suggestion remained available in milliseconds.'; isMeasurement: true; };
};

/** Owns one editor’s requests, preview, and acceptance transaction. */
export class InlineCompletionsController extends Disposable {
	public static readonly ID = 'editor.contrib.inlineCompletions';

	public static get(editor: ICodeEditor): InlineCompletionsController | null {
		return editor.getContribution<InlineCompletionsController>(InlineCompletionsController.ID);
	}

	private readonly view: InlineSuggestionsView;
	private candidates: InlineSuggestion[] = [];
	private index = 0;
	private jumping = false;
	private trackedEdit: { id: string; original: string; } | undefined;
	private collapsed = false;
	private readonly alternative = observableValue(this, false);
	private renameRequest: CancellationTokenSource | undefined;
	private readonly shouldJump = observableValue(this, false);
	private readonly cursorBeforeGhostText = observableValue(this, false);
	private source: InlineCompletionsSource | undefined;
	private partialEdit = false;
	private changeHint: IInlineCompletionChangeHint | undefined;
	private suggestion: InlineSuggestion | undefined;

	private readonly typing: TypingInterval;
	private readonly suppressSuggestions = observableValue<boolean | undefined>(this, undefined);
	private readonly debounce: IFeatureDebounceInformation;
	private readonly scheduler: RunOnceScheduler;
	private composing = false;
	private readonly completionStatus = observableValue<InlineCompletionStatus>(this, 'noSuggestion');
	public readonly status: IObservable<InlineCompletionStatus> = this.completionStatus;
	private readonly telemetry: DataChannelForwardingTelemetryService;
	private completionStarted = 0;
	private completionAccepted = false;

	constructor(
		private readonly editor: ICodeEditor,
		viewport: View,
		private readonly model: TextModel,
		private readonly providers: LanguageFeatureRegistry<InlineCompletionsProvider>,
		onDidExecuteCommand: Event<EditorCommandEvent> | undefined,
		private readonly onError: (error: unknown) => void,
		@IContextKeyService private readonly contextKeyService: IContextKeyService,
		@IInlineCompletionsService private readonly inlineCompletionsService: IInlineCompletionsService,
		@ILanguageFeatureDebounceService debounceService: ILanguageFeatureDebounceService,
		@ILanguageConfigurationService private readonly languageConfigurationService: ILanguageConfigurationService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IAccessibilitySignalService private readonly signals: IAccessibilitySignalService,
	) {
		super();
		this.typing = this._register(new TypingInterval(model));
		this.telemetry = instantiationService.createInstance(DataChannelForwardingTelemetryService);
		// Clear the state while its context binding is still subscribed during disposal.
		this._register(toDisposable(() => {
			this.completionStatus.set('noSuggestion');
			this.shouldJump.set(false);
			this.alternative.set(false);
			this.cursorBeforeGhostText.set(false);
		}));
		this._register(bindContextKey(InlineCompletionContextKeys.suppressSuggestions, contextKeyService, reader => this.suppressSuggestions.read(reader)));
		this._register(bindContextKey(InlineCompletionContextKeys.inlineSuggestionVisible, contextKeyService, reader => this.status.read(reader) === 'ghostText'));
		this._register(bindContextKey(InlineCompletionContextKeys.inlineSuggestionAlternativeActionVisible, contextKeyService, reader => this.alternative.read(reader)));
		this._register(bindContextKey(InlineCompletionContextKeys.inlineEditVisible, contextKeyService, reader => this.status.read(reader) === 'inlineEdit'));
		this._register(bindContextKey(InlineCompletionContextKeys.tabShouldJumpToInlineEdit, contextKeyService, reader => this.shouldJump.read(reader)));
		for (const key of [InlineCompletionContextKeys.tabShouldAcceptInlineEdit, InlineCompletionContextKeys.cursorAtInlineEdit]) {
			this._register(bindContextKey(key, contextKeyService, reader => this.status.read(reader) === 'inlineEdit' && !this.shouldJump.read(reader)));
		}
		this._register(bindContextKey(InlineCompletionContextKeys.cursorBeforeGhostText, contextKeyService, reader => this.cursorBeforeGhostText.read(reader)));
		if (editor.getModel() !== model || viewport.textModel !== model) throw new TypeError('Inline completion dependencies must share one text model');
		this.debounce = debounceService.for(providers, 'Inline completions', { min: 50, max: 500 });
		this.scheduler = this._register(new RunOnceScheduler(() => {
			const hint = this.changeHint;
			this.changeHint = undefined;
			void this.trigger('automatic', undefined, false, hint);
		}, this.debounce.default()));
		this.view = this._register(new InlineSuggestionsView(editor, viewport, model, () => this.getActions()));
		this._register(toDisposable(() => this.hide()));
		this._register(editor.onKeyDown(({ browserEvent: event }) => {
			if (event.defaultPrevented || event.isComposing || !this.suggestion || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
			if (event.key === 'Tab' && this.canUseTab()) {
				event.preventDefault();
				event.stopPropagation();
				if (this.shouldJump.get()) this.jump();
				else this.accept();
			} else if (event.key === 'Escape') {
				event.preventDefault();
				this.reject();
			}
		}));
		this._register(inlineCompletionsService.onDidChangeIsSnoozing(snoozing => {
			if (snoozing) {
				this.hide();
			}
		}));
		this._register(editor.onDidChangeCursorSelection(event => {
			if (this.jumping || this.partialEdit) return;
			const selection = editor.getSelection();
			const current = this.suggestion;
			if (current?.kind === 'ghostText' && selection) {
				if (current.item.lifetime.keepOnSelectionChange && event.oldSelections?.length === 1
					&& !event.secondarySelections.length && selection.getEndPosition().equals(event.oldSelections[0]!.getEndPosition())) return;
				if (this.trackedEdit && event.oldModelVersionId !== event.modelVersionId && selection.isEmpty()) return;
			}
			if (current?.kind === 'inlineEdit' && this.trackedEdit && selection?.isEmpty()
				&& (!current.item.showRange || current.item.showRange.containsPosition(selection.getPosition()))) {
				this.shouldJump.set(this.needsJump(current, selection.getPosition()));
				return;
			}
			this.hide();
		}));
		this._register(contextKeyService.onDidChangeContext(event => {
			if (event.keys.has('renameInputVisible') && contextKeyService.getValue('renameInputVisible')) this.hide();
		}));
		this._register(editor.onDidType(() => {
			if (this.trackedEdit && this.suggestion?.kind === 'ghostText') return;
			this.schedule();
		}));
		this._register(editor.onDidPaste(() => this.schedule()));
		this._register(editor.onDidCompositionStart(() => {
			this.composing = true;
			this.hide();
		}));
		this._register(editor.onDidCompositionEnd(() => {
			this.composing = false;
			this.schedule();
		}));
		this._register(editor.onDidBlurEditorText(() => {
			if (!this.editor.getOption(EditorOption.inlineSuggest).keepOnBlur) this.hide();
		}));
		this._register(editor.onDidChangeConfiguration(event => {
			if (event.hasChanged(EditorOption.inlineSuggest) || event.hasChanged(EditorOption.readOnly)) {
				this.hide();
			}
		}));
		const providerListeners = this._register(new DisposableStore());
		const listenToProviders = () => {
			providerListeners.clear();
			for (const provider of providers.ordered(model)) {
				if (provider.onDidChangeInlineCompletions) {
					providerListeners.add(provider.onDidChangeInlineCompletions(hint => {
						if (editor.hasTextFocus()) this.schedule(hint || undefined);
					}));
				}
			}
		};
		listenToProviders();
		this._register(model.onWillDispose(() => this.hide()));
		const resetProviders = () => {
			this.hide();
			listenToProviders();
		};
		this._register(model.onDidChangeLanguage(() => { this.typing.reset(); resetProviders(); }));
		this._register(providers.onDidChange(resetProviders));
		this._register(model.onDidChangeContent(event => this.handleContentChange(event)));
		if (onDidExecuteCommand) {
			const triggerCommands = new Set(TriggerInlineEditCommandsRegistry.getRegisteredCommands());
			this._register(onDidExecuteCommand(event => {
				if (!triggerCommands.has(event.commandId)) return;
				this.schedule();
			}));
		}
	}

	private clearTrackedEdit(): void {
		if (this.trackedEdit && !this.model.isDisposed()) {
			this.model._setTrackedRange(this.trackedEdit.id, null, TrackedRangeStickiness.AlwaysGrowsWhenTypingAtEdges);
		}
		this.trackedEdit = undefined;
	}

	private handleContentChange(event: TextModelChange): void {
		if (this.partialEdit) return;
		const previous = this.suggestion;
		const tracked = this.trackedEdit;
		if (!tracked || !previous || this.completionAccepted || this.renameRequest
			|| event.reason !== TextModelChangeReason.Edit || !event.detailedReasons.length
			|| !event.detailedReasons.every(reason => reason.metadata.source === 'cursor')) {
			this.hide();
			return;
		}
		const range = this.model._getTrackedRange(tracked.id);
		if (!range) return this.hide();
		const original = this.model.getValueInRange(range);
		if (previous.kind === 'ghostText') {
			const cursor = event.resultingSelection?.[0]?.getPosition() ?? this.editor.getPosition();
			const next = cursor && getInlineSuggestion(this.model, { ...previous.item, range }, cursor, this.editor.getOption(EditorOption.inlineSuggest));
			if (next?.kind !== 'ghostText') {
				if (original !== previous.edit.text) previous.item.lifetime.disagree();
				return this.hide();
			}
			this.candidates = [next];
			this.show(0);
			return;
		}
		// A matching prefix can be typed through. Never overwrite an unrelated change inside the prediction.
		if (original !== tracked.original) {
			const added = original.slice(0, original.length - tracked.original.length);
			if (!added || !original.endsWith(tracked.original) || !previous.edit.text.startsWith(added)) return this.hide();
		}
		const position = event.resultingSelection?.[0]?.getPosition() ?? this.editor.getPosition();
		if (!position) return this.hide();
		const next = getInlineSuggestion(this.model, { ...previous.item, range }, position, this.editor.getOption(EditorOption.inlineSuggest));
		if (next?.kind !== 'inlineEdit') return this.hide();
		tracked.original = original;
		this.candidates = [next];
		this.index = 0;
		this.suggestion = next;
		this.shouldJump.set(this.needsJump(next, position));
		this.view.show(next, this.collapsed, () => this.jump());
	}

	private schedule(hint?: IInlineCompletionChangeHint): void {
		if (!this.trackedEdit) this.hide();
		if (!this.editor.getOption(EditorOption.inlineSuggest).enabled || this.editor.getOption(EditorOption.readOnly)) {
			return;
		}
		if (this.isDisposed || this.model.isDisposed() || this.composing || this.inlineCompletionsService.isSnoozing() || !this.providers.has(this.model)) {
			return;
		}
		this.changeHint = hint;
		const delays = this.providers.ordered(this.model).flatMap(p => p.debounceDelayMs !== undefined && Number.isFinite(p.debounceDelayMs) ? [p.debounceDelayMs] : []);
		this.scheduler.schedule(Math.max(delays.length ? Math.max(...delays) : this.debounce.get(this.model), this.editor.getOption(EditorOption.inlineSuggest).minShowDelay));
	}

	public async trigger(triggerKind: 'automatic' | 'explicit' = 'explicit', matchProvider?: (provider: InlineCompletionsProvider) => boolean, editsOnly = false, changeHint?: IInlineCompletionChangeHint): Promise<void> {
		this.hide();
		if (this.editor.getOption(EditorOption.readOnly) || (triggerKind === 'automatic' && !this.editor.getOption(EditorOption.inlineSuggest).enabled)) {
			return;
		}
		if (this.isDisposed || this.model.isDisposed() || this.composing || this.inlineCompletionsService.isSnoozing()) {
			return;
		}
		const selection = this.editor.getSelection();
		if (!selection) return;
		if (!selection.isEmpty()) return;
		const options = this.editor.getOption(EditorOption.inlineSuggest);
		if (this.contextKeyService.getValue('renameInputVisible')) return;
		if (options.suppressInSnippetMode && (this.contextKeyService.getValue('inSnippetMode') || SnippetController2.get(this.editor)?.isInSnippet())) return;
		const source = this.source = new InlineCompletionsSource(this.typing.getTypingInterval());
		this.completionStatus.set('loading');
		const duration = StopWatch.create();
		try {
			const position = selection.getPosition();
			const candidates = await provideInlineCompletions(this.model, this.providers, position, {
				triggerKind: triggerKind === 'explicit' ? InlineCompletionTriggerKind.Explicit : InlineCompletionTriggerKind.Automatic,
				requestUuid: source.requestUuid, selectedSuggestionInfo: undefined,
				requestIssuedDateTime: source.start, earliestShownDateTime: source.start,
				includeInlineEdits: options.edits.enabled, includeInlineCompletions: !editsOnly, changeHint,
			}, source, this.languageConfigurationService, item => getInlineSuggestion(this.model, item, position, options), matchProvider);
			if (this.source !== source) return;
			this.debounce.update(this.model, duration.elapsed());
			this.candidates = candidates;
			if (candidates.length) this.show(0, editsOnly);
			else this.hide();
		} catch (error) {
			if (this.source === source) {
				this.hide();
				this.onError(error);
			}
		}
	}

	private canUseTab(): boolean {
		return !this.editor.getOption(EditorOption.tabFocusMode)
			&& !this.contextKeyService.getValue('suggestWidgetVisible')
			&& !this.contextKeyService.getValue('inSnippetMode');
	}

	private show(index: number, continuation = false): void {
		this.renameRequest?.dispose(true);
		this.alternative.set(canRename(this.editor, this.model, this.candidates[index]!));
		const continuing = this.suggestion?.item.lifetime === this.candidates[index]!.item.lifetime;
		this.suggestion?.item.lifetime.pause();
		this.index = index;
		const suggestion = this.suggestion = this.candidates[index]!;
		this.clearTrackedEdit();
		if (!suggestion.item.additionalTextEdits?.length && (suggestion.kind === 'ghostText'
			? suggestion.item.lifetime.forwardStable : !suggestion.otherDocument && !suggestion.item.jumpToPosition)) {
			this.trackedEdit = {
				id: this.model._setTrackedRange(null, suggestion.edit.range, TrackedRangeStickiness.AlwaysGrowsWhenTypingAtEdges),
				original: this.model.getValueInRange(suggestion.edit.range),
			};
		}
		if (!continuing) this.completionStarted = Date.now();
		this.completionAccepted = false;
		if (!continuing) this.inlineCompletionsService.reportNewCompletion(this.source!.requestUuid);
		this.collapsed = suggestion.kind === 'inlineEdit' && this.editor.getOption(EditorOption.inlineSuggest).edits.showCollapsed;
		const cursor = this.editor.getSelection()!.getPosition();
		const visibleContinuation = continuation && suggestion.kind === 'inlineEdit' && !suggestion.otherDocument && !suggestion.item.jumpToPosition
			&& !this.collapsed && this.editor.getVisibleRanges().some(range => range.containsPosition(suggestion.target));
		this.shouldJump.set(suggestion.kind === 'inlineEdit' && !visibleContinuation && this.needsJump(suggestion, cursor));
		this.cursorBeforeGhostText.set(suggestion.kind === 'ghostText' && cursor.column === suggestion.ghostText.parts[0]?.column);
		const secondary = suggestion.kind === 'ghostText' ? this.secondaryEdits(suggestion.edit)
			.flatMap(edit => computeGhostText(edit, this.model, this.editor.getOption(EditorOption.inlineSuggest).mode) ?? []) : [];
		this.view.show(suggestion, this.collapsed, () => this.jump(), secondary);
		if (suggestion.kind === 'ghostText') {
			const position = new Position(suggestion.ghostText.lineNumber, suggestion.ghostText.parts[0]!.column);
			this.view.showToolbar(position, index, this.candidates.length, delta => this.cycle(delta), () => this.accept(), () => this.reject());
		}
		this.suppressSuggestions.set(suggestion.kind === 'ghostText' ? suggestion.item.lifetime.suppressSuggestions : undefined);
		this.completionStatus.set(suggestion.kind);
		const lifetime = suggestion.item.lifetime;
		const shownCommand = !lifetime.shown && lifetime.original.shownCommand;
		lifetime.show(suggestion, this.view.kind);
		if (shownCommand && this.suggestion === suggestion) this.runCommand(shownCommand, this.source!);
		if (!continuing) void this.signals.playSignal(AccessibilitySignal.inlineSuggestion);
	}

	public cycle(delta: number): void {
		if (this.candidates.length < 2) return;
		this.show((this.index + delta + this.candidates.length) % this.candidates.length);
	}

	private needsJump(suggestion: Extract<InlineSuggestion, { kind: 'inlineEdit'; }>, cursor: Position): boolean {
		if (suggestion.otherDocument || this.collapsed || suggestion.item.jumpToPosition) return true;
		const range = suggestion.change.range;
		return cursor.lineNumber < range.startLineNumber - 1 || cursor.lineNumber > range.endLineNumber + 1;
	}

	private async openPrediction(suggestion: Extract<InlineSuggestion, { kind: 'inlineEdit'; }>): Promise<void> {
		const resource = suggestion.item.uri!;
		const editors = this.editor.invokeWithinContext(accessor => accessor.get(ICodeEditorService));
		let source = this.source;
		this.source = undefined;
		suggestion.item.lifetime.pause();
		this.hide();
		try {
			const target = await editors.openCodeEditor({ resource, options: { selection: Range.fromPositions(suggestion.target) } }, this.editor);
			if (!target || target.getModel()?.uri.toString() !== resource.toString()) return;
			if (suggestion.item.jumpToPosition) {
				suggestion.item.lifetime.accept();
				return;
			}
			const controller = InlineCompletionsController.get(target);
			if (!controller || controller.isDisposed || target.getOption(EditorOption.readOnly) || controller.inlineCompletionsService.isSnoozing()) return;
			const next = getInlineSuggestion(controller.model, { ...suggestion.item, isInlineEdit: true, showRange: undefined }, suggestion.target, target.getOption(EditorOption.inlineSuggest));
			if (!next || next.kind !== 'inlineEdit' || next.otherDocument || next.edit.isEmpty) return;
			controller.hide();
			controller.candidates = [next];
			controller.source = source;
			source = undefined;
			controller.show(0);
			controller.shouldJump.set(false);
		} finally {
			source?.dispose();
		}
	}

	public jump(): void {
		const suggestion = this.suggestion;
		if (suggestion?.kind !== 'inlineEdit') return;
		if (suggestion.otherDocument) {
			void this.openPrediction(suggestion).catch(this.onError);
			return;
		}
		this.jumping = true;
		try {
			this.editor.setPosition(suggestion.target, 'inlineSuggest.jump');
			this.editor.revealRange(Range.fromPositions(suggestion.target));
			this.shouldJump.set(false);
			if (suggestion.item.jumpToPosition && suggestion.edit.isEmpty) {
				suggestion.item.lifetime.accept();
				this.hide();
				void this.trigger('automatic', undefined, true);
				return;
			}
			if (this.collapsed) {
				this.collapsed = false;
				this.view.show(suggestion, false, () => this.jump());
				suggestion.item.lifetime.show(suggestion, this.view.kind);
			}
		} finally {
			this.jumping = false;
		}
	}

	public toggleShowCollapsed(): void {
		if (this.suggestion?.kind !== 'inlineEdit') return;
		this.collapsed = !this.collapsed;
		this.shouldJump.set(this.needsJump(this.suggestion, this.editor.getPosition()!));
		this.view.show(this.suggestion, this.collapsed, () => this.jump());
		this.suggestion.item.lifetime.show(this.suggestion, this.view.kind);
	}

	public acceptNext(kind: 'word' | 'line'): void {
		const suggestion = this.suggestion;
		if (suggestion?.kind !== 'ghostText') return;
		if (suggestion.item.snippet) return this.accept();
		const part = suggestion.ghostText.parts[0]!;
		const cursor = this.editor.getSelection()!.getPosition();
		if (part.column < cursor.column) return this.accept();
		const definition = this.languageConfigurationService.getLanguageConfiguration(this.model.getLanguageId()).wordDefinition;
		const text = partialAcceptText(part.text, kind, definition);
		if (text.length === part.text.length && suggestion.ghostText.parts.length === 1) return this.accept();
		const position = new Position(cursor.lineNumber, part.column);
		const stickiness = TrackedRangeStickiness.AlwaysGrowsWhenTypingAtEdges;
		const tracked = this.model._setTrackedRange(null, suggestion.edit.range, stickiness);
		const additional = (suggestion.item.additionalTextEdits ?? []).map(edit => ({
			edit, id: this.model._setTrackedRange(null, Range.lift(edit.range), TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges),
		}));
		let range: Range | null;
		const additionalTextEdits: TextEdit[] = [];
		try {
			this.partialEdit = true;
			this.applyEdits({ range: Range.fromPositions(position), text }, [], kind);
			const start = this.model._getTrackedRange(tracked)?.getStartPosition();
			const end = this.editor.getSelection()?.getPosition();
			if (start && end) {
				const accepted = this.model.getValueInRange(Range.fromPositions(start, end)).replaceAll('\r\n', '\n').length;
				suggestion.item.lifetime.partial(kind, text.length, part.text.length, accepted);
			}
			range = this.model._getTrackedRange(tracked);
			for (const { edit, id } of additional) {
				const updated = this.model._getTrackedRange(id);
				if (!updated) return;
				additionalTextEdits.push({ ...edit, range: updated });
			}
		} finally {
			this.partialEdit = false;
			this.model._setTrackedRange(tracked, null, stickiness);
			for (const { id } of additional) this.model._setTrackedRange(id, null, stickiness);
		}
		if (!range || !this.source) return this.hide();
		const next = getInlineSuggestion(this.model, { ...suggestion.item, range, additionalTextEdits }, this.editor.getSelection()!.getPosition(), this.editor.getOption(EditorOption.inlineSuggest));
		if (next) {
			this.candidates = [next];
			this.show(0);
		} else this.hide();
	}

	public async acceptAlternativeAction(): Promise<void> {
		if (!this.suggestion || !this.alternative.get() || this.editor.getOption(EditorOption.readOnly)) return;
		this.renameRequest?.dispose(true);
		const request = this.renameRequest = new CancellationTokenSource();
		try {
			const suggestion = this.suggestion;
			using reference = this.source!.retain();
			if (await renameSymbol(this.editor, this.model, suggestion, request.token, this.onError)) {
				suggestion.item.lifetime.accept(true);
				if (this.suggestion === suggestion) this.hide();
			}
		} catch (error) {
			if (!request.token.isCancellationRequested) {
				this.hide();
				this.onError(error);
			}
		} finally {
			if (this.renameRequest === request) this.renameRequest = undefined;
		}
	}

	private getActions(): InlineEditAction[] {
		const suggestion = this.suggestion!;
		const source = this.source!;
		const actions: InlineEditAction[] = [
			{ label: localize('inlineSuggest.commit', 'Accept Inline Suggestion'), run: () => this.accept() },
		];
		if (suggestion.kind === 'inlineEdit') {
			actions.push({ label: localize('inlineEdit.jumpToNext', 'Jump to Next Inline Edit'), run: () => this.jump() },
				{ label: localize('inlineEdit.toggleCollapsed', 'Toggle Collapsed Inline Edit'), run: () => this.toggleShowCollapsed() });
			if (this.alternative.get()) actions.push({ label: localize('inlineEdit.rename', 'Rename Symbol'), run: () => void this.acceptAlternativeAction() });
		}
		for (const { command } of suggestion.item.lifetime.commands) {
			actions.push({ label: command.title, run: () => this.runCommand(command, source) });
		}
		actions.push({ label: localize('inlineSuggest.hide', 'Hide Inline Suggestion'), run: () => this.reject() });
		return actions;
	}

	private runCommand(command: Command, source: InlineCompletionsSource): void {
		const reference = source.retain();
		try {
			void this.editor.invokeWithinContext(accessor => accessor.get(ICommandService)
				.executeCommand(command.id, ...(command.arguments ?? []))).catch(this.onError).finally(() => reference.dispose());
		} catch (error) {
			reference.dispose();
			this.onError(error);
		}
	}

	public accept(): void {
		const suggestion = this.suggestion;
		if (!suggestion || this.editor.getOption(EditorOption.readOnly)) return;
		if (suggestion.kind === 'inlineEdit' && (suggestion.otherDocument || suggestion.item.jumpToPosition && suggestion.edit.isEmpty)) {
			this.jump();
			return;
		}
		const { item, edit } = suggestion;
		const source = this.source!;
		using reference = source.retain();
		this.completionAccepted = true;
		const starts = this.applyEdits({ range: edit.range, text: edit.text }, item.additionalTextEdits ?? []);
		this.hide();
		if (!starts.length) return;
		item.lifetime.accept();
		if (item.snippet) SnippetController2.get(this.editor)?.startSession(this.model, starts, item.snippet, edit.text.length);
		const command = item.lifetime.original.command ?? (item.commandId ? { id: item.commandId, title: '' } : undefined);
		if (command) this.runCommand(command, source);
		if (item.isInlineEdit && !this.isDisposed && this.providers.has(this.model)) {
			void this.trigger('automatic', undefined, true);
		}
	}

	private secondaryEdits(edit: TextReplacement): TextReplacement[] {
		return getSecondaryEdits(this.model, this.editor.getSelections()?.map(s => s.getPosition()) ?? [], edit);
	}

	private applyEdits(mainEdit: TextEdit, additionalEdits: readonly TextEdit[], partial?: 'word' | 'line'): number[] {
		const secondary = this.suggestion?.kind === 'ghostText' ? this.secondaryEdits(new TextReplacement(Range.lift(mainEdit.range), mainEdit.text)) : [];
		const cursorEdits = [mainEdit, ...secondary];
		const edits = [...additionalEdits, ...cursorEdits].sort((left, right) => Position.compare(Range.lift(left.range).getStartPosition(), Range.lift(right.range).getStartPosition()));
		const indices = cursorEdits.map(edit => edits.indexOf(edit));
		const data = {
			nes: this.suggestion?.kind === 'inlineEdit',
			requestUuid: this.source!.requestUuid,
			providerId: this.suggestion?.item.lifetime.provider.providerId,
			languageId: this.model.getLanguageId(),
			correlationId: this.suggestion?.item.correlationId,
		};
		const source = partial ? EditSources.inlineCompletionPartialAccept({ ...data, type: partial }) : EditSources.inlineCompletionAccept(data);
		this.editor.pushUndoStop();
		const starts: number[] = [];
		this.editor.executeEdits(source, edits, inverse => indices.map(index => {
			const range = inverse[index]!.range;
			starts.push(this.model.getOffsetAt(range.getStartPosition()));
			return Selection.fromPositions(range.getEndPosition());
		}));
		this.editor.pushUndoStop();
		return starts;
	}

	public reject(): void {
		this.suggestion?.item.lifetime.reject();
		this.hide();
	}

	public hide(): void {
		// Content, selection and typing can all invalidate the same completion.
		if (!this.source && !this.suggestion && !this.scheduler.isScheduled() && !this.renameRequest) return;
		const source = this.source;
		this.source = undefined;
		this.suggestion?.item.lifetime.pause();
		this.clearTrackedEdit();
		if (this.suggestion) {
			this.telemetry.publicLog2<CompletionEndOfLife, CompletionEndOfLifeClassification>('inlineCompletion.endOfLife', {
				accepted: this.completionAccepted,
				durationMs: Date.now() - this.completionStarted,
			});
		}
		this.suppressSuggestions.set(undefined);
		this.completionStatus.set('noSuggestion');
		this.scheduler.cancel();
		this.changeHint = undefined;
		this.renameRequest?.dispose(true);
		this.renameRequest = undefined;
		this.alternative.set(false);
		this.suggestion = undefined;
		this.candidates = [];
		this.shouldJump.set(false);
		this.cursorBeforeGhostText.set(false);
		this.view.clear();
		source?.dispose();
	}
}

registerEditorContribution({
	id: InlineCompletionsController.ID, install: context => {
		if (context.kind !== 'text' || (context.options.inlineCompletions !== undefined && !isCompletionsEnabledFromObject(context.options.inlineCompletions, context.model.getLanguageId()))) return;
		return context.instantiationService.createInstance(InlineCompletionsController, context.editor, context.view, context.model, context.languageFeaturesService.inlineCompletionsProvider, context.onDidExecuteCommand, context.onLanguageError);
	}
});
