import { Lxicon } from '../../../../base/common/lxicons.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IDiscussions, type Discussions } from './discussions.js';
import { DiscussionList } from './discussionList.js';
import { localize, onDidChangeLanguage } from '../../../../nls.js';
import { autorun, observableFromEvent } from '../../../../base/common/observable.js';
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
import { addDisposableListener } from '../../../../base/browser/dom.js';
import { discussionsTitle } from './bot.js';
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
		@ICommandService commands: ICommandService,
		@IDiscussions discussions: Discussions,
		@IEditorPart editors: IEditorPart,
		@IInstantiationService instantiation: IInstantiationService,
	) {
		super(parent, { ...options, showActions: ViewPaneShowActions.Always });
		const root = this.contentElement;
		root.classList.add('ash-bots-sidebar');
		root.setAttribute('role', 'region');
		root.setAttribute('aria-label', discussionsTitle.value);
		bindBotAccessibility(root, this._store, contexts, accessibleViews, configuration);
		// The sidebar projects title actions outside the view body.
		this._register(contexts.createScoped(this.headerActionsElement)).createKey(botsFocusContext, true);
		const createToolbar = this.toolbar = this._register(new WorkbenchToolBar(this.headerActionsElement, contextMenus, { ariaLabel: discussionsTitle.value }));
		const visible = observableFromEvent(this, this.onDidChangeBodyVisibility, () => this.isBodyVisible());
		const list = this._register(instantiation.createInstance(DiscussionList, root, visible, async (id: string, action: IBotItemAction, restoreFocus: () => void) => {
			const pane = editors.activePane;
			if (pane instanceof BotsEditor) await pane.runItemAction(id, action, restoreFocus);
		}));
		const back = () => {
			discussions.contacts.set(false, undefined);
			createToolbar.focus();
		};
		const updateCreate = () => {
			const contacts = discussions.contacts.get();
			const title = contacts ? localize('sessions.discussions.contacts', 'Contacts') : discussionsTitle.value;
			this.setTitle(title);
			root.setAttribute('aria-label', title);
			createToolbar.setAriaLabel(title);
			createToolbar.setActions(!contacts ? [{
				id: 'sessions.discussions.new', label: localize('sessions.discussions.new', 'New Discussion'),
				tooltip: localize('sessions.discussions.new', 'New Discussion'), icon: Lxicon.add, enabled: true,
				run: () => discussions.chooseParticipants(),
			}, {
				id: 'sessions.discussions.contacts', label: localize('sessions.discussions.contacts', 'Contacts'),
				tooltip: localize('sessions.discussions.contacts', 'Contacts'), icon: Lxicon.collab, enabled: true,
				run: () => { discussions.contacts.set(true, undefined); list.focusSearch(); },
			}] : [{
				id: 'sessions.discussions.back', label: localize('sessions.discussions.back', 'Back to Discussions'),
				tooltip: localize('sessions.discussions.back', 'Back to Discussions'), icon: Lxicon.chevronLeft, enabled: true,
				run: back,
			}, {
				id: 'sessions.discussions.showSpace', label: localize('sessions.discussions.space', 'Discussion Space'),
				tooltip: localize('sessions.discussions.space', 'Discussion Space'), icon: Lxicon.collab, enabled: true,
				run: async () => {
					discussions.contacts.set(false, undefined);
					await commands.executeCommand<void>('sessions.discussions.showSpace');
				},
			}, {
				id: createUserBotAction.id,
				label: createUserBotAction.label.value,
				tooltip: createUserBotAction.label.value,
				icon: Lxicon.add,
				enabled: !configuration.getValue<boolean>(ChatAIDisabledSettingId),
				run: async () => {
					const pane = editors.activePane;
					if (pane instanceof BotsEditor) await pane.createBot(() => createToolbar.focus());
				},
			}]);
		};
		this._register(autorun(reader => {
			discussions.contacts.read(reader);
			updateCreate();
		}));
		this._register(addDisposableListener(root, 'keydown', event => {
			if (event.key === 'Escape' && discussions.contacts.get()) { event.preventDefault(); event.stopPropagation(); back(); }
		}));
		this._register(onDidChangeLanguage(updateCreate));
		this._register(configuration.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(ChatAIDisabledSettingId)) updateCreate();
		}));
	}

	public override focus(): void { this.toolbar.focus(); }

	public getAccessibleContent(): string { return this.contentElement.innerText; }
}
