import { onDidChangeLanguage } from '../../../../nls.js';
import { observableFromEvent } from '../../../../base/common/observable.js';
import { IAccessibleViewService } from '../../../../platform/accessibility/browser/accessibleView.js';
import { WorkbenchToolBar } from '../../../../platform/actions/browser/toolbar.js';
import { ChatAIDisabledSettingId } from '../../../../platform/chat/common/chatSettings.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IEditorPart } from '../../../../workbench/browser/parts/editor/editorPart.js';
import { ViewPane, ViewPaneShowActions, type IViewPaneOptions } from '../../../../workbench/browser/parts/views/viewPane.js';
import type { IBotItemAction } from './botActions.js';
import { BotList } from './botList.js';
import { botsTitle } from './bot.js';
import { bindBotAccessibility, botsFocusContext } from './botsAccessibility.js';
import { BotsEditor } from './botsEditor.js';
import { createUserBotAction } from './userRoleActions.js';

export class BotView extends ViewPane {
	private readonly toolbar: WorkbenchToolBar;

	constructor(
		parent: HTMLElement, options: IViewPaneOptions,
		@IContextKeyService contexts: IContextKeyService,
		@IAccessibleViewService accessibleViews: IAccessibleViewService,
		@IConfigurationService configuration: IConfigurationService,
		@IContextMenuService contextMenus: IContextMenuService,
		@IEditorPart editors: IEditorPart,
		@IInstantiationService instantiation: IInstantiationService,
	) {
		super(parent, { ...options, showActions: ViewPaneShowActions.Always });
		const root = this.contentElement;
		root.classList.add('ash-bots-sidebar');
		root.setAttribute('role', 'region');
		root.setAttribute('aria-label', botsTitle.value);
		bindBotAccessibility(root, this._store, contexts, accessibleViews, configuration);
		// The sidebar projects title actions outside the view body.
		this._register(contexts.createScoped(this.headerActionsElement)).createKey(botsFocusContext, true);
		const createToolbar = this.toolbar = this._register(new WorkbenchToolBar(this.headerActionsElement, contextMenus, { ariaLabel: createUserBotAction.label.value }));
		const updateCreate = () => createToolbar.setActions([{
			id: createUserBotAction.id,
			label: createUserBotAction.label.value,
			tooltip: createUserBotAction.label.value,
			icon: createUserBotAction.icon,
			enabled: !configuration.getValue<boolean>(ChatAIDisabledSettingId),
			run: async () => {
				const pane = editors.activePane;
				if (pane instanceof BotsEditor) await pane.runItemAction('user', createUserBotAction, () => createToolbar.focus());
			},
		}]);
		updateCreate();
		this._register(onDidChangeLanguage(() => {
			root.setAttribute('aria-label', botsTitle.value);
			createToolbar.setAriaLabel(createUserBotAction.label.value);
			updateCreate();
		}));
		this._register(configuration.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(ChatAIDisabledSettingId)) updateCreate();
		}));
		const visible = observableFromEvent(this, this.onDidChangeBodyVisibility, () => this.isBodyVisible());
		this._register(instantiation.createInstance(BotList, root, visible, async (id: string, action: IBotItemAction, restoreFocus: () => void) => {
			const pane = editors.activePane;
			if (pane instanceof BotsEditor) await pane.runItemAction(id, action, restoreFocus);
		}));
	}

	public override focus(): void { this.toolbar.focus(); }

	public getAccessibleContent(): string { return this.contentElement.innerText; }
}
