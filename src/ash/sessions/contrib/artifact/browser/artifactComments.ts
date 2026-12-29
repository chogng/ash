import { addDisposableListener, stopEvent } from '../../../../base/browser/dom.js';
import { status } from '../../../../base/browser/ui/aria/aria.js';
import { Emitter } from '../../../../base/common/event.js';
import { toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, type IAction2Options, MenusRegistry, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { RawContextKey, type IContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ResourceComments, type CommentHost } from '../../../../workbench/contrib/comments/browser/resourceComments.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { ArtifactCommentIdentity, ArtifactCommentPin, commentBubble } from './artifactCommentPin.js';
import type { ArtifactEditorToolbar } from './artifactEditorToolbar.js';

const available = new RawContextKey<boolean>('sessions.artifacts.commentsAvailable', false);
const reviewing = new RawContextKey<boolean>('sessions.artifacts.reviewing', false);
const hiddenPins = new RawContextKey<boolean>('sessions.artifacts.hiddenCommentPins', false);
MenusRegistry.appendMenuItem(Menus.ArtifactEditorToolbar, {
	group: 'navigation', order: 4, submenu: Menus.ArtifactCommentOptions, title: localize2('comments.options', 'Comment options'),
	icon: Lxicon.shapeComment, isSplitButton: true, when: available.isEqualTo(true),
});

function register(desc: IAction2Options, run: (view: ArtifactComments) => void): void {
	registerAction2(class extends Action2 {
		constructor() { super(desc); }
		override run(_accessor: ServicesAccessor, owner?: { comments?: ArtifactComments; }): void {
			const view = owner?.comments;
			if (view instanceof ArtifactComments && view.availableForReview) run(view);
		}
	});
}

register({
	id: 'sessions.artifacts.comments', title: localize2('comments.comment', 'Comment'), icon: Lxicon.shapeComment,
	toggled: { condition: reviewing.isEqualTo(true), icon: Lxicon.shapeCommentFilled }, menu: { id: Menus.ArtifactCommentOptions, order: 0 },
}, view => view.setReviewing(!view.isReviewing));
register({
	id: 'sessions.artifacts.showComments', title: localize2('comments.showAll', 'Show all comments'), menu: { id: Menus.ArtifactCommentOptions, order: 1 },
}, view => view.showAll());
for (const hidden of [false, true]) {
	register({
		id: hidden ? 'sessions.artifacts.showCommentPins' : 'sessions.artifacts.hideCommentPins',
		title: hidden ? localize2('comments.showPins', 'Show comment pins') : localize2('comments.hidePins', 'Hide comment pins'),
		menu: { id: Menus.ArtifactCommentOptions, order: 2, when: hiddenPins.isEqualTo(hidden) },
	}, view => view.showPins(hidden));
}

type ArtifactCommentHost = CommentHost & {
	surface(): HTMLElement;
	reviewArea?(): Element | undefined;
	onReviewChange?(active: boolean): void;
	commentAt(event?: MouseEvent): void;
	readonly allowTextSelection?: boolean;
};

/** The editor owns review mode, drafts and pin visibility across toolbar rebuilds. */
export class ArtifactComments extends ResourceComments {
	private toolbar?: ArtifactEditorToolbar;
	private visible = true;
	private available?: IContextKey<boolean>;
	private active?: IContextKey<boolean>;
	private hidden?: IContextKey<boolean>;
	private surface?: HTMLElement;
	private area?: Element;
	private readonly identity: ArtifactCommentIdentity;
	private readonly pinsChanged = this._register(new Emitter<void>());
	readonly onDidChangePins = this.pinsChanged.event;

	get author() { return this.identity.current; }
	protected override onActiveThreadChanged(): void { this.pinsChanged.fire(); }

	createPin(parent: HTMLElement, open: (anchor: HTMLElement) => void): ArtifactCommentPin {
		return new ArtifactCommentPin(parent, this, open);
	}

	private updateCursor(): void {
		this.surface?.style.setProperty('--ash-comment-cursor', commentBubble(this.author, this.author) + ' 5 33, crosshair');
	}

	constructor(container: HTMLElement, private readonly editor: ArtifactCommentHost, services: ServicesAccessor) {
		const identity = new ArtifactCommentIdentity(services);
		super(container, { ...editor, authors: identity, getTrigger: () => this.toolbar?.commentsAnchor ?? container }, services);
		this.identity = this._register(identity);
		this._register(this.identity.onDidChange(() => {
			this.updateCursor();
			this.pinsChanged.fire();
		}));
		const onSurface = (event: MouseEvent) => {
			const target = event.target as Element;
			return this.surface?.contains(target) && !target.closest('button, [role="toolbar"]') && !this.contains(target);
		};
		this._register(addDisposableListener(container, 'pointerdown', event => {
			if (event.button === 0 && !editor.allowTextSelection && onSurface(event)) stopEvent(event);
		}, true));
		this._register(addDisposableListener(container, 'click', event => {
			if (!onSurface(event)) return;
			stopEvent(event);
			editor.commentAt(event);
		}, true));
		this._register(addDisposableListener(container, 'keydown', event => {
			const target = event.target as Element;
			if (!this.surface || event.isComposing || this.contains(target) || target !== container && !this.surface.contains(target)) return;
			if (event.key === 'Escape') {
				stopEvent(event);
				this.setReviewing(false);
			} else if (event.key === 'Enter' && !event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey
				&& !target.closest('button')) {
				stopEvent(event);
				if (!event.repeat) editor.commentAt();
			}
		}, true));
		this._register(toDisposable(() => this.updateSurface(undefined)));
	}

	bindToolbar(toolbar: ArtifactEditorToolbar): void {
		this.toolbar = toolbar;
		const key = this.available = available.bindTo(toolbar.scope);
		const review = this.active = reviewing.bindTo(toolbar.scope);
		const pins = this.hidden = hiddenPins.bindTo(toolbar.scope);
		toolbar.scope.bufferChangeEvents(() => {
			review.set(this.isReviewing);
			pins.set(!this.pinsVisible);
			key.set(this.visible);
		});
		this._register(addDisposableListener(toolbar.toolbar.element, 'keydown', event => {
			if (event.key === 'Escape' && this.isReviewing && !event.defaultPrevented) {
				stopEvent(event);
				this.setReviewing(false);
			}
		}));
		this._register(toDisposable(() => { key.reset(); review.reset(); pins.reset(); }));
	}

	get availableForReview(): boolean {
		return this.visible && !this.isDisposed && this.element.checkVisibility();
	}

	get help(): string {
		return localize('comments.reviewHelp', 'Comment starts comment mode. Click the content or press Enter on the selection to comment. Open Comment options with Down Arrow to list discussions or show and hide markers. Escape closes a discussion or exits comment mode.');
	}

	get isReviewing(): boolean { return !!this.surface; }

	private updateSurface(surface: HTMLElement | undefined): void {
		if (surface !== this.surface) {
			this.surface?.classList.remove('ash-comment-review');
			this.surface?.style.removeProperty('--ash-comment-cursor');
			this.surface = surface;
			surface?.classList.add('ash-comment-review');
			this.updateCursor();
		}
		const area = surface && (this.editor.reviewArea?.() ?? surface);
		if (area === this.area) return;
		this.area?.classList.remove('ash-comment-review-area');
		this.area = area;
		area?.classList.add('ash-comment-review-area');
	}

	override layout(): void {
		if (this.isReviewing) this.updateSurface(this.editor.surface());
		super.layout();
		if (this.visible) this.refreshComments();
	}

	setVisible(visible: boolean): void {
		if (this.visible === visible) return;
		this.visible = visible;
		if (!visible) this.setReviewing(false);
		this.available?.set(visible);
	}

	setReviewing(active: boolean): void {
		if (!active) this.hide();
		if (active === this.isReviewing) return;
		this.updateSurface(active ? this.editor.surface() : undefined);
		this.active?.set(active);
		this.editor.onReviewChange?.(active);
		if (this.isReviewing) {
			this.editor.focus();
			status(localize('comments.reviewHint', 'Click to comment. Enter comments on the selection. Escape exits comment mode.'));
		}
	}

	showPins(visible: boolean): void {
		if (this.pinsVisible === visible) return;
		this.setPinsVisible(visible);
		this.hidden?.set(!visible);
	}

	override showAll(): void {
		if (!this.availableForReview) return;
		this.setReviewing(true);
		super.showAll();
	}

	override reset(): void {
		this.setReviewing(false);
		this.showPins(true);
		super.reset();
	}
}
