import { IInstantiationService } from '../../../platform/instantiation/common/instantiation.js';
import { IStorageService } from '../../../platform/storage/common/storage.js';
import { IThemeService } from '../../../platform/theme/common/themeService.js';
import { IContextKeyService } from '../../../platform/contextkey/browser/contextKeyService.js';
import { IContextMenuService } from '../../../platform/contextview/browser/contextView.js';
import { IActivityService } from '../../../workbench/services/activity/common/activity.js';
import { IViewDescriptorService } from '../../../workbench/common/views.js';
import { type DockedView, getDockedViewTabs } from '../../common/views.js';
import { AuxiliaryBarPart } from './auxiliaryBarPart.js';
import './media/desktopAuxiliaryBarPart.css';

/** One retained Auxiliary Bar shared by the window and its editor tools. */
export class DesktopAuxiliaryBarPart extends AuxiliaryBarPart {
	private dockedView: DockedView | undefined;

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

	protected override storeActiveComposite(id: string): void {
		const tabs = getDockedViewTabs(id);
		if (!tabs) return super.storeActiveComposite(id);
		const view = this.dockedView;
		if (view && tabs.includes(view.containerId)) view.selectedTab?.set(id === view.containerId ? undefined : id);
	}

	public setDockedView(view: DockedView | undefined): string | undefined {
		this.dockedView = view;
		const selected = view?.selectedTab?.get();
		return view && selected && getDockedViewTabs(view.containerId)?.includes(selected) ? selected : view?.containerId;
	}

	public focus(): void { this.getActiveComposite()?.focus(); }
}
