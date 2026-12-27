import './media/resourceComments.css';
import { h } from '../../../../base/browser/dom.js';
import { status } from '../../../../base/browser/ui/aria/aria.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { AnchorAxisAlignment, ContextView, ContextViewHideReason } from '../../../../base/browser/ui/contextview/contextview.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { defaultInputBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { commentMaxLength, type ResourceCommentThread } from '../../../../platform/comments/common/comments.js';
import type { CommentTarget } from '../common/resourceComments.js';
import { addCommentChatAction, type CommentChatAction } from './commentChat.js';

export interface CommentHost {
	/** A contributed toolbar action can move into overflow while the panel is open. */
	getTrigger?(): HTMLElement;
	title(): string;
	list(): readonly CommentTarget[];
	write(target: CommentTarget, thread: ResourceCommentThread | undefined): void;
	reveal(target: CommentTarget): HTMLElement | undefined;
	canAdd?(): boolean;
	add?(): void;
	renderAnchor?(container: HTMLElement, lifetime: DisposableStore, target: CommentTarget): void;
	togglePins?(visible: boolean): void;
	focus(): void;
	createChatAction?(options: HTMLElement, lifetime: DisposableStore): CommentChatAction;
}

/** A view owns the popup and unposted text. The host can supply a toolbar trigger. */
export class ResourceComments extends Disposable {
	private readonly popup: ContextView;
	private readonly controls = this._register(new DisposableStore());
	private readonly drafts = new Map<string, string>();
	private readonly getTrigger: () => HTMLElement;
	private pins = true;
	private current?: string;
	get element(): HTMLElement { return this.getTrigger(); }
	private readonly unposted = new Map<string, CommentTarget>();

	constructor(private readonly container: HTMLElement, private readonly host: CommentHost, private readonly services: ServicesAccessor) {
		super();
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

	get activeId(): string | undefined { return this.current; }
	contains(node: Node): boolean { return this.popup.contains(node); }
	layout(): void { this.popup.layout(); }
	hide(): void { this.popup.hide(); }
	reset(): void { this.hide(); this.drafts.clear(); this.unposted.clear(); }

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

	private close(): void {
		const thread = this.current;
		this.hide();
		if (thread) this.host.focus();
		else this.element.focus();
	}

	private show(panel: HTMLElement, anchor: HTMLElement, onHide?: () => void, horizontalAnchor?: HTMLElement): boolean {
		const shown = this.popup.show({
			anchor, horizontalAnchor, anchorAxisAlignment: AnchorAxisAlignment.Horizontal, gap: 12,
			content: panel, presentation: 'dialog', dismissOnFocusOut: true,
			onHide: reason => {
				const thread = this.current;
				onHide?.();
				this.current = undefined;
				this.controls.clear();
				if (reason === ContextViewHideReason.Escape) {
					if (thread) this.host.focus();
					else this.element.focus();
				}
			},
		});
		if (!shown) { this.controls.clear(); this.current = undefined; }
		return shown;
	}

	private addChatAction(panel: HTMLElement, container: HTMLElement, targets: () => readonly CommentTarget[], batch: boolean): void {
		const options = h(panel.ownerDocument, 'div');
		const append = this.host.createChatAction?.(options, this.controls);
		if (options.childElementCount) panel.append(options);
		addCommentChatAction(container, this.controls, this.services, this.host.title, targets, batch, append, options);
	}

	showAll(): void {
		const { panel, header, list, close } = this.createPanel();
		const targets = this.host.list();
		if (targets.some(t => !t.thread?.resolved)) {
			this.addChatAction(panel, header, this.host.list, true);
		}
		header.append(close.element);
		const actions = h(panel.ownerDocument, 'div', { className: 'ash-comment-actions' });
		header.after(actions);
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
		if (this.host.togglePins) {
			const toggle = this.controls.add(new Button(actions, {
				label: this.pinLabel(), presentation: 'secondary', size: 'small', enabled: targets.length > 0,
				onClick: () => {
					this.pins = !this.pins;
					this.host.togglePins?.(this.pins);
					toggle.label = this.pinLabel();
				},
			}));
		}
		if (!targets.length && !this.unposted.size) list.textContent = localize({ bundle: 'ash.docs', key: 'noComments' }, 'No comments');
		for (const target of targets) {
			const thread = target.thread;
			if (!thread) continue;
			const row = h(panel.ownerDocument, 'article');
			this.controls.add(new Button(row, {
				label: target.label, size: 'small', presentation: 'secondary', onClick: () => {
					this.hide();
					const anchor = this.host.reveal(target);
					this.open(target, anchor ?? this.element);
				},
			}));
			if (thread.resolved) row.append(h(panel.ownerDocument, 'small', {}, localize({ bundle: 'ash.docs', key: 'commentResolved' }, 'Thread resolved')));
			row.append(h(panel.ownerDocument, 'p', {}, thread.messages[0].body));
			list.append(row);
		}
		if (this.show(panel, this.element)) (add || close).focus();
	}

	private pinLabel(): string {
		return this.pins ? localize('comments.hidePins', 'Hide comment pins') : localize('comments.showPins', 'Show comment pins');
	}

	open(target: CommentTarget, anchor = this.element, horizontalAnchor?: HTMLElement): void {
		const { panel, header, list, close } = this.createPanel();
		this.current = target.id;
		const document = panel.ownerDocument;
		const thread = target.thread;
		header.after(h(document, 'div', { className: 'ash-comment-location' }, target.label));
		const write = (next: ResourceCommentThread | undefined, announcement: string, posted = false) => {
			try {
				this.host.write(target, next);
				this.hide();
				this.host.focus();
				if (posted) {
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
		if (thread) {
			if (!target.readOnly) {
				this.controls.add(new Button(header, {
					label: thread.resolved ? localize({ bundle: 'ash.docs', key: 'reopenComment' }, 'Reopen thread') : localize({ bundle: 'ash.docs', key: 'resolveComment' }, 'Resolve thread'),
					icon: thread.resolved ? Lxicon.refresh : Lxicon.check, iconOnly: true, size: 'small', presentation: 'secondary',
					onClick: () => write({ messages: thread.messages, resolved: !thread.resolved },
						thread.resolved ? localize({ bundle: 'ash.docs', key: 'commentReopened' }, 'Thread reopened') : localize({ bundle: 'ash.docs', key: 'commentResolved' }, 'Thread resolved')),
				}));
				header.append(close.element);
			}
			for (const message of thread.messages) {
				const created = new Date(message.createdAt);
				const meta = h(document, 'header', {}, h(document, 'time', { attributes: { datetime: created.toISOString() } }, created.toLocaleString()));
				if (!target.readOnly) this.controls.add(new Button(meta, {
					label: localize({ bundle: 'ash.docs', key: 'deleteComment' }, 'Delete comment'),
					icon: Lxicon.trash, iconOnly: true, presentation: 'secondary', size: 'small',
					onClick: () => {
						const messages = thread.messages.filter(item => item.id !== message.id);
						write(messages.length ? { ...thread, messages } : undefined, localize({ bundle: 'ash.docs', key: 'commentDeleted' }, 'Comment deleted'));
					},
				}));
				list.append(h(document, 'article', {}, meta, h(document, 'p', {}, message.body)));
			}
		}
		const actions = h(document, 'div', { className: 'ash-comment-actions' });
		if (thread) this.addChatAction(panel, actions, () => [target], false);
		let input: InputBox<true> | undefined;
		if (!target.readOnly && !thread?.resolved) {
			if (!thread) this.host.renderAnchor?.(panel, this.controls, target);
			const field = input = this.controls.add(new InputBox(panel, {
				flexibleHeight: true, multiline: { sizing: 'auto' }, presentation: 'form', inputBoxStyles: defaultInputBoxStyles,
				ariaLabel: localize({ bundle: 'ash.docs', key: 'commentText' }, 'Comment text'),
				placeholder: localize({ bundle: 'ash.docs', key: 'writeComment' }, 'Write a comment…'),
			}));
			field.inputElement.maxLength = commentMaxLength;
			field.value = this.drafts.get(target.id) ?? '';
			const submit = () => {
				const body = field.value.trim();
				if (!body) return;
				write({ messages: [...(thread?.messages ?? []), { id: generateUuid(), body, createdAt: Date.now() }] },
					localize({ bundle: 'ash.docs', key: 'commentPosted' }, 'Comment posted'), true);
			};
			const post = this.controls.add(new Button(actions, {
				label: thread ? localize({ bundle: 'ash.docs', key: 'replyComment' }, 'Reply') : localize({ bundle: 'ash.docs', key: 'postComment' }, 'Post comment'),
				presentation: 'primary', enabled: !!field.value.trim(), onClick: submit,
			}));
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
			if (input?.value) this.drafts.set(target.id, input.value);
			else if (input) this.drafts.delete(target.id);
			if (target.resume && input?.value) this.unposted.set(target.id, target);
			else this.unposted.delete(target.id);
		}, horizontalAnchor)) {
			list.scrollTop = list.scrollHeight;
			if (input) input.focus({ preventScroll: true });
			else close.focus();
		}
	}
}
