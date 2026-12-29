import { CancellationTokenSource, CancellationToken } from '../../../../base/common/cancellation.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { InlineCompletionContextKeys } from '../../inlineCompletions/browser/controller/inlineCompletionContextKeys.js';
import { EditorContextKeys } from '../../../common/editorContextKeys.js';
import { KeybindingWeight } from '../../../../platform/keybinding/common/keybindingsRegistry.js';
import { KeyCode, KeyMod } from '../../../../base/common/keyCodes.js';
import { localize2 } from '../../../../nls.js';
import { WordBasedCompletionItemProvider } from '../../../browser/services/editorWorkerService.js';
import { EditorAction, registerEditorAction, registerEditorContribution, type ServicesAccessor } from '../../../browser/editorFeatureRegistration.js';
import { createSnippetVariables } from '../../snippet/common/snippetParser.js';
import { isCompletionsEnabledFromObject } from '../../../common/services/completionsEnablement.js';
import { Position } from '../../../common/core/position.js';
import { ILanguageService } from '../../../common/languages/language.js';
import { stopEvent } from '../../../../base/browser/dom.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { type ICodeEditor } from '../../../browser/editorBrowser.js';
import { EditorOption } from '../../../common/config/editorOptions.js';
import { createLanguageCompletionIncompleteRefreshContext, createLanguageCompletionInvokeContext, type CompletionContext } from '../../../common/languages.js';
import { LanguageCompletionService } from './suggest.js';
import { type EditorViewDidEditEvent, type EditorViewTextUpdateEvent, type ViewController } from '../../../browser/view/viewController.js';
import { SuggestModel, type LanguageCompletionSessionState } from './suggestModel.js';
import { SuggestWidget } from './suggestWidget.js';

const simpleInputSuggest = new RawContextKey<boolean>('simpleInputSuggest', false);

export interface SuggestControllerOptions {
	readonly onRequestError?: (error: unknown) => void;
}

/**
 * Browser Suggest contribution for one editor.
 *
 * The common session and completion service are supplied by the contribution
 * composition root. This controller owns only browser request cancellation,
 * keyboard/input interception, and the completion widget, matching VS Code's
 * separation between View and SuggestController.
 */
export class SuggestController extends Disposable {
	public static readonly ID = 'editor.contrib.suggestController';

	public static get(editor: ICodeEditor): SuggestController | null {
		return editor.getContribution<SuggestController>(SuggestController.ID);
	}

	readonly widget: SuggestWidget;
	private readonly contexts: IContextKeyService | undefined;
	private readonly onRequestError: (error: unknown) => void;
	private completionRequest: CancellationTokenSource | undefined;
	private completionIsIncomplete = false;

	constructor(
		private readonly editor: ICodeEditor,
		private readonly view: ViewController,
		private readonly service: LanguageCompletionService,
		private readonly session: SuggestModel,
		options: SuggestControllerOptions,
		@ILanguageService languageService: ILanguageService,
	) {
		super();
		try {
			if (
				view.viewport.textModel !== editor.getModel() ||
				view.viewport.textModel !== service.textModel ||
				view.viewport.textModel !== session.textModel ||
				service.results !== session.resultStore
			) {
				throw new TypeError('Stanza Suggest dependencies must share one text model and completion result store');
			}
			if (options.onRequestError !== undefined && typeof options.onRequestError !== 'function') {
				throw new TypeError('Stanza Suggest request error handler must be a function');
			}
			this.contexts = editor.invokeWithinContext(accessor => accessor.getOptional(IContextKeyService));
			this.onRequestError = options.onRequestError ?? reportRequestError;
			const results = service.results;
			this.completionIsIncomplete = results.result?.value.incomplete === true;
			this._register(results.onDidChange(change => {
				if (change.result) this.completionIsIncomplete = change.result.value.incomplete;
			}));
			this.widget = this._register(new SuggestWidget(
				editor,
				view,
				view.viewport,
				session,
				languageService,
			));
			if (this.contexts) {
				if (editor.isSimpleWidget) {
					const enabled = simpleInputSuggest.bindTo(this.contexts);
					enabled.set(true);
					this._register(toDisposable(() => enabled.reset()));
				}
				const visible = this.contexts.createKey<boolean>('suggestWidgetVisible', false);
				this._register(session.onDidChange(() => visible.set(this.widget.visible)));
				this._register(toDisposable(() => visible.reset()));
			}
			this._register(view.onWillBeforeInput(event => this.handleBeforeInput(event)));
			this._register(view.onWillTextUpdate(event => this.handleTextUpdate(event)));
			this._register(view.onWillKeydown(event => this.handleKeydown(event)));
			this._register(view.onDidEdit(event => this.handleDidEdit(event)));
			// Widget typing skips View.onDidEdit and publishes after the text/selection transaction.
			// Composition and deletion still use the View event above.
			this._register(editor.onDidType(text => this.requestAfterInsert(text, this.readIsIncomplete())));
			this._register(service.textModel.onDidChangeLanguage(() => this.cancel()));
			this._register(service.onDidChangeProviderCatalog(() => this.cancel()));
			this._register(editor.onDidBlurEditorText(() => this.cancel()));
			this._register(editor.onDidChangeCursorSelection(event => {
				if (event.modelVersionId === event.oldModelVersionId) {
					this.cancel();
				}
			}));
			this._register(editor.onDidChangeConfiguration(event => {
				if (event.hasChanged(EditorOption.readOnly) && editor.getOption(EditorOption.readOnly)) {
					this.cancel();
				}
			}));
			this._register(toDisposable(() => this.cancelCompletionRequest()));
		} catch (error) {
			this.dispose();
			throw error;
		}
	}

	forceRenderingAbove(): void {
		this.widget.forceRenderingAbove();
	}

	private handleBeforeInput(event: InputEvent): void {
		if (event.defaultPrevented || (event.inputType !== 'insertText' && event.inputType !== 'insertReplacementText') || !event.data) return;
		if (!this.session.acceptSelectedWithCommitCharacter(event.data)) return;
		stopEvent(event);
		this.view.clearInput();
		const position = this.editor.getPosition();
		if (position) this.view.revealPosition(Position.lift(position));
		this.requestAfterInsert(event.data, false);
	}

	private handleTextUpdate(event: EditorViewTextUpdateEvent): void {
		if (event.defaultPrevented || !event.text || !this.session.acceptSelectedWithCommitCharacter(event.text)) return;
		event.preventDefault();
		this.view.clearInput();
		const position = this.editor.getPosition();
		if (position) this.view.revealPosition(Position.lift(position));
		this.requestAfterInsert(event.text, false);
	}

	private handleKeydown(event: KeyboardEvent): void {
		if (this.isDisposed || event.defaultPrevented || event.isComposing || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return;
		const state = this.readState();
		if (event.key === 'Escape') {
			if (state) stopEvent(event);
			if (state || this.completionRequest) this.cancel();
			return;
		}
		if (!state) return;
		switch (event.key) {
			case 'ArrowDown':
				stopEvent(event);
				this.session.selectNext();
				break;
			case 'ArrowUp':
				stopEvent(event);
				this.session.selectPrevious();
				break;
			case 'Tab':
			case 'Enter':
				if (state.selectedIndex < 0) return;
				if (event.key === 'Tab' && this.editor.getOption(EditorOption.tabFocusMode) && this.editor.getOption(EditorOption.tabCompletion) !== 'on') return;
				stopEvent(event);
				this.acceptSelected();
				break;
		}
	}

	private acceptSelected(): void {
		if (!this.session.acceptSelected()) return;
		const position = this.editor.getPosition();
		if (position) this.view.revealPosition(Position.lift(position));
		this.view.viewport.focus();
	}

	private handleDidEdit(event: EditorViewDidEditEvent): void {
		const refreshIncomplete = this.readIsIncomplete();
		if (event.insertedText !== undefined) {
			this.requestAfterInsert(event.insertedText, refreshIncomplete);
		} else if (refreshIncomplete) {
			this.triggerSuggest(createLanguageCompletionIncompleteRefreshContext());
		}
	}

	private readState(): LanguageCompletionSessionState | undefined {
		try {
			return this.session.state;
		} catch (error) {
			if (error instanceof ReferenceError) return undefined;
			throw error;
		}
	}

	private readIsIncomplete(): boolean {
		const result = this.service.results.result;
		if (result) return result.value.incomplete;
		if (this.completionIsIncomplete) return true;
		try {
			return this.session.state?.isIncomplete === true;
		} catch (error) {
			if (error instanceof ReferenceError) return false;
			throw error;
		}
	}

	private requestAfterInsert(insertedText: string, refreshIncomplete: boolean): void {
		if (this.contexts?.getValue(InlineCompletionContextKeys.inlineSuggestionVisible.key)
			&& (this.contexts.getValue<boolean>(InlineCompletionContextKeys.suppressSuggestions.key) ?? this.editor.getOption(EditorOption.inlineSuggest).suppressSuggestions)) {
			this.cancel();
			return;
		}
		// A trigger is one Unicode code point. A paste or a full replacement can contain millions.
		if (insertedText.length === 1 || (insertedText.length === 2 && insertedText.codePointAt(0)! > 0xFFFF)) {
			const selections = this.editor.getSelections();
			if (!selections || selections.length !== 1 || !selections[0]!.isEmpty()) {
				this.session.cancel();
				return;
			}
			const position = selections[0]!.getPosition();
			const modelVersion = this.view.viewport.textModel.version;
			// Until a trigger's first response arrives, further typing still needs
			// candidates for the new token rather than only cancelling the old request.
			const languageId = this.service.textModel.getLanguageId();
			if (this.service.supportsTriggerCharacter(languageId, insertedText)) {
				this.completionIsIncomplete = true;
			} else if (!refreshIncomplete && this.service.providerCatalogReady) {
				// A worker still loading its catalog may yet supply a trigger.
				// With a complete catalog ordinary typing only cancels stale work.
				this.cancelCompletionRequest();
				return;
			}
			const request = this.beginCompletionRequest();
			void this.service.requestTriggerCharacter(
				languageId,
				position,
				insertedText,
				{ token: request.token },
			).then(outcome => {
				const selections = this.editor.getSelections();
				if (
					!request.token.isCancellationRequested &&
					outcome === undefined &&
					refreshIncomplete &&
					this.view.viewport.textModel.version === modelVersion &&
					selections?.length === 1 &&
					selections[0]!.isEmpty() &&
					Position.compare(selections[0]!.getPosition(), position) === 0
				) {
					this.triggerSuggest(createLanguageCompletionIncompleteRefreshContext());
				}
			}).catch(error => {
				if (!request.token.isCancellationRequested) this.reportRequestError(error);
			}).finally(() => this.releaseCompletionRequest(request));
			return;
		}
		if (refreshIncomplete) this.triggerSuggest(createLanguageCompletionIncompleteRefreshContext());
	}

	public triggerSuggest(context: CompletionContext = createLanguageCompletionInvokeContext()): void {
		if (this.editor.getOption(EditorOption.readOnly)) {
			return;
		}
		const selections = this.editor.getSelections();
		if (!selections || selections.length !== 1 || !selections[0]!.isEmpty()) {
			this.session.cancel();
			return;
		}
		this.completionIsIncomplete = true;
		const request = this.beginCompletionRequest();
		try {
			void this.service.request(
				this.service.textModel.getLanguageId(),
				selections[0]!.getPosition(),
				context,
				{ token: request.token },
			).catch(error => {
				if (!request.token.isCancellationRequested) this.reportRequestError(error);
			}).finally(() => this.releaseCompletionRequest(request));
		} catch (error) {
			this.releaseCompletionRequest(request);
			if (!request.token.isCancellationRequested) this.reportRequestError(error);
		}
	}

	private beginCompletionRequest(): CancellationTokenSource {
		this.cancelCompletionRequest();
		const request = new CancellationTokenSource();
		this.completionRequest = request;
		return request;
	}

	private cancelCompletionRequest(): void {
		this.completionRequest?.dispose(true);
		this.completionRequest = undefined;
	}

	/** Retire the pending request and the displayed list when a host reuses the editor for another input. */
	public cancel(): void {
		this.cancelCompletionRequest();
		this.completionIsIncomplete = false;
		if (!this.session.isDisposed) {
			this.session.cancel();
		}
		if (!this.service.results.isDisposed) {
			this.service.results.clear();
		}
	}

	private releaseCompletionRequest(request: CancellationTokenSource): void {
		if (this.completionRequest === request) this.completionRequest = undefined;
	}

	private reportRequestError(error: unknown): void {
		try {
			this.onRequestError(error);
		} catch (reportingError) {
			console.error('Stanza completion request and error reporting both failed', new AggregateError([error, reportingError]));
		}
	}
}

function reportRequestError(error: unknown): void {
	console.error('Stanza completion request failed', error);
}

registerEditorContribution({
	id: SuggestController.ID,
	install: context => {
		if (context.kind !== 'text') return;
		if (context.options.suggestions !== undefined && !isCompletionsEnabledFromObject(context.options.suggestions, context.model.getLanguageId())) return;
		const completions = context.register(new LanguageCompletionService(context.model, context.languageFeaturesService.completionProvider, {
			resource: context.model.uri,
			providers: context.options.completionProviders ?? [new WordBasedCompletionItemProvider(context.editorWorker)],
			...(context.options.completionWorkerFactory ? { workerFactory: context.options.completionWorkerFactory } : {}),
		}));
		const fileVariables = createSnippetVariables(context.model.uri);
		const session = context.register(new SuggestModel(completions.results, context.editor, {
			resolver: completions,
			onResolveError: context.onLanguageError,
			onDidAccept: item => completions.executeCompletionCommand(context.model.getLanguageId(), item, CancellationToken.None),
			snippetVariables: {
				// Completion acceptance requires a collapsed selection, so selected text is empty.
				resolveVariable: name => name === 'TM_SELECTED_TEXT' ? '' : fileVariables.resolveVariable(name),
			},
		}));
		return context.instantiationService.createInstance(SuggestController,
			context.editor,
			context.controller,
			completions,
			session,
			{ onRequestError: context.onLanguageError },
		);
	},
});

export class TriggerSuggestAction extends EditorAction {
	public static readonly id = 'editor.action.triggerSuggest';

	constructor() {
		super({
			id: TriggerSuggestAction.id,
			label: localize2('suggest.trigger', 'Trigger Suggest'),
			precondition: EditorContextKeys.writable,
			kbOpts: {
				primary: KeyMod.CtrlCmd | KeyCode.Space,
				mac: { primary: KeyMod.WinCtrl | KeyCode.Space },
				weight: KeybindingWeight.EditorContrib,
				kbExpr: ContextKeyExpr.or(
					EditorContextKeys.editorTextFocus.isEqualTo(true),
					ContextKeyExpr.and(EditorContextKeys.textInputFocus.isEqualTo(true), simpleInputSuggest.isEqualTo(true)),
				),
			},
		});
	}

	public run(_accessor: ServicesAccessor, editor: ICodeEditor): void {
		editor.focus();
		SuggestController.get(editor)?.triggerSuggest();
	}
}

registerEditorAction(TriggerSuggestAction);
