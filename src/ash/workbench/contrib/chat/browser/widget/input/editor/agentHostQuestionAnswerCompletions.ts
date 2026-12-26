import { addDisposableListener, getDomNodeZoomLevel, getWindow, h, stopEvent } from '../../../../../../../base/browser/dom.js';
import { getViewport } from '../../../../../../../base/browser/geometry.js';
import { StandardKeyboardEvent } from '../../../../../../../base/browser/keyboardEvent.js';
import { AnchorPosition, ContextViewFocusRestore } from '../../../../../../../base/browser/ui/contextview/contextview.js';
import { List } from '../../../../../../../base/browser/ui/list/listWidget.js';
import { isCancellationError, onUnexpectedExternalError } from '../../../../../../../base/common/errors.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../../../../base/common/lifecycle.js';
import { renderCompletionItem } from '../../../../../../../editor/contrib/suggest/browser/suggestWidget.js';
import { localize } from '../../../../../../../nls.js';
import type { AgentHostInputCompletionItem } from '../../../../../../../platform/agentHost/common/agent.js';
import { IAgentHostInputCompletionService } from '../../../../../../../platform/agentHost/common/agentService.js';
import { IContextViewService } from '../../../../../../../platform/contextview/browser/contextView.js';
import { IWorkspaceContextService } from '../../../../../../../platform/workspace/common/workspace.js';
import { createHostCompletionRequest } from './agentHostInputCompletionsBase.js';
import { isBareChatCompletion, isTriggerCharacterPrefix } from './chatInputCompletionUtils.js';
import { CHAT_INPUT_SUGGEST_GAP } from '../chatInputEditorRegistry.js';
import '../chatInputEditor.css';

type AnswerField = HTMLInputElement | HTMLTextAreaElement;

/** Native answer controls retain form validation and focus. Accepting a suggestion only inserts plain text. */
export class AgentHostQuestionAnswerCompletions extends Disposable {
	private readonly pending = this._register(new MutableDisposable<DisposableStore>());

	constructor(
		form: HTMLFormElement,
		private readonly conversation: { readonly sessionId: string; readonly threadId: string; },
		private readonly currentLifecycle: () => AbortSignal | undefined,
		@IAgentHostInputCompletionService private readonly completions: IAgentHostInputCompletionService,
		@IWorkspaceContextService private readonly workspace: IWorkspaceContextService,
		@IContextViewService private readonly views: IContextViewService,
	) {
		super();
		this._register(workspace.onDidChangeWorkspace(() => this.pending.clear()));
		this._register(completions.onDidChangeConnection(() => this.pending.clear()));
		for (const field of form.querySelectorAll<AnswerField>('.ash-chat-question-answer input, .ash-chat-question-answer textarea')) {
			this._register(addDisposableListener(field, 'compositionstart', () => this.pending.clear()));
			this._register(addDisposableListener(field, 'input', event => {
				this.pending.clear();
				if (!event.isComposing && event.inputType !== 'insertReplacementText') void this.suggest(field).catch(onUnexpectedExternalError);
			}));
		}
	}

	private async suggest(field: AnswerField): Promise<void> {
		const lifetime = this.currentLifecycle();
		const offset = field.selectionStart;
		const text = field.value;
		if (!lifetime || lifetime.aborted || offset === null || offset !== field.selectionEnd || field.disabled || field.readOnly
			|| field.ownerDocument.activeElement !== field) return;
		const triggers = this.completions.getTriggerCharacters(this.conversation.sessionId);
		const line = text.slice(text.lastIndexOf('\n', offset - 1) + 1, offset);
		if (!isTriggerCharacterPrefix(line, triggers)) return;

		const session = new DisposableStore();
		this.pending.value = session;
		const cancel = () => { if (this.pending.value === session) this.pending.clear(); };
		const source = new AbortController();
		session.add(toDisposable(() => source.abort()));
		session.add(addDisposableListener(lifetime, 'abort', cancel));
		session.add(addDisposableListener(field, 'blur', cancel));
		const isCurrent = () => !session.isDisposed && this.currentLifecycle() === lifetime && !field.disabled && !field.readOnly
			&& field.value === text && field.selectionStart === offset && field.selectionEnd === offset && field.ownerDocument.activeElement === field;
		session.add(addDisposableListener(field, 'selectionchange', () => { if (!isCurrent()) cancel(); }));
		let list: List<AgentHostInputCompletionItem> | undefined;
		session.add(addDisposableListener(field, 'keydown', event => {
			if (new StandardKeyboardEvent(event).isComposing) return;
			if (event.key === 'Escape') { stopEvent(event); cancel(); return; }
			if (!list || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
			if (event.key === 'ArrowDown') list.focusNext(event);
			else if (event.key === 'ArrowUp') list.focusPrevious(event);
			else if (event.key === 'Enter' || (event.key === 'Tab' && list.activeItem)) {
				if (list.activeItem) list.acceptActive(event);
			}
			else return;
			stopEvent(event);
		}));

		let items: readonly AgentHostInputCompletionItem[];
		try {
			const request = createHostCompletionRequest(text, offset, this.workspace.getWorkspace(), this.conversation);
			items = await this.completions.complete(request, source.signal);
		} catch (error) {
			if (!session.isDisposed && !isCancellationError(error)) onUnexpectedExternalError(error);
			cancel();
			return;
		}
		if (!isCurrent() || !items.length) { cancel(); return; }
		const container = h(field.ownerDocument, 'div', { className: 'ash-chat-answer-completions stanza-editor-completion' });
		list = session.add(new List<AgentHostInputCompletionItem>(container, {
			sizing: 'fit-content',
			role: 'listbox', domFocusable: false, scrollbarTabStop: false, keyboardNavigation: false, acceptOnClick: true,
			get focusOnMouseMove() { return list?.activeIndex !== -1; },
			ariaLabel: localize('chat.input.answerSuggestions', 'Answer suggestions'),
			accessibilityProvider: { getAriaLabel: item => item.label },
			renderItem: (item, _index, row) => renderCompletionItem(row, item),
		}));
		list.domNode.classList.add('stanza-editor-completion-list');
		const options = list.element;
		const syncActive = () => {
			const id = options.getAttribute('aria-activedescendant');
			if (id) field.setAttribute('aria-activedescendant', id);
			else field.removeAttribute('aria-activedescendant');
		};
		const attributes = ['aria-autocomplete', 'aria-controls', 'aria-activedescendant'].map(key => [key, field.getAttribute(key)] as const);
		session.add(toDisposable(() => {
			for (const [key, value] of attributes) {
				if (value === null) field.removeAttribute(key);
				else field.setAttribute(key, value);
			}
		}));
		field.setAttribute('aria-controls', options.id);
		field.setAttribute('aria-autocomplete', 'list');
		session.add(list.onDidRenderRows(syncActive));
		session.add(list.onDidChangeActive(({ index }) => {
			list?.setSelection(index < 0 ? [] : [index]);
			syncActive();
		}));
		session.add(list.onDidAccept(({ item }) => {
			if (!item || !isCurrent()) { cancel(); return; }
			cancel();
			const end = item.end + (item.insertText.endsWith(' ') && /[ \t]/u.test(text[item.end] ?? '') ? 1 : 0);
			field.setRangeText(item.insertText, item.start, end, 'end');
			field.dispatchEvent(new (getWindow(field).InputEvent)('input', { bubbles: true, inputType: 'insertReplacementText', data: item.insertText }));
		}));
		list.items = items;
		list.setActiveIndex(isBareChatCompletion(line) ? -1 : items.findIndex(item => item.preselect));
		// Keep the question and its actions readable while choosing an answer.
		const anchor = field.closest('.ash-chat-interaction') ?? field;
		let showing = true;
		session.add(toDisposable(() => { if (showing) this.views.hide(); }));
		if (!this.views.show({
			anchor, content: container, presentation: 'plain', anchorPosition: AnchorPosition.Above, gap: CHAT_INPUT_SUGGEST_GAP,
			getAnchor: () => {
				if (!field.getClientRects().length) return undefined;
				const viewport = getViewport(getWindow(field));
				const card = anchor.getBoundingClientRect();
				// Tall forms can scroll past the viewport. Keep suggestions near the active field in that case.
				const rect = card.top < viewport.top || card.bottom > viewport.top + viewport.height ? field.getBoundingClientRect() : card;
				const zoom = getDomNodeZoomLevel(container);
				const available = Math.max(rect.top - viewport.top, viewport.top + viewport.height - rect.bottom);
				container.style.width = `${rect.width / zoom}px`;
				container.style.setProperty('--stanza-suggest-available-height', `${Math.max(0, available / zoom - 2 * CHAT_INPUT_SUGGEST_GAP)}px`);
				return rect;
			},
			focusRestore: ContextViewFocusRestore.None, onHide: () => { showing = false; cancel(); },
		})) cancel();
	}
}
