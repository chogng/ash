import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { IInstantiationService, type ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { ArtifactKindContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { AssetsPanel, type AssetTarget } from '../../assets/browser/assetsPanel.js';

export const artifactAssetsAction = 'sessions.artifacts.assets';
// A toolbar forwards its own editor context, including when it moves to another window.
const panels = new WeakMap<object, AssetsPanel>();

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: artifactAssetsAction, title: localize2('sessions.assets.title', 'Assets'), icon: Lxicon.library,
			menu: { id: Menus.ArtifactEditorToolbar, group: 'navigation', order: 3, when: ContextKeyExpr.has(ArtifactKindContext.key) },
		});
	}
	override run(_accessor: ServicesAccessor, owner?: object) {
		if (owner) panels.get(owner)?.toggle();
	}
});

export class ArtifactAssetMount extends Disposable {
	readonly panel: AssetsPanel;

	constructor(
		owner: object,
		parent: HTMLElement,
		target: AssetTarget,
		@IInstantiationService instantiation: IInstantiationService,
	) {
		super();
		this.panel = this._register(instantiation.createInstance(AssetsPanel, parent, target));
		panels.set(owner, this.panel);
		this._register(toDisposable(() => {
			if (panels.get(owner) === this.panel) panels.delete(owner);
		}));
	}
}
