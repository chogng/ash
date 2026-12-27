import { Lxicon } from '../../../../base/common/lxicons.js';
import { toDisposable } from '../../../../base/common/lifecycle.js';
import { localize2 } from '../../../../nls.js';
import { MenuEntryActionViewItem } from '../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { RawContextKey, type IContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ResourceComments, type CommentHost } from '../../../../workbench/contrib/comments/browser/resourceComments.js';
import { artifactCommentsMenu } from './artifactToolbarActions.js';
import type { ArtifactEditorToolbar } from './artifactEditorToolbar.js';

export const artifactCommentsAction = 'sessions.artifacts.comments';
const available = new RawContextKey<boolean>('sessions.artifacts.commentsAvailable', false);

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: artifactCommentsAction, title: localize2('comments.showAll', 'Show all comments'), icon: Lxicon.shapeComment,
			menu: { ...artifactCommentsMenu, when: available.isEqualTo(true) },
		});
	}
	override run(_accessor: ServicesAccessor, owner?: { comments?: ArtifactComments; }): void {
		if (owner?.comments instanceof ArtifactComments) owner.comments.showAll();
	}
});

export class ArtifactCommentsActionViewItem extends MenuEntryActionViewItem {
	override render(container: HTMLElement): void {
		super.render(container);
		this.button.element.setAttribute('aria-haspopup', 'dialog');
	}

	get anchor(): HTMLElement | undefined {
		return this.isDisposed ? undefined : this.button.element;
	}
}

/** The editor keeps its drafts while the header rebuilds or moves to another window. */
export class ArtifactComments extends ResourceComments {
	private toolbar?: ArtifactEditorToolbar;
	private visible = true;
	private available?: IContextKey<boolean>;

	constructor(container: HTMLElement, host: CommentHost, services: ServicesAccessor) {
		super(container, { ...host, getTrigger: () => this.toolbar?.commentsAnchor ?? container }, services);
	}

	bindToolbar(toolbar: ArtifactEditorToolbar): void {
		this.toolbar = toolbar;
		const key = this.available = available.bindTo(toolbar.scope);
		key.set(this.visible);
		this._register(toDisposable(() => key.reset()));
	}

	setVisible(visible: boolean): void {
		if (this.visible === visible) return;
		this.visible = visible;
		this.available?.set(visible);
	}

	override showAll(): void {
		if (this.visible && !this.isDisposed && this.element.isConnected) super.showAll();
	}
}
