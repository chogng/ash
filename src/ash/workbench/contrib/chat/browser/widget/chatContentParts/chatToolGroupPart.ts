import { addDisposableListener, h } from '../../../../../../base/browser/dom.js';
import { appendIcon } from '../../../../../../base/browser/ui/lxicons/lxicon.js';
import { Emitter } from '../../../../../../base/common/event.js';
import { Disposable, DisposableMap, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { equals } from '../../../../../../base/common/objects.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../../../platform/notification/common/notification.js';
import type { IChatListItem } from '../../../common/model/chatViewModel.js';
import type { ChatToolDisclosureState } from './toolInvocationParts/chatToolProgressPart.js';
import { ChatToolInvocationPart } from './toolInvocationParts/chatToolInvocationPart.js';

export interface ChatToolGroupDisclosure {
	readonly open: boolean;
	readonly calls: readonly [string, ChatToolDisclosureState][];
}

/** Keep each tool's native renderer, selection and disclosure while a group grows. */
export class ChatToolGroupPart extends Disposable {
	readonly domNode: HTMLElement;
	private readonly disclosure: HTMLDetailsElement;
	private readonly summary: HTMLElement;
	private readonly body: HTMLElement;
	private readonly card: HTMLButtonElement;
	private readonly parts = this._register(new DisposableMap<string, ChatToolInvocationPart>());
	private readonly height = this._register(new Emitter<void>());
	readonly onDidChangeHeight = this.height.event;
	private visible = true;
	private single = false;
	private readonly saved = new Map<string, ChatToolDisclosureState>();

	constructor(document: Document, private item: IChatListItem, private readonly openLink: ((href: string) => void) | undefined,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@ICommandService commands: ICommandService,
		@INotificationService notifications: INotificationService,
	) {
		super();
		this.summary = h(document, 'summary', { attributes: { 'aria-live': 'polite' } });
		this.body = h(document, 'div', { className: 'ash-chat-tool-rows' });
		this.disclosure = h(document, 'details', {}, this.summary, this.body);
		this.card = h(document, 'button', { className: 'ash-chat-created-artifact', attributes: { type: 'button' } });
		this.domNode = h(document, 'div', { className: 'ash-chat-tool-group' }, this.disclosure, this.card);
		this._register(addDisposableListener(this.card, 'click', () => {
			const card = this.item.toolGroup?.card;
			if (card) void commands.executeCommand(card.command, ...card.args).catch(error => notifications.error(error));
		}));
		this._register(addDisposableListener(this.disclosure, 'toggle', () => {
			this.renderCalls();
			this.height.fire();
		}));
		this._register(toDisposable(() => this.domNode.remove()));
		this.render(item);
	}

	get keepMounted(): boolean {
		return this.item.transient || this.disclosure.open && (!this.single || !!this.parts.get(this.item.toolGroup!.calls[0].call.toolCallId)?.keepMounted);
	}

	get disclosureState(): ChatToolGroupDisclosure {
		const calls = new Map(this.saved);
		for (const [id, part] of this.parts) calls.set(id, part.disclosureState);
		return { open: !this.single && this.disclosure.open, calls: [...calls] };
	}

	restoreDisclosure(state: ChatToolGroupDisclosure): void {
		this.saved.clear();
		for (const [id, disclosure] of state.calls) this.saved.set(id, disclosure);
		this.disclosure.open = this.single || state.open;
		this.renderCalls();
		for (const [id, part] of this.parts) {
			const saved = this.saved.get(id);
			if (saved) part.restoreDisclosure(saved);
		}
	}

	setVisible(visible: boolean): void {
		this.visible = visible;
		for (const [, part] of this.parts) part.setVisible(visible && this.disclosure.open);
	}

	render(item: IChatListItem): void {
		this.item = item;
		const single = item.toolGroup!.calls.length === 1;
		if (single !== this.single) {
			// A lone call opens directly. Growing the group must not hide an inspected row.
			const inspecting = this.body.contains(this.body.ownerDocument.activeElement) || !!this.body.querySelector('.ash-chat-tool-invocation[open]');
			this.single = single;
			this.summary.hidden = single;
			this.domNode.classList.toggle('single', single);
			this.disclosure.open = single || inspecting;
		}
		if (this.summary.textContent !== item.text) this.summary.textContent = item.text;
		const card = item.toolGroup?.card;
		this.card.hidden = !card;
		if (card) {
			const doc = this.domNode.ownerDocument;
			const icon = h(doc, 'span', { attributes: { 'aria-hidden': 'true' } });
			appendIcon(card.icon, icon);
			this.card.replaceChildren(icon, h(doc, 'span', {}, card.title), h(doc, 'span', {}, card.detail));
		}
		this.renderCalls();
	}

	private renderCalls(): void {
		const calls = this.item.toolGroup!.calls;
		const ids = new Set(calls.map(tool => tool.call.toolCallId));
		for (const id of this.parts.keys()) if (!ids.has(id)) this.parts.deleteAndDispose(id);
		for (const [index, call] of calls.entries()) {
			const id = call.call.toolCallId;
			let part = this.parts.get(id);
			if (!part) {
				if (!this.disclosure.open) continue;
				part = this.parts.set(id, this.instantiation.createInstance(ChatToolInvocationPart, this.body.ownerDocument, call, call.attachmentSource, undefined));
				part.onDidChangeHeight(() => this.height.fire());
				const saved = this.saved.get(id);
				if (saved) part.restoreDisclosure(saved);
			} else if (!part.hasSameContent({ ...this.item, toolInvocation: call })) {
				part.render(call, call.attachmentSource);
			}
			part.setFileLink(this.item.fileReferenceDirectory, this.openLink);
			if (this.body.children[index] !== part.domNode) this.body.insertBefore(part.domNode, this.body.children[index] ?? null);
			part.setVisible(this.visible && this.disclosure.open);
		}
	}

	hasSameContent(other: IChatListItem): boolean { return equals(this.item.toolGroup, other.toolGroup); }
}
