import { trackFocus } from '../../../../../base/browser/focus.js';
import { Disposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { MenuId } from '../../../../../platform/actions/common/actions.js';
import { IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILayoutService } from '../../../../../platform/layout/browser/layoutService.js';
import { ChatHostPart, type IAgentsChatPartFrame } from '../../../../browser/parts/chat/chatHostPart.js';
import { PaneCompositePart } from '../../../../browser/parts/paneCompositePart.js';
import { IViewDescriptorService, ViewContainerLocation } from '../../../../common/views.js';
import { ILocalizationService } from '../../../../services/localization/common/localizationService.js';
import { IViewsService } from '../../../../services/views/common/viewsService.js';
import { InAgentsChatPartContext } from './agentsChatPartContext.js';

/** Creates the grid cell before layout restoration. The view and its chats load on demand. */
export class AgentsChatPartFrame extends Disposable implements IAgentsChatPartFrame {
	declare readonly _serviceBrand: undefined;
	readonly part: ChatHostPart;
	readonly content: PaneCompositePart;

	constructor(
		@ILayoutService layoutService: ILayoutService,
		@IInstantiationService services: IInstantiationService,
		@IViewDescriptorService viewDescriptorService: IViewDescriptorService,
		@ILocalizationService localizationService: ILocalizationService,
		@IContextMenuService contextMenuProvider: IContextMenuService,
		@IContextKeyService contextKeys: IContextKeyService,
	) {
		super();
		const root = layoutService.mainContainer;
		this.content = this._register(services.createInstance(PaneCompositePart, root, {
			openComposite: (id: string, preserveFocus?: boolean) => services.get(IViewsService).openViewContainer(id, !preserveFocus),
			viewDescriptorService,
			localizationService,
			id: 'chat-content',
			location: ViewContainerLocation.Chat,
			ariaLabel: 'Chat',
			ariaLabelKey: { bundle: 'ash.views', key: 'chat' },
			viewsAriaLabel: 'Chat',
			viewsAriaLabelKey: { bundle: 'ash.views', key: 'chat' },
			compositeBarVisible: false,
			titleActions: { contextMenuProvider, menuId: MenuId.ChatHostTitle },
		}));
		this.part = this._register(services.createInstance(ChatHostPart, root));
		this.content.domNode.removeAttribute('aria-label');
		this.part.setContent(this.content, () => {
			const active = this.content.activeCompositeId;
			if (active) this.content.getComposite(active)?.focus();
		});

		// Widgets can move to editors or other windows while retaining their original context scopes.
		const focused = InAgentsChatPartContext.bindTo(contextKeys);
		const tracker = this._register(trackFocus(this.part.domNode));
		this._register(tracker.onDidFocus(() => focused.set(true)));
		this._register(tracker.onDidBlur(() => focused.reset()));
		this._register(toDisposable(() => focused.reset()));
	}
}
