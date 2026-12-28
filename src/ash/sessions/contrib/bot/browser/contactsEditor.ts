import { addDisposableListener, h, type IDimension } from '../../../../base/browser/dom.js';
import { isAncestorOfActiveElement } from '../../../../base/browser/focus.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { autorun, observableValue } from '../../../../base/common/observable.js';
import { URI } from '../../../../base/common/uri.js';
import { localize, onDidChangeLanguage } from '../../../../nls.js';
import { IAccessibleViewService } from '../../../../platform/accessibility/browser/accessibleView.js';
import { WorkbenchToolBar } from '../../../../platform/actions/browser/toolbar.js';
import { ChatAIDisabledSettingId } from '../../../../platform/chat/common/chatSettings.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { DockedEditorInput } from '../../../../workbench/browser/parts/editor/dockedEditorInput.js';
import { EditorPane } from '../../../../workbench/browser/parts/editor/editorPane.js';
import type { IResourceEditorInput } from '../../../../workbench/common/editor.js';
import { ViewContainerLocation } from '../../../../workbench/common/views.js';
import { collabViews } from '../../../../workbench/contrib/collab/browser/collab.contribution.js';
import { CollabViewPane } from '../../../../workbench/contrib/collab/browser/collabViewPane.js';
import { CHANNELS_VIEW_ID } from '../../../../workbench/contrib/collab/common/collab.js';
import { IViewsService } from '../../../../workbench/services/views/common/viewsService.js';
import { contactsTitle } from './bot.js';
import { BotActionRunner } from './botActionRunner.js';
import type { IBotItemAction } from './botActions.js';
import { bindBotAccessibility } from './botsAccessibility.js';
import { ContactsList } from './contactsList.js';
import { discussionId, IDiscussions, type Discussions } from './discussions.js';
import { createUserBotAction, UserBotManagement } from './userRoleActions.js';

const spaceKey = 'sessions.contacts.showSpace';

export class ContactsInput extends DockedEditorInput {
	readonly resource = URI.from({ scheme: 'ash-contacts', path: '/contacts' });
	get label(): string { return contactsTitle.value; }
	getIcon(): typeof Lxicon.collab { return Lxicon.collab; }
}

export class ContactsEditor extends EditorPane {
	static readonly ID = 'sessions.editor.contacts';
	readonly id = ContactsEditor.ID;
	private root!: HTMLElement;
	private directory!: HTMLElement;
	private list!: ContactsList;
	private toolbar!: WorkbenchToolBar;
	private space?: CollabViewPane;
	private readonly registration = this._register(new MutableDisposable());
	private readonly visible = observableValue(this, false);
	private readonly actions;
	private dimension?: IDimension;

	constructor(
		@IDiscussions private readonly discussions: Discussions,
		@IViewsService private readonly views: IViewsService,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IContextKeyService private readonly contexts: IContextKeyService,
		@IAccessibleViewService private readonly accessibleViews: IAccessibleViewService,
		@IConfigurationService private readonly configuration: IConfigurationService,
		@IContextMenuService private readonly contextMenus: IContextMenuService,
		@ICommandService private readonly commands: ICommandService,
		@INotificationService private readonly notifications: INotificationService,
		@IThemeService theme: IThemeService,
		@IStorageService private readonly storage: IStorageService,
	) {
		super(ContactsEditor.ID, theme, storage);
		this.actions = this._register(instantiation.createInstance(BotActionRunner, this.visible));
	}

	override create(parent: HTMLElement): void {
		const document = parent.ownerDocument;
		this.directory = h(document, 'div', { className: 'ash-contacts-directory' });
		this.root = h(document, 'section', { className: 'ash-contacts-editor', attributes: { 'aria-label': contactsTitle.value } }, this.directory);
		parent.append(this.root);
		super.create(this.root);
		this._register(toDisposable(() => this.root.remove()));
		const tools = h(document, 'div', { className: 'ash-contacts-toolbar' });
		this.createEditorToolbar(tools, this.root, this.directory);
		this.toolbar = this._register(new WorkbenchToolBar(tools, this.contextMenus, { ariaLabel: contactsTitle.value }));
		bindBotAccessibility(this.directory, this._store, this.contexts, this.accessibleViews, this.configuration);
		bindBotAccessibility(tools, this._store, this.contexts, this.accessibleViews, this.configuration);
		this.list = this._register(this.instantiation.createInstance(ContactsList, this.directory, this.visible,
			this.runItemAction.bind(this)));
		this._register(onDidChangeLanguage(() => this.updateToolbar()));
		this._register(this.configuration.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(ChatAIDisabledSettingId)) this.updateToolbar();
		}));
		this._register(addDisposableListener(this.root, 'keydown', event => {
			if (event.key === 'Escape' && !event.isComposing && !event.defaultPrevented && this.directory.hidden) {
				event.preventDefault();
				this.showDirectory();
			}
		}));
		if (this.storage.getBoolean(spaceKey, StorageScope.WORKSPACE)) this.showSpace(false);
		else this.updateToolbar();
	}

	private updateToolbar(): void {
		const create = localize('sessions.discussions.new', 'New Discussion');
		const space = localize('sessions.discussions.space', 'Discussion Space');
		this.toolbar.setActions(this.directory.hidden ? [{
			id: 'sessions.discussions.contacts', label: contactsTitle.value, tooltip: contactsTitle.value,
			icon: Lxicon.chevronLeftLarge, enabled: true, run: () => this.showDirectory(),
		}] : [{
			id: 'sessions.discussions.new', label: create, tooltip: create, icon: Lxicon.addLarge, enabled: true,
			run: () => this.discussions.chooseParticipants(),
		}, {
			id: createUserBotAction.id, label: createUserBotAction.label.value, tooltip: createUserBotAction.label.value,
			icon: Lxicon.bot, enabled: !this.configuration.getValue<boolean>(ChatAIDisabledSettingId),
			run: () => this.actions.run(this.discussions.roles.activeBot.get(), async (isCurrent, token) => {
				const bots = this.discussions.roles;
				if (!bots.target) await bots.refreshRoles();
				if (bots.target && isCurrent()) await this.instantiation.createInstance(UserBotManagement).save({
					parent: this.root, isCurrent, token, restoreFocus: () => this.toolbar.focus(),
				}, bots.target.providerId);
			}),
		}, {
			id: 'sessions.discussions.showSpace', label: space, tooltip: space, icon: Lxicon.collab,
			enabled: true, run: () => this.showSpace(),
		}]);
	}

	private async runItemAction(id: string, action: IBotItemAction, restoreFocus: () => void): Promise<void> {
		const bots = this.discussions.roles;
		const bot = bots.entries.get().find(entry => entry.id === id);
		if (!bot || !action.appliesTo(bot)) return;
		await this.actions.run(bots.activeBot.get(), async (pageCurrent, token) => {
			const isCurrent = () => pageCurrent() && bots.entries.get().some(entry => entry.id === bot.id);
			await this.instantiation.invokeFunction(services => {
				if (isCurrent() && (action.enabled?.(services) ?? true)) {
					return action.run(services, { bot, parent: this.root, isCurrent, token, restoreFocus, openBot: () => this.discussions.open(id) });
				}
			});
		}, undefined, action.requiresAI);
	}

	showSpace(focus = true): void {
		if (!this.space) {
			const pane = this.space = this._register(this.instantiation.createInstance(CollabViewPane, this.root, {
				id: CHANNELS_VIEW_ID, title: localize('sessions.discussions.space', 'Discussion Space'),
			}));
			this._register(autorun(reader => {
				const id = this.discussions.active.read(reader);
				pane.selectChannel(id ? this.discussions.find(id)?.channel?.channelId : undefined);
			}));
			this._register(pane.onDidSelectChannel(id => {
				const space = this.discussions.channels?.space;
				if (space) this.discussions.open(discussionId(space, id));
			}));
		}
		this.storage.store(spaceKey, true, StorageScope.WORKSPACE, StorageTarget.MACHINE);
		this.directory.hidden = true;
		this.updateContent();
		this.updateToolbar();
		if (focus) this.focus();
	}

	showDirectory(): void {
		this.storage.remove(spaceKey, StorageScope.WORKSPACE);
		this.directory.hidden = false;
		this.updateContent();
		this.updateToolbar();
		this.focus();
	}

	private updateContent(): void {
		const visible = this.isVisible();
		this.visible.set(visible && !this.directory.hidden, undefined);
		if (!this.visible.get()) this.actions.cancel();
		const pane = this.space;
		if (!pane) return;
		if (visible && this.directory.hidden) {
			if (!this.registration.value) this.registration.value = this.views.registerView(pane, {
				...collabViews(ViewContainerLocation.AuxiliaryBar).views[0], title: pane.paneTitle,
			}, () => this.commands.executeCommand<void>('sessions.discussions.showSpace'), () => this.showDirectory());
			pane.setVisible(true);
			pane.setExpanded(true);
			if (this.dimension) this.layout(this.dimension);
		} else {
			pane.setVisible(false);
			this.registration.clear();
		}
	}

	override async setInput(_input: IResourceEditorInput, signal: AbortSignal): Promise<void> { signal.throwIfAborted(); }
	override clearInput(): void { this.actions.cancel(); }
	override layout(dimension: IDimension): void {
		this.dimension = dimension;
		if (this.space?.isVisible()) this.space.layout(dimension.height, 0, dimension.width);
	}
	override setVisible(visible: boolean): void {
		super.setVisible(visible);
		this.updateContent();
		if (visible) void this.discussions.roles.refreshRoles().catch(error => {
			if (this.isVisible() && !isCancellationError(error)) this.notifications.error(error);
		});
	}
	override focus(): void {
		if (!this.directory.hidden) this.list.focusSearch();
		// The editor host can refocus the tab after a command has targeted a call control.
		else if (!isAncestorOfActiveElement(this.root)) this.space?.focus();
	}
}
