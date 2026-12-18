import { IInstantiationService } from '../../../platform/instantiation/common/instantiation.js';
import { IStorageService } from '../../../platform/storage/common/storage.js';
import { IThemeService } from '../../../platform/theme/common/themeService.js';
import { IContextKeyService } from '../../../platform/contextkey/browser/contextKeyService.js';
import { IContextMenuService } from '../../../platform/contextview/browser/contextView.js';
import { IActivityService } from '../../../workbench/services/activity/common/activity.js';
import { IViewDescriptorService } from '../../../workbench/common/views.js';
import { AuxiliaryBarPart } from './auxiliaryBarPart.js';
import './media/desktopAuxiliaryBarPart.css';

/** One retained Auxiliary Bar shared by the window and its editor tools. */
export class DesktopAuxiliaryBarPart extends AuxiliaryBarPart {

	constructor(
		container: HTMLElement,
		@IViewDescriptorService descriptors: IViewDescriptorService,
		@IContextKeyService contextKeys: IContextKeyService,
		@IStorageService storage: IStorageService,
		@IActivityService activity: IActivityService,
		@IInstantiationService services: IInstantiationService,
		@IThemeService theme: IThemeService,
		@IContextMenuService contextMenus: IContextMenuService,
	) {
		super(container, { id: 'auxiliarybar', activeCompositeStorageKey: 'editor-details.activeViewContainer' }, descriptors, contextKeys, storage, activity, services, theme, contextMenus);
		this.domNode.classList.add('ash-desktop-auxiliarybar');
	}

	public override get minimumWidth(): number { return 220; }

	public focus(): void { this.getActiveComposite()?.focus(); }
}
