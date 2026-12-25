import { InputBox } from '../../../../../../base/browser/ui/inputbox/inputbox.js';
import { bindChatDisclosure } from './chatDisclosure.js';
import './media/chatInlineFollowUpPart.css';
import { addDisposableListener, h } from '../../../../../../base/browser/dom.js';
import { Button } from '../../../../../../base/browser/ui/button/button.js';
import { RunOnceScheduler } from '../../../../../../base/common/async.js';
import { Emitter } from '../../../../../../base/common/event.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../../../base/common/uuid.js';
import { localize } from '../../../../../../nls.js';
import { AccessibleContentProvider, AccessibleViewProviderId, AccessibleViewType, AccessibilityVerbositySettingId } from '../../../../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { IMarkdownRendererService } from '../../../../../../platform/markdown/browser/markdownRenderer.js';
import { defaultButtonStyles } from '../../../../../../platform/theme/browser/defaultStyles.js';
import { IChatService, type ThreadRead, type Turn } from '../../../../../services/chat/common/chatService.js';
import type { IChatListItem } from '../../../common/model/chatViewModel.js';

type FollowUpSource = NonNullable<IChatListItem['inlineFollowUp']>;

/** Renders an isolated Thread at its source Turn and owns the subscription to that Thread. */
export class ChatInlineFollowUpPart extends Disposable {
	readonly domNode: HTMLDetailsElement;
	private readonly summary: HTMLElement;
	private readonly messages: HTMLElement;
	private readonly status: HTMLElement;
	private readonly input: HTMLTextAreaElement;
	private readonly submitButton: Button;
	private readonly rendered = this._register(new MutableDisposable<DisposableStore>());
	private readonly contentChanged = this._register(new Emitter<void>());
	private readonly accessibleViewName = `chat.inlineFollowUp.${generateUuid()}`;
	private readonly controller = new AbortController();
	private readonly refresh = this._register(new RunOnceScheduler(() => void this.load(false), 160));
	private snapshot: ThreadRead | undefined;
	private turns: readonly Turn[] = [];
	private listening = false;
	private loadRevision = 0;
	private sending = false;
	private messageVersion = '';
	private pending: { readonly text: string; readonly commandId: string; readonly sequence: number; } | undefined;
	private source: FollowUpSource;

	constructor(
		document: Document,
		source: FollowUpSource,
		title: string,
		expansion: Map<string, boolean>,
		rowId: string,
		onChange: () => void,
		private readonly reference: (source: FollowUpSource, itemId: string, text: string) => void,
		@IChatService private readonly chat: IChatService,
		@IMarkdownRendererService private readonly markdown: IMarkdownRendererService,
	) {
		super();
		this.source = source;
		this.domNode = h(document, 'details', { className: 'ash-chat-inline-follow-up' });
		this.summary = h(document, 'summary');
		this.summary.textContent = title ? localize('chat.btw.summary', 'By the way · {0}', title) : localize('chat.btw.label', 'By the way');
		this.messages = h(document, 'div', { className: 'ash-chat-inline-follow-up-messages' });
		this.status = h(document, 'div', { className: 'ash-chat-inline-follow-up-status', attributes: { role: 'status' } });
		const form = h(document, 'form', { className: 'ash-chat-inline-follow-up-form' });
		const prompt = localize('chat.btw.input', 'Ask another follow-up');
		this.input = this._register(new InputBox(form, {
			flexibleHeight: true, presentation: 'form', multiline: { sizing: 'auto' },
			ariaLabel: prompt, placeholder: prompt,
		})).inputElement;
		this.submitButton = this._register(new Button(form, {
			...defaultButtonStyles, presentation: 'secondary', label: localize('chat.btw.send', 'Send follow-up'),
		}));
		this.submitButton.toggleClassName('ash-chat-inline-follow-up-submit', true);
		this.domNode.append(this.summary, this.messages, this.status, form);
		bindChatDisclosure(this._store, this.domNode, open => {
			expansion.set(rowId, open);
			if (open) this.ensureListening();
			onChange();
		}, expansion.get(rowId));
		this._register(this.contentChanged.event(onChange));
		this._register(addDisposableListener(this.input, 'input', () => this.updateControls()));
		this._register(addDisposableListener(this.input, 'keydown', (event: KeyboardEvent) => {
			if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
				event.preventDefault();
				event.stopPropagation();
				void this.submit();
			}
		}));
		this._register(addDisposableListener(form, 'submit', event => { event.preventDefault(); void this.submit(); }));
		this._register(this.submitButton.onDidClick(() => void this.submit()));
		this._register(chat.onDidUpdateThread(event => {
			if (this.listening && event.update.type === 'committed' && event.sessionId === this.source.sessionId && event.threadId === this.source.threadId) {
				this.refresh.schedule();
			}
		}));
		this._register(chat.onDidBecomeReady(event => {
			if (this.listening && (!event || event.affectsSession(this.source.sessionId))) void this.load(true);
		}));
		this.registerAccessibility(AccessibleViewType.View);
		this.registerAccessibility(AccessibleViewType.Help);
		if (this.domNode.open) this.ensureListening();
		this.updateControls();
	}

	setReadOnly(readOnly: boolean): void {
		this.source = { ...this.source, readOnly };
		this.updateControls();
	}

	private ensureListening(): void {
		if (this.listening && this.snapshot) return;
		this.listening = true;
		void this.load(true);
	}

	private async load(subscribe: boolean): Promise<void> {
		const { sessionId, threadId, sourceTurnId } = this.source;
		const revision = ++this.loadRevision;
		try {
			const read = subscribe
				? await this.chat.subscribeThread(sessionId, threadId, this.snapshot?.thread.sequence ?? 0, this)
				: await this.chat.readThread(sessionId, threadId);
			if (this.isDisposed || revision !== this.loadRevision) return;
			const origin = read.thread.origin;
			if (read.thread.sessionId !== sessionId || read.thread.threadId !== threadId || origin?.type !== 'sideChat'
				|| origin.presentation !== 'inline' || origin.parentThreadId !== this.source.parentThreadId || origin.sourceTurnId !== sourceTurnId) {
				throw new Error(localize('chat.btw.historyUnavailable', 'Could not load this follow-up.'));
			}
			this.snapshot = read;
			const boundary = read.thread.turns.findIndex(turn => turn.turnId === sourceTurnId);
			this.turns = read.thread.turns.slice(boundary + 1);
			if (this.pending && this.turns.some(turn => turn.items.some(item => item.type === 'userMessage' && item.clientId === this.pending?.commandId))) {
				if (this.input.value.trim() === this.pending.text) this.input.value = '';
				this.pending = undefined;
			}
			this.renderTurns();
			if (!this.sending) this.status.textContent = this.hasActiveTurn
				? localize('chat.btw.running', 'Waiting for a reply…') : this.turns.at(-1)?.error?.message ?? '';
		} catch (error) {
			if (!this.isDisposed && revision === this.loadRevision) {
				this.status.textContent = error instanceof Error ? error.message : localize('chat.btw.historyUnavailable', 'Could not load this follow-up.');
			}
		} finally {
			if (!this.isDisposed && revision === this.loadRevision) this.updateControls();
		}
	}

	private get hasActiveTurn(): boolean {
		const turn = this.turns.at(-1);
		return !!turn && !['completed', 'interrupted', 'failed'].includes(turn.status);
	}

	private updateControls(): void {
		const readOnly = this.source.readOnly || this.snapshot?.thread.status === 'archived';
		this.input.disabled = readOnly;
		this.submitButton.enabled = !!this.snapshot && !readOnly && !this.sending && !this.hasActiveTurn && !!this.input.value.trim();
	}

	private async submit(): Promise<void> {
		if (!this.submitButton.enabled || !this.snapshot) return;
		const text = this.input.value.trim();
		const { sessionId, threadId, parentThreadId, sourceTurnId } = this.source;
		const previous = this.turns.at(-1);
		const sequence = this.snapshot.thread.sequence;
		const request = this.pending?.text === text && this.pending.sequence === sequence
			? this.pending : { text, commandId: generateUuid(), sequence };
		this.pending = request;
		this.sending = true;
		this.status.textContent = localize('chat.btw.running', 'Waiting for a reply…');
		this.updateControls();
		let errorMessage: string | undefined;
		try {
			const result = await this.chat.askInline({
				sessionId, threadId: parentThreadId, sourceTurnId, followUpThreadId: threadId, commandId: request.commandId,
				text, model: previous?.model ?? undefined,
				reasoningEffort: previous?.reasoningEffort ?? undefined, approvalMode: previous?.approvalMode,
				signal: this.controller.signal,
			});
			if (result.threadId !== threadId || result.sessionId !== sessionId) {
				throw new Error(localize('chat.btw.historyUnavailable', 'Could not load this follow-up.'));
			}
			if (this.isDisposed) return;
			if (this.input.value.trim() === text) this.input.value = '';
			this.pending = undefined;
		} catch (error) {
			errorMessage = error instanceof Error ? error.message : String(error);
		} finally {
			this.sending = false;
			if (!this.isDisposed) {
				await this.load(false);
				if (errorMessage && this.pending === request && !this.isDisposed) this.status.textContent = errorMessage;
			}
		}
	}

	private renderTurns(): void {
		const entries = this.turns.flatMap(turn => turn.items.filter(item => item.type === 'userMessage' || item.type === 'agentMessage'));
		const version = JSON.stringify(entries.map(item => [item.itemId, 'text' in item && item.text]));
		if (version === this.messageVersion) return;
		this.messageVersion = version;
		const lifetime = this.rendered.value = new DisposableStore();
		const document = this.domNode.ownerDocument;
		const nodes = entries.map(item => {
			const message = h(document, 'div', { className: 'ash-chat-inline-follow-up-message' });
			if (item.type === 'userMessage') {
				message.classList.add('question');
				message.textContent = item.text.replace(/^\/ask\s+/u, '');
			} else if (item.type === 'agentMessage') {
				const body = lifetime.add(this.markdown.render({ value: item.text }, { ownerDocument: document }));
				message.append(body.element);
				const button = lifetime.add(new Button(message, {
					...defaultButtonStyles, presentation: 'quiet', label: localize('chat.btw.reference', 'Reference in main chat'),
				}));
				lifetime.add(button.onDidClick(() => this.reference(this.source, item.itemId, item.text)));
			}
			return message;
		});
		this.messages.replaceChildren(...nodes);
		this.contentChanged.fire();
	}

	private registerAccessibility(type: AccessibleViewType): void {
		this._register(AccessibleViewRegistry.register({
			name: this.accessibleViewName,
			priority: 125,
			type,
			getProvider: (_accessor, target) => {
				const focused = (target ?? this.domNode.ownerDocument.activeElement) as HTMLElement | null;
				if (!focused || !this.domNode.contains(focused)) return;
				const provider = new AccessibleContentProvider(
					AccessibleViewProviderId.ChatInlineFollowUp, { type },
					() => type === AccessibleViewType.Help
						? localize('chat.btw.inlineHelp', 'By the way uses its own context. Expand the block to read its replies. Enter sends a follow-up and Shift+Enter adds a line. Use Reference in main chat to attach a reply to the main draft.')
						: [this.summary.textContent, this.messages.textContent, this.status.textContent].filter(Boolean).join('\n\n'),
					() => focused.isConnected ? focused.focus() : this.summary.focus(),
					AccessibilityVerbositySettingId.Chat,
				);
				provider.onDidChangeContent = this.contentChanged.event;
				return provider;
			},
		}));
	}

	protected override disposeCore(): void {
		this.controller.abort();
		if (this.listening) void this.chat.unsubscribeThread(this.source.sessionId, this.source.threadId, this).catch(() => { });
		super.disposeCore();
	}
}
