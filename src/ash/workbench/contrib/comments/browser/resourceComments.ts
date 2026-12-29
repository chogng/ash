import './media/resourceComments.css';
import type { IRectangle } from '../../../../base/common/layout.js';
import { h } from '../../../../base/browser/dom.js';
import { status } from '../../../../base/browser/ui/aria/aria.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { AnchorAlignment, AnchorAxisAlignment, ContextView, ContextViewHideReason } from '../../../../base/browser/ui/contextview/contextview.js';
import { SelectBox } from '../../../../base/browser/ui/selectbox/selectbox.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import type { Event } from '../../../../base/common/event.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { KeyCode, KeyMod } from '../../../../base/common/keyCodes.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { KeybindingWeight, KeybindingsRegistry } from '../../../../platform/keybinding/common/keybindingsRegistry.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { getNLSLanguage, localize } from '../../../../nls.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { defaultInputBoxStyles, defaultSelectBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { commentMaxLength, threadAuthor, type CommentAuthor, type ResourceCommentThread } from '../../../../platform/comments/common/comments.js';
import type { CommentTarget } from '../common/resourceComments.js';
import { URI } from '../../../../base/common/uri.js';
import { ICommentService, type CommentSource } from '../common/commentService.js';
import { addCommentChatAction, type CommentChatAction } from './commentChat.js';

const commentInputFocused = new RawContextKey<boolean>('resourceCommentInputFocus', false);
for (const keybinding of [KeyMod.CtrlCmd | KeyCode.KeyZ, KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.KeyZ, KeyMod.CtrlCmd | KeyCode.KeyY]) {
	KeybindingsRegistry.registerKeybindingPassThrough({
		keybinding, when: commentInputFocused.isEqualTo(true), priority: KeybindingWeight.WorkbenchContrib + 10,
	});
}

/** Event-backed documents apply a single operation without replacing concurrent replies. */
export type CommentChange =
	| { kind: 'post'; body: string; }
	| { kind: 'edit'; messageId: string; body: string; }
	| { kind: 'delete'; messageId?: string; }
	| { kind: 'resolve'; resolved: boolean; };

function changeThread(thread: ResourceCommentThread | undefined, change: CommentChange, author: CommentAuthor | undefined): ResourceCommentThread | undefined {
	switch (change.kind) {
		case 'post': return { ...thread, messages: [...(thread?.messages ?? []), { id: generateUuid(), body: change.body, createdAt: Date.now(), ...author }] };
		case 'resolve': return thread && { ...thread, resolved: change.resolved };
		case 'edit': return thread && { ...thread, messages: thread.messages.map(message => message.id === change.messageId ? { ...message, body: change.body } : message) };
		case 'delete': {
			const messages = change.messageId ? thread?.messages.filter(message => message.id !== change.messageId) : undefined;
			if (!thread || !messages?.length) return undefined;
			return thread.messages[0].id === change.messageId && author
				? { ...thread, startedBy: threadAuthor(thread), messages }
				: { ...thread, messages };
		}
	}
}

interface CommentAuthors {
	readonly current: CommentAuthor;
	readonly onDidChange: Event<void>;
	renderAvatar(element: HTMLElement, author: Partial<CommentAuthor> | null): void;
}

export type CommentHost = {
	readonly authors?: CommentAuthors;
	/** A contributed toolbar action can move into overflow while the panel is open. */
	getTrigger?(): HTMLElement;
	title(): string;
	list(): readonly CommentTarget[];
	canAdd?(): boolean;
	add?(): void;
	renderAnchor?(container: HTMLElement, lifetime: DisposableStore, target: CommentTarget): void;
	togglePins?(visible: boolean): void;
	focus(): void;
	createChatAction?(options: HTMLElement, lifetime: DisposableStore): CommentChatAction;
	reveal(target: CommentTarget): HTMLElement | undefined;
	onCloseThread?(): void;
	listMessage?(): string | undefined;
} & ({
	write(target: CommentTarget, thread: ResourceCommentThread | undefined): void;
} | {
	applyChange(target: CommentTarget, change: CommentChange): void;
});

/** A view owns the popup and unposted text. The host can supply a toolbar trigger. */
export class ResourceComments extends Disposable {
	private readonly popup: ContextView;
	private readonly source?: CommentSource;
	private readonly resourceId = generateUuid();
	private revision?: string;
	private readonly controls = this._register(new DisposableStore());
	private readonly drafts = new Map<string, string>();
	private readonly getTrigger: () => HTMLElement;
	private timestamp?: Intl.DateTimeFormat;
	private pins = true;
	private current?: string;
	protected onActiveThreadChanged(): void { }
	get element(): HTMLElement { return this.getTrigger(); }
	private readonly unposted = new Map<string, CommentTarget>();

	constructor(private readonly container: HTMLElement, private readonly host: CommentHost, private readonly services: ServicesAccessor) {
		super();
		const service = services.getOptional(ICommentService);
		if (service) this.source = this._register(service.registerSource(localize({ bundle: 'ash.docs', key: 'comments' }, 'Comments')));
		this.popup = this._register(new ContextView(container));
		this._register(toDisposable(() => this.popup.hide()));
		if (host.getTrigger) {
			this.getTrigger = host.getTrigger;
		} else {
			const trigger = this._register(new Button(container, {
				label: localize('comments.showAll', 'Show all comments'), icon: Lxicon.shapeComment, iconOnly: true,
				presentation: 'secondary', onClick: () => this.showAll(),
			}));
			trigger.element.classList.add('ash-comments-trigger');
			trigger.element.setAttribute('aria-haspopup', 'dialog');
			this.getTrigger = () => trigger.element;
		}
	}

	get pinsVisible(): boolean { return this.pins; }
	protected setPinsVisible(visible: boolean): void {
		this.pins = visible;
		this.host.togglePins?.(visible);
	}

	get activeId(): string | undefined { return this.current; }
	contains(node: Node): boolean { return this.popup.contains(node); }
	layout(): void { this.popup.layout(); }
	refreshComments(): void {
		if (!this.source) return;
		const resource = URI.from({ scheme: 'ash-discussion', path: '/' + this.resourceId });
		const targets = this.host.list();
		const revision = JSON.stringify([this.host.title(), targets.map(item => [item.id, item.label, item.thread, item.readOnly])]);
		if (this.revision === revision) return;
		this.revision = revision;
		this.source.update(targets.flatMap(target => target.thread ? [{
			id: target.id, resource, label: this.host.title(), messages: target.thread.messages,
			resolved: target.thread.resolved, canReply: !target.readOnly,
			reveal: () => {
				const current = this.host.list().find(item => item.id === target.id);
				if (current) this.open(current, this.host.reveal(current));
			},
		}] : []));
	}
	hide(): void { this.popup.hide(); }
	reset(): void { this.revision = undefined; this.source?.update([]); this.hide(); this.drafts.clear(); this.unposted.clear(); }

	private createPanel(): { panel: HTMLElement; header: HTMLElement; list: HTMLElement; close: Button; } {
		this.hide();
		const document = this.container.ownerDocument;
		const title = localize({ bundle: 'ash.docs', key: 'comments' }, 'Comments');
		const header = h(document, 'header', {}, h(document, 'strong', {}, title));
		const list = h(document, 'div', { className: 'ash-resource-comment-list' });
		const panel = h(document, 'div', { className: 'ash-resource-comments', attributes: { role: 'dialog', 'aria-label': title } }, header, list);
		const close = this.controls.add(new Button(header, {
			label: localize({ bundle: 'ash.docs', key: 'closeComments' }, 'Close comments'),
			icon: Lxicon.close, iconOnly: true, presentation: 'secondary', size: 'small', onClick: () => this.close(),
		}));
		return { panel, header, list, close };
	}

	protected authorLabel(author: Partial<CommentAuthor> | null): string {
		return author?.authorId && author.authorId === this.host.authors?.current.authorId
			? localize({ bundle: 'ash.docs', key: 'commentYou' }, 'You')
			: author?.authorName ?? localize({ bundle: 'ash.docs', key: 'commentCollaborator' }, 'Collaborator');
	}

	private createAvatar(document: Document, authors: CommentAuthors, getAuthor: () => Partial<CommentAuthor> | null, updateLabel?: () => void): HTMLElement {
		const avatar = h(document, 'span', { className: 'ash-comment-avatar', attributes: { 'aria-hidden': 'true' } });
		const update = () => {
			authors.renderAvatar(avatar, getAuthor());
			updateLabel?.();
		};
		update();
		this.controls.add(authors.onDidChange(update));
		return avatar;
	}

	private authorHeader(document: Document, author: Partial<CommentAuthor> | null, createdAt?: number, label?: () => string): HTMLElement {
		const header = h(document, 'header');
		const authors = this.host.authors;
		const created = createdAt === undefined ? undefined : new Date(createdAt);
		const time = created && h(document, 'time', { attributes: { datetime: created.toISOString() } });
		if (time && created) {
			if (authors) {
				this.timestamp ??= new Intl.DateTimeFormat(getNLSLanguage(), { dateStyle: 'short', timeStyle: 'short' });
				time.textContent = this.timestamp.format(created);
			} else time.textContent = created.toLocaleString();
		}
		if (!authors) {
			if (author?.authorName) header.append(h(document, 'small', {}, author.authorName));
			if (time) header.append(time);
			return header;
		}
		const name = h(document, 'span', { className: 'ash-comment-author' });
		const avatar = this.createAvatar(document, authors, () => author, () => {
			name.textContent = label?.() ?? this.authorLabel(author);
		});
		const byline = h(document, 'div', { className: 'ash-comment-byline' }, name);
		if (time) byline.append(time);
		header.append(avatar, byline);
		return header;
	}

	private close(): void {
		const thread = this.current;
		this.hide();
		if (thread) this.host.focus();
		else this.element.focus();
	}

	private show(panel: HTMLElement, anchor: HTMLElement, onHide?: () => void, horizontalAnchor?: HTMLElement, getAnchor?: () => IRectangle | undefined): boolean {
		const toolbarList = !this.current && !!this.host.getTrigger;
		const shown = this.popup.show({
			anchor, horizontalAnchor, getAnchor,
			anchorAxisAlignment: toolbarList ? AnchorAxisAlignment.Vertical : AnchorAxisAlignment.Horizontal,
			anchorAlignment: toolbarList ? AnchorAlignment.Right : undefined, gap: toolbarList ? 4 : 12,
			content: panel, presentation: 'dialog', dismissOnFocusOut: true,
			onHide: reason => {
				const thread = this.current;
				onHide?.();
				this.current = undefined;
				if (thread) {
					this.host.onCloseThread?.();
					this.onActiveThreadChanged();
				}
				this.controls.clear();
				if (reason === ContextViewHideReason.Escape) {
					if (thread) this.host.focus();
					else this.element.focus();
				}
			},
		});
		if (!shown) {
			if (this.current) this.host.onCloseThread?.();
			this.current = undefined;
			this.controls.clear();
		}
		if (shown && this.current) this.onActiveThreadChanged();
		return shown;
	}

	private addChatAction(panel: HTMLElement, container: HTMLElement, targets: () => readonly CommentTarget[], batch: boolean): void {
		const options = h(panel.ownerDocument, 'div');
		const append = this.host.createChatAction?.(options, this.controls);
		if (options.childElementCount) panel.append(options);
		addCommentChatAction(container, this.controls, this.services, this.host.title, targets, batch, append, options);
	}

	showAll(): void {
		this.refreshComments();
		const { panel, header, list, close } = this.createPanel();
		const targets = this.host.list();
		if (targets.some(t => !t.thread?.resolved)) {
			this.addChatAction(panel, header, this.host.list, true);
		}
		header.append(close.element);
		const actions = h(panel.ownerDocument, 'div', { className: 'ash-comment-actions' });
		for (const target of this.unposted.values()) {
			const row = h(panel.ownerDocument, 'article');
			this.controls.add(new Button(row, {
				label: localize('comments.resume', 'Resume draft'), presentation: 'secondary', size: 'small',
				onClick: () => { target.resume?.(); this.open(target); },
			}));
			row.append(h(panel.ownerDocument, 'p', {}, this.drafts.get(target.id) ?? ''));
			list.append(row);
		}
		const add = this.host.add && this.controls.add(new Button(actions, {
			label: localize({ bundle: 'ash.docs', key: 'addComment' }, 'Add comment'), icon: Lxicon.add, enabled: this.host.canAdd?.() ?? true,
			size: 'small', presentation: 'secondary', onClick: () => { this.hide(); this.host.add?.(); },
		}));
		if (this.host.togglePins && !this.host.getTrigger) {
			const toggle = this.controls.add(new Button(actions, {
				label: this.pinLabel(), presentation: 'secondary', size: 'small', enabled: targets.length > 0,
				onClick: () => {
					this.setPinsVisible(!this.pins);
					toggle.label = this.pinLabel();
				},
			}));
		}
		if (targets.some(t => t.thread?.resolved) && targets.some(t => t.thread && !t.thread.resolved)) {
			const filter = this.controls.add(new SelectBox(actions, {
				ariaLabel: localize({ bundle: 'ash.docs', key: 'filterComments' }, 'Filter comments'), presentation: 'field', selectedValue: 'all',
				options: [
					{ value: 'all', label: localize({ bundle: 'ash.docs', key: 'allComments' }, 'All comments') },
					{ value: 'open', label: localize({ bundle: 'ash.docs', key: 'openComments' }, 'Open comments') },
					{ value: 'resolved', label: localize({ bundle: 'ash.docs', key: 'resolvedComments' }, 'Resolved comments') },
				],
			}, defaultSelectBoxStyles));
			this.controls.add(filter.onDidSelect(({ value }) => {
				for (const row of list.querySelectorAll<HTMLElement>('article[data-state]')) row.hidden = value !== 'all' && row.dataset.state !== value;
				this.layout();
			}));
		}
		if (actions.childElementCount) header.after(actions);
		if (!targets.length && !this.unposted.size) list.textContent = this.host.listMessage?.() ?? localize({ bundle: 'ash.docs', key: 'noComments' }, 'No comments');
		for (const target of targets) {
			const thread = target.thread;
			if (!thread) continue;
			const row = h(panel.ownerDocument, 'article');
			row.dataset.state = thread.resolved ? 'resolved' : 'open';
			const starter = threadAuthor(thread);
			const first = thread.messages[0];
			const byStarter = first.authorId === starter?.authorId;
			if (this.host.authors) row.append(this.authorHeader(panel.ownerDocument, starter, byStarter ? first.createdAt : undefined));
			this.controls.add(new Button(row, {
				label: target.label, size: 'small', presentation: 'secondary', onClick: () => {
					this.hide();
					this.open(target, this.host.reveal(target));
				},
			}));
			if (target.anchorRemoved) row.append(h(panel.ownerDocument, 'small', {}, localize({ bundle: 'ash.docs', key: 'commentTextRemoved' }, 'Original text removed')));
			if (thread.resolved) row.append(h(panel.ownerDocument, 'small', {}, localize({ bundle: 'ash.docs', key: 'commentResolved' }, 'Thread resolved')));
			const preview = h(panel.ownerDocument, 'p', {}, first.body);
			// After the opening message is deleted, credit the surviving reply separately.
			if (this.host.authors && !byStarter) {
				const reply = h(panel.ownerDocument, 'span', { className: 'ash-comment-preview-author' });
				const update = () => { reply.textContent = this.authorLabel(first) + ' · '; };
				update();
				this.controls.add(this.host.authors.onDidChange(update));
				preview.prepend(reply);
			}
			row.append(preview);
			list.append(row);
		}
		if (this.show(panel, this.element)) (add || close).focus();
	}

	private pinLabel(): string {
		return this.pins ? localize('comments.hidePins', 'Hide comment pins') : localize('comments.showPins', 'Show comment pins');
	}

	open(target: CommentTarget, anchor = this.element, horizontalAnchor?: HTMLElement, getAnchor?: () => IRectangle | undefined): void {
		const host = this.host;
		const { panel, header, list, close } = this.createPanel();
		this.current = target.id;
		const document = panel.ownerDocument;
		const thread = target.thread;
		header.after(h(document, 'div', { className: 'ash-comment-location' }, target.label));
		if (target.anchorRemoved) list.append(h(document, 'small', {}, localize({ bundle: 'ash.docs', key: 'commentTextRemoved' }, 'Original text removed')));
		const editKey = (id: string) => `edit:${target.id}:${id}`;
		const write = (change: CommentChange, announcement: string) => {
			try {
				if ('applyChange' in host) host.applyChange(target, change);
				else host.write(target, changeThread(thread, change, host.authors?.current));
				this.refreshComments();
				this.hide();
				this.host.focus();
				if (change.kind === 'edit') this.drafts.delete(editKey(change.messageId));
				if (change.kind === 'delete') {
					for (const message of thread?.messages ?? []) {
						if (!change.messageId || change.messageId === message.id) this.drafts.delete(editKey(message.id));
					}
				}
				if (change.kind === 'post' || change.kind === 'delete' && (!change.messageId || thread?.messages.length === 1)) {
					this.drafts.delete(target.id);
					this.unposted.delete(target.id);
				}
				status(announcement);
			} catch (error) {
				const notifications = this.services.getOptional(INotificationService);
				if (!notifications) throw error;
				notifications.error(error instanceof Error ? error : String(error));
			}
		};
		let edit: (messageId: string, body: string) => void;
		if (thread) {
			if (!target.readOnly) {
				this.controls.add(new Button(header, {
					label: thread.resolved ? localize({ bundle: 'ash.docs', key: 'reopenComment' }, 'Reopen thread') : localize({ bundle: 'ash.docs', key: 'resolveComment' }, 'Resolve thread'),
					icon: thread.resolved ? Lxicon.refresh : Lxicon.check, iconOnly: true, size: 'small', presentation: 'secondary',
					onClick: () => write({ kind: 'resolve', resolved: !thread.resolved },
						thread.resolved ? localize({ bundle: 'ash.docs', key: 'commentReopened' }, 'Thread reopened') : localize({ bundle: 'ash.docs', key: 'commentResolved' }, 'Thread resolved')),
				}));
				if (thread.messages.length > 1) this.controls.add(new Button(header, {
					label: localize({ bundle: 'ash.docs', key: 'deleteThread' }, 'Delete thread'),
					icon: Lxicon.trash, iconOnly: true, presentation: 'secondary', size: 'small',
					onClick: () => write({ kind: 'delete' }, localize({ bundle: 'ash.docs', key: 'commentDeleted' }, 'Comment deleted')),
				}));
				header.append(close.element);
			}
			const { messageLabel } = target;
			for (const [index, message] of thread.messages.entries()) {
				const meta = this.authorHeader(document, message, message.createdAt, messageLabel && (() => messageLabel(index)));
				if (!target.readOnly) {
					this.controls.add(new Button(meta, {
						label: localize({ bundle: 'ash.docs', key: 'editComment' }, 'Edit comment'),
						icon: Lxicon.edit, iconOnly: true, presentation: 'secondary', size: 'small',
						onClick: () => edit(message.id, message.body),
					}));
					this.controls.add(new Button(meta, {
						label: localize({ bundle: 'ash.docs', key: 'deleteComment' }, 'Delete comment'),
						icon: Lxicon.trash, iconOnly: true, presentation: 'secondary', size: 'small',
						onClick: () => write({ kind: 'delete', messageId: message.id }, localize({ bundle: 'ash.docs', key: 'commentDeleted' }, 'Comment deleted')),
					}));
				}
				list.append(h(document, 'article', {}, meta, h(document, 'p', {}, message.body)));
			}
		}
		const actions = h(document, 'div', { className: 'ash-comment-actions' });
		if (thread) this.addChatAction(panel, actions, () => [target], false);
		let input: InputBox<true> | undefined;
		let editing: string | undefined;
		const saveDraft = () => {
			if (!input || !editing && thread?.resolved) return;
			const key = editing ? editKey(editing) : target.id;
			if (input.value || editing) this.drafts.set(key, input.value);
			else this.drafts.delete(key);
		};
		if (!target.readOnly) {
			if (!thread) this.host.renderAnchor?.(panel, this.controls, target);
			const { authors } = host;
			const composer = authors && h(document, 'div', { className: 'ash-comment-composer' });
			const avatar = authors && !thread?.resolved ? this.createAvatar(document, authors, () => authors.current) : undefined;
			if (composer) {
				if (avatar) composer.append(avatar);
				panel.append(composer);
			}
			const field = input = this.controls.add(new InputBox(composer ?? panel, {
				flexibleHeight: true, multiline: { sizing: 'auto' }, presentation: 'form', inputBoxStyles: defaultInputBoxStyles,
				ariaLabel: localize({ bundle: 'ash.docs', key: 'commentText' }, 'Comment text'),
				placeholder: localize({ bundle: 'ash.docs', key: 'writeComment' }, 'Write a comment…'),
			}));
			const contextKeys = this.services.getOptional(IContextKeyService);
			if (contextKeys) commentInputFocused.bindTo(this.controls.add(contextKeys.createScoped(field.inputElement))).set(true);
			field.inputElement.maxLength = commentMaxLength;
			field.value = this.drafts.get(target.id) ?? '';
			const submit = () => {
				const body = field.value.trim();
				if (!body) return;
				if (editing) write({ kind: 'edit', messageId: editing, body }, localize({ bundle: 'ash.docs', key: 'commentSaved' }, 'Comment saved'));
				else write({ kind: 'post', body }, localize({ bundle: 'ash.docs', key: 'commentPosted' }, 'Comment posted'));
			};
			const post = this.controls.add(new Button(actions, {
				label: thread ? localize({ bundle: 'ash.docs', key: 'replyComment' }, 'Reply') : localize({ bundle: 'ash.docs', key: 'postComment' }, 'Post comment'),
				presentation: 'primary', enabled: !!field.value.trim(), onClick: submit,
			}));
			const fieldRow = composer ?? field.element;
			fieldRow.hidden = post.hidden = !!thread?.resolved;
			edit = (id, body) => {
				saveDraft();
				editing = id;
				avatar?.remove();
				fieldRow.hidden = post.hidden = false;
				field.value = this.drafts.get(editKey(id)) ?? body;
				post.label = localize({ bundle: 'ash.docs', key: 'saveComment' }, 'Save comment');
				post.enabled = !!field.value.trim();
				this.layout();
				field.focus({ preventScroll: true });
			};
			this.controls.add(field.onDidChange(() => post.enabled = !!field.value.trim()));
			this.controls.add(field.onKeyDown(event => {
				if (event.isComposing || event.key !== 'Enter' || event.shiftKey || event.altKey) return;
				event.preventDefault();
				event.stopPropagation();
				submit();
			}));
		}
		panel.append(actions);
		if (this.show(panel, anchor, () => {
			saveDraft();
			if (target.resume && input?.value) this.unposted.set(target.id, target);
			else this.unposted.delete(target.id);
		}, horizontalAnchor, getAnchor)) {
			list.scrollTop = list.scrollHeight;
			if (input && !thread?.resolved) input.focus({ preventScroll: true });
			else close.focus();
		}
	}
}
