import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { AnimationFrameScheduler } from '../../../../base/browser/scheduler.js';
import { DisposableMap, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import type { CommentChange } from '../../../../workbench/contrib/comments/browser/resourceComments.js';
import type { CommentTarget } from '../../../../workbench/contrib/comments/common/resourceComments.js';
import type { DocsCommentDraft } from '../../../../workbench/contrib/markdown/browser/arkdown/arkdownComments.js';
import type { ArkdownEditor } from '../../../../workbench/contrib/markdown/browser/arkdown/arkdownEditor.js';
import { DocsCommentState, type DocsCommentThread } from '../../../../workbench/contrib/markdown/common/arkdownComments.js';
import type { ArtifactCommentPin } from '../../artifact/browser/artifactCommentPin.js';
import { ArtifactComments } from '../../artifact/browser/artifactComments.js';

interface DocsTarget extends CommentTarget {
	readonly draft?: DocsCommentDraft;
}

function documentLabel(): string {
	return localize({ bundle: 'ash.docs', key: 'documentComment' }, 'Document comment');
}

/** Arkdown owns the text ranges and undoable comment history. The shared popup owns all input. */
export class DocsComments extends ArtifactComments {
	private readonly listeners = this._register(new DisposableStore());
	private control?: ArkdownEditor;
	private readonly markers = this._register(new DisposableMap<string, ArtifactCommentPin>());
	private readonly layer: HTMLElement;
	private readonly reposition: AnimationFrameScheduler;

	constructor(container: HTMLElement, body: HTMLElement, title: () => string, showDocument: () => void,
		@IInstantiationService services: IInstantiationService,
	) {
		super(container, {
			title,
			surface: () => body,
			allowTextSelection: true,
			onReviewChange: active => {
				if (!active) return;
				showDocument();
				if (this.control?.getMode() === 'markdown') this.control.setMode('rich');
			},
			commentAt: event => {
				if (event) this.control?.requestCommentAt(event);
				else this.control?.requestComment();
			},
			list: () => this.control?.comments.snapshot.threads.map(thread => this.target(thread)) ?? [],
			listMessage: () => this.control?.comments.snapshot.invalid
				? localize({ bundle: 'ash.docs', key: 'commentsInvalid' }, 'Comment data could not be read. Use Markdown source to repair the ash-comments block.') : undefined,
			canAdd: () => !!this.control && !this.control.comments.isReadonly && !this.control.comments.snapshot.invalid,
			add: () => this.startComment(),
			reveal: target => this.control?.revealComment(target.id),
			onCloseThread: () => this.control?.setActiveComment(undefined),
			applyChange: (target, change) => this.applyChange(target, change),
			togglePins: visible => {
				this.control?.setCommentMarkersVisible(visible);
				this.layer.hidden = !visible;
				if (visible) this.reposition.schedule();
			},
			focus: () => this.control?.focus(),
		}, services);
		this.layer = h(body.ownerDocument, 'div', { className: 'ash-artifact-comment-pins ash-docs-comment-pins' });
		this._register(toDisposable(() => this.layer.remove()));
		this.reposition = this._register(new AnimationFrameScheduler(body.ownerDocument.defaultView!, () => this.positionPins()));
		body.append(this.layer);
		this.setVisible(false);
	}

	setEditor(editor: ArkdownEditor | undefined): void {
		this.listeners.clear();
		this.markers.clearAndDisposeAll();
		if (this.control?.isDisposed) this.control = undefined;
		this.reset();
		this.control = editor;
		this.setVisible(!!editor);
		if (!editor) return;
		let version: number | undefined;
		const refresh = () => {
			const snapshot = editor.comments.snapshot;
			if (version === snapshot.version) return;
			version = snapshot.version;
			const unused = new Set(this.markers.keys());
			for (const thread of snapshot.threads) {
				if (thread.state !== DocsCommentState.Open) continue;
				const { id } = thread;
				unused.delete(id);
				let pin = this.markers.get(id);
				if (!pin) {
					pin = this.markers.set(id, this.createPin(this.layer, anchor => {
						const current = editor.comments.snapshot.threads.find(item => item.id === id);
						if (!current) return;
						this.hide();
						editor.setActiveComment(id);
						this.open(this.target(current), anchor);
					}));
					pin.hidden = true;
				}
				const target = this.target(thread);
				pin.update(id, localize('comments.at', 'Comments at {0}', target.label), target.thread!);
			}
			for (const id of unused) this.markers.deleteAndDispose(id);
			this.reposition.schedule();
		};
		refresh();
		this.listeners.add(editor.onDidChangeSelection(refresh));
		this.listeners.add(addDisposableListener(editor.domNode, 'scroll', () => this.reposition.schedule(), true));
		this.listeners.add(editor.onDidChangeMode(mode => {
			this.reposition.schedule();
			if (mode !== 'rich') this.setReviewing(false);
		}));
		this.listeners.add(editor.onDidRequestComment(request => {
			const thread = editor.comments.snapshot.threads.find(item => item.id === request.threadId);
			if (thread) {
				this.hide();
				this.open(this.target(thread), editor.revealComment(thread.id));
			} else if (editor.comments.isReadonly || editor.comments.snapshot.invalid) this.showAll();
			else this.startComment(request.draft, request.getAnchor);
		}));
	}

	override layout(): void {
		super.layout();
		this.reposition.schedule();
	}

	private positionPins(): void {
		const editor = this.control;
		if (!editor || !this.pinsVisible || !this.markers.size) return;
		const bounds = this.layer.getBoundingClientRect();
		const positions = [...this.markers].map(([id, pin]) => {
			const mark = editor.getCommentMark(id);
			const top = mark ? mark.getBoundingClientRect().top - bounds.top - 4 : 0;
			return { pin, top };
		});
		let next = 0;
		for (const { pin, top } of positions.sort((a, b) => a.top - b.top)) {
			const offset = Math.max(next, Math.min(top, bounds.height - 30));
			pin.hidden = editor.getMode() !== 'rich' || top < -24 || top >= bounds.height || offset + 30 > bounds.height;
			if (pin.hidden) continue;
			pin.element.style.top = offset + 'px';
			next = offset + 30;
		}
	}

	private startComment(draft?: DocsCommentDraft, getAnchor?: () => DOMRect | undefined): void {
		const editor = this.control;
		if (!editor || editor.comments.isReadonly || editor.comments.snapshot.invalid) return;
		const target: DocsTarget = {
			id: draft ? `new:${draft.version}:${draft.range.start}:${draft.range.end}` : 'new:document',
			label: draft?.quote ?? documentLabel(), draft,
		};
		if (getAnchor?.()) this.open(target, editor.domNode, undefined, getAnchor);
		else this.open(target);
	}

	private target(thread: DocsCommentThread): DocsTarget {
		const anchor = this.control?.comments.snapshot.anchors.get(thread.id);
		return {
			id: thread.id,
			label: anchor?.quote ?? thread.quote ?? documentLabel(),
			anchorRemoved: !!thread.quote && !anchor,
			readOnly: this.control?.comments.isReadonly,
			thread: { messages: thread.messages, startedBy: thread.startedBy, resolved: thread.state === DocsCommentState.Resolved },
			messageLabel: index => {
				const message = thread.messages[index];
				const author = this.authorLabel(message);
				return message.editedAt === undefined ? author : author + ' · ' + localize({ bundle: 'ash.docs', key: 'commentEdited' }, 'Edited');
			},
		};
	}

	private applyChange(target: DocsTarget, change: CommentChange): void {
		const comments = this.control?.comments;
		if (!comments) throw new Error(localize('comments.unavailable', 'The comment target is no longer available.'));
		switch (change.kind) {
			case 'post':
				if (target.thread) comments.reply(target.id, change.body, this.author);
				else comments.create(change.body, this.author, target.draft);
				break;
			case 'edit': comments.editMessage(target.id, change.messageId, change.body); break;
			case 'resolve': comments.setState(target.id, change.resolved ? DocsCommentState.Resolved : DocsCommentState.Open); break;
			case 'delete':
				if (change.messageId) comments.deleteMessage(target.id, change.messageId);
				else comments.deleteThread(target.id);
				break;
		}
	}

	getAccessibleContent(): string {
		const state = this.control?.comments.snapshot;
		if (!state?.threads.length) return '';
		return [localize({ bundle: 'ash.docs', key: 'comments' }, 'Comments'), ...state.threads.map(thread => [
			thread.state === DocsCommentState.Resolved ? localize({ bundle: 'ash.docs', key: 'commentResolved' }, 'Thread resolved') : localize({ bundle: 'ash.docs', key: 'openComments' }, 'Open comments'),
			state.anchors.get(thread.id)?.quote ?? thread.quote ?? documentLabel(),
			...thread.messages.map(message => localize({ bundle: 'ash.docs', key: 'commentAccessibleMessage' }, '{0}, {1}\n{2}',
				this.authorLabel(message), new Date(message.createdAt).toLocaleString(), message.body)),
		].join('\n'))].join('\n\n');
	}
}
