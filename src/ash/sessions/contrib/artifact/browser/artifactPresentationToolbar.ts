import { addDisposableListener } from '../../../../base/browser/dom.js';
import { Action, type IAction } from '../../../../base/common/actions.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { FloatingToolbar } from '../../../../platform/actions/browser/floatingToolbar.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import type { ArtifactPresentation } from './artifactPresentation.js';

/** Editors supply navigation and playback controls. The last actions always belong to this presentation. */
export class ArtifactPresentationToolbar extends Disposable {
	constructor(
		presentation: ArtifactPresentation, controls: HTMLElement, actions: readonly IAction[],
		@IInstantiationService instantiation: IInstantiationService,
	) {
		super();
		const host = presentation.domNode;
		const close = this._register(new Action('artifact.presentation.close', '', '', true, () => presentation.close()));
		close.label = close.tooltip = localize('sessions.artifacts.closePreview', 'Close preview');
		close.icon = Lxicon.close;
		const toolbar = this._register(instantiation.createInstance(FloatingToolbar, host, {
			menuId: Menus.ArtifactPresentationToolbar,
			ariaLabel: localize('sessions.artifacts.previewControls', 'Preview controls'),
			horizontalInset: 8,
			responsiveBehavior: { overflowsLast: action => action === close },
		}));
		toolbar.element.classList.add('ash-artifact-presentation-toolbar');
		controls.classList.add('ash-artifact-presentation-controls');
		toolbar.prependControl(controls);
		const items = [...actions];
		if (presentation.canFullscreen) {
			const fullscreen = this._register(new Action('artifact.presentation.fullscreen', '', '', true, () => {
				return presentation.isFullscreen ? presentation.exitFullscreen() : presentation.enterFullscreen();
			}));
			const update = () => {
				fullscreen.label = fullscreen.tooltip = presentation.isFullscreen
					? localize('sessions.artifacts.exitFullscreen', 'Exit full screen')
					: localize('sessions.artifacts.enterFullscreen', 'Enter full screen');
				fullscreen.icon = presentation.isFullscreen ? Lxicon.screenNormal : Lxicon.screenFull;
			};
			this._register(addDisposableListener(host, 'fullscreenchange', update));
			update();
			items.push(fullscreen);
		}
		toolbar.setActions([...items, close]);
		host.append(toolbar.element);
	}
}
