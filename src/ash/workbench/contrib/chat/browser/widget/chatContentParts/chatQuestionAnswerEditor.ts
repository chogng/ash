import { addDisposableListener, h } from '../../../../../../base/browser/dom.js';
import { observeElementSize } from '../../../../../../base/browser/observer.js';
import { RunOnceScheduler } from '../../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { Disposable } from '../../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../../base/common/uri.js';
import { generateUuid } from '../../../../../../base/common/uuid.js';
import { EditorCoreCommandId } from '../../../../../../editor/browser/coreCommands.js';
import { CodeEditorWidget, type CodeEditorWidgetOptions } from '../../../../../../editor/browser/widget/codeEditor/codeEditorWidget.js';
import { EditorLineWrapping } from '../../../../../../editor/common/config/editorOptions.js';
import { IModelService } from '../../../../../../editor/common/services/model.js';
import { CopyPasteController } from '../../../../../../editor/contrib/dropOrPasteInto/browser/copyPasteController.js';
import { SuggestController } from '../../../../../../editor/contrib/suggest/browser/suggestController.js';
import { localize } from '../../../../../../nls.js';
import type { UserInputQuestion } from '../../../../../../platform/agentHost/common/agent.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { isChatQuestionAnswerValid } from '../../../common/model/chatQuestionValidation.js';
import { getChatInputEditorFont } from '../chatOptions.js';
import { CHAT_INPUT_SUGGEST_GAP } from '../input/chatInputEditorRegistry.js';
import './media/chatQuestionAnswerEditor.css';

export const CHAT_QUESTION_ANSWER_SCHEME = 'chatQuestionAnswer';

export function getChatQuestionAnswerSessionResource(uri: URI): URI | undefined {
	if (uri.scheme !== CHAT_QUESTION_ANSWER_SCHEME || !uri.query) return undefined;
	try { return URI.parse(uri.query); } catch { return undefined; }
}

export interface ChatQuestionAnswerDraft {
	readonly choice?: number;
	readonly text: string;
}

export interface IChatQuestionAnswerEditorOptions {
	readonly ariaLabel: string;
	readonly initialValue?: string;
	readonly sessionResource?: URI;
	readonly maxHeight?: number;
	readonly required?: boolean;
	readonly validation?: UserInputQuestion['validation'];
	readonly overflowWidgetsDomNode: HTMLElement;
	readonly multiline?: boolean;
}

/** Each free-form answer owns a simple editor and a separate undo history. */
export class ChatQuestionAnswerEditor extends Disposable {
	readonly domNode: HTMLElement;
	readonly editor: CodeEditorWidget;
	readonly onDidChangeValue: Event<string>;
	private readonly enter = this._register(new Emitter<void>());
	readonly onDidPressEnter = this.enter.event;
	private readonly upAtStart = this._register(new Emitter<void>());
	readonly onDidPressUpAtStart = this.upAtStart.event;
	private readonly error: HTMLElement;

	constructor(
		container: HTMLElement,
		private readonly options: IChatQuestionAnswerEditorOptions,
		@IInstantiationService instantiation: IInstantiationService,
		@IModelService models: IModelService,
		@IConfigurationService configuration: IConfigurationService,
	) {
		super();
		const document = container.ownerDocument;
		const prompt = h(document, 'span', { className: 'ash-chat-question-prompt' }, options.ariaLabel);
		const input = h(document, 'div', { className: 'ash-chat-question-answer-editor-input' });
		this.domNode = h(document, 'div', { className: 'ash-chat-question-answer-editor' }, input);
		this.error = h(document, 'div', { className: 'ash-chat-answer-error', attributes: { role: 'alert' }, properties: { hidden: true } });
		this.error.id = generateUuid();
		container.append(prompt, this.domNode, this.error);

		const resource = URI.from({ scheme: CHAT_QUESTION_ANSWER_SCHEME, path: '/' + generateUuid(), query: options.sessionResource?.toString() });
		const model = this._register(models.createModel(options.initialValue ?? '', null, resource, true));
		const editor = this.editor = this._register(instantiation.createInstance(CodeEditorWidget, {
			container: input, model: null, isSimpleWidget: true, presentation: 'embedded',
			...getChatInputEditorFont(configuration), ariaLabel: options.ariaLabel,
			lineWrapping: EditorLineWrapping.On, wrappingStrategy: 'advanced', padding: { top: 4, bottom: 4 },
			lineDecorationsWidth: 0, glyphMargin: false, folding: false, overviewRulerLanes: 0,
			scrollBeyondLastLine: false, tabFocusMode: true, tabCompletion: 'on',
			fixedOverflowWidgets: true, overflowWidgetsDomNode: options.overflowWidgetsDomNode,
			completionProviders: [],
			contributionIds: [EditorCoreCommandId.selectAll, 'editor.contrib.codeServices', SuggestController.ID, CopyPasteController.ID],
		} satisfies CodeEditorWidgetOptions));
		editor.setModel(model);
		this._register(addDisposableListener(prompt, 'click', () => editor.focus()));
		editor.controller.element.setAttribute('aria-required', String(!!options.required));
		const suggest = SuggestController.get(editor);
		if (suggest) {
			suggest.forceRenderingAbove();
			suggest.widget.element.classList.add('ash-chat-answer-completions');
			suggest.widget.setAnchorElement(options.overflowWidgetsDomNode, CHAT_INPUT_SUGGEST_GAP);
		}
		this.onDidChangeValue = Event.map(model.onDidChangeContent, () => this.value);
		this._register(this.onDidChangeValue(() => this.validate(!this.error.hidden)));
		this._register(editor.onKeyDown(event => {
			if (event.browserEvent.defaultPrevented || event.isComposing || editor.inComposition
				|| event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
			if (event.key === 'ArrowUp' && this.upAtStart.hasListeners() && !this.isSuggestWidgetVisible()) {
				const selection = editor.getSelection();
				if (selection?.isEmpty() && selection.startLineNumber === 1 && selection.startColumn === 1) {
					event.stop();
					this.upAtStart.fire();
				}
			}
			if (event.key !== 'Enter' || options.multiline) return;
			if (this.isSuggestWidgetVisible()) { event.stop(); return; }
			event.stop();
			this.enter.fire();
		}));
		const layout = this._register(new RunOnceScheduler(() => {
			const width = input.clientWidth;
			if (!width) return;
			const height = Math.max(32, Math.min(options.maxHeight ?? 200, editor.getContentHeight()));
			input.style.height = height + 'px';
			editor.layout({ width, height });
		}, 0));
		this._register(editor.onDidContentSizeChange(e => { if (e.contentHeightChanged) layout.schedule(); }));
		this._register(observeElementSize(input, () => layout.schedule()));
		layout.schedule();
	}

	get value(): string { return this.editor.getValue(); }
	set value(value: string) { if (value !== this.value) this.editor.setValue(value); }
	focus(): void { this.editor.focus(); }
	isSuggestWidgetVisible(): boolean { return !!SuggestController.get(this.editor)?.widget.visible; }

	reportValidity(): boolean {
		if (this.validate(true)) return true;
		this.focus();
		return false;
	}

	private validate(report: boolean): boolean {
		const { required, validation } = this.options;
		const value = this.value;
		const invalid = value === '' ? !!required : !!validation && !isChatQuestionAnswerValid(value, validation);
		const control = this.editor.controller.element;
		control.setAttribute('aria-invalid', String(invalid));
		this.error.hidden = !report || !invalid;
		if (this.error.hidden) {
			control.removeAttribute('aria-errormessage');
		} else {
			this.error.textContent = value === '' ? localize('chat.interaction.requiredAnswer', 'Enter an answer.')
				: localize('chat.interaction.invalidAnswer', 'Enter an answer that matches the requested type and limits.');
			control.setAttribute('aria-errormessage', this.error.id);
		}
		return !invalid;
	}
}
