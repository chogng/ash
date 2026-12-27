import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { IInstantiationService, type ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { ArtifactKindContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { AssetPickerWidget, type IAssetPickerTarget } from '../../assets/browser/assetPickerWidget.js';

export const artifactAssetsAction = 'sessions.artifacts.assets';
// A toolbar forwards its own editor context, including when it moves to another window.
const mounts = new WeakMap<object, ArtifactAssetMount>();

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: artifactAssetsAction, title: localize2('sessions.assets.title', 'Assets'), icon: Lxicon.library,
			menu: { id: Menus.ArtifactEditorToolbar, group: 'navigation', order: 3, when: ContextKeyExpr.has(ArtifactKindContext.key) },
		});
	}
	override run(_accessor: ServicesAccessor, owner?: object) {
		if (owner) mounts.get(owner)?.toggle();
	}
});

/** Lazily mounts an AssetPickerWidget beside an artifact editor and binds it to the editor toolbar. */
export class ArtifactAssetMount extends Disposable {
	private widget?: AssetPickerWidget;
	private active = true;
	private open = false;

	constructor(
		owner: object,
		private readonly parent: HTMLElement,
		private readonly target: IAssetPickerTarget,
		@IInstantiationService private readonly instantiation: IInstantiationService,
	) {
		super();
		mounts.set(owner, this);
		this._register(toDisposable(() => {
			if (mounts.get(owner) === this) mounts.delete(owner);
		}));
	}

	clearDrag(): void {
		this.widget?.clearDrag();
	}

	restorePinnedCollection(): void {
		this.widget?.restorePinnedCollection();
	}

	setActive(active: boolean): void {
		this.active = active;
		if (!active) this.widget?.clearDrag();
		this.widget?.setVisible(active && this.open);
	}

	toggle(open?: boolean): void {
		if (!this.active || this.isDisposed || (!this.widget && open === false)) return;
		const reveal = open !== false && this.target.reveal?.();
		const visible = open ?? (reveal || !this.open);
		const widget = this.widget ??= this.createWidget();
		this.open = visible;
		widget.domNode.hidden = !visible;
		if (!visible) widget.clearDrag();
		widget.setVisible(visible);
		this.target.layout?.();
		if (visible) widget.focus();
		else this.target.focus();
	}

	private createWidget(): AssetPickerWidget {
		const widget = this._register(this.instantiation.createInstance(AssetPickerWidget, this.parent, this.target));
		this._register(widget.onDidRequestClose(() => this.toggle(false)));
		return widget;
	}
}
