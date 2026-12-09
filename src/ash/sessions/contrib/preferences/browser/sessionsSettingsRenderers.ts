import { h, isHTMLElement } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { Dialog } from '../../../../base/browser/ui/dialog/dialog.js';
import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import { TabList, type TabListItem } from '../../../../base/browser/ui/tablist/tabList.js';
import { Checkbox } from '../../../../base/browser/ui/toggle/toggle.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, DisposableMap, DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { autorun } from '../../../../base/common/observable.js';
import { isNative } from '../../../../base/common/platform.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { AccessibleContentProvider, AccessibleViewProviderId, AccessibleViewType, AccessibilityVerbositySettingId, IAccessibleViewService } from '../../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { getAccountProviderLabel, IAccountService, type Account, type AccountLoginCompletion, type AccountLoginMethod, type AccountState, type AccountStatus } from '../../../../platform/accounts/common/accountService.js';
import type { SessionKind } from '../../../../platform/agentHost/common/agent.js';
import { IAgentSessionService } from '../../../../platform/agentHost/common/agentService.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { Extensions, type IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import { IProjectService } from '../../../../platform/projects/common/projectService.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { IProfileStorageService, type ManagedWorktrees, type WorktreeCleanupTarget, type WorktreePreferences } from '../../../../platform/storage/common/profileStorageService.js';
import { defaultButtonStyles, defaultCheckboxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { createWorkbenchDialogOptions } from '../../../../workbench/browser/parts/dialogs/dialog.js';
import { confirmSessionDeletion } from '../../../../workbench/contrib/chat/browser/agentSessions/agentSessionsActions.js';
import { HooksManagementWidget } from '../../../../workbench/contrib/chat/browser/aiCustomization/hooksManagementWidget.js';
import { formatSubscriptionQuota, quotaProviders } from '../../../../workbench/contrib/chat/browser/chatStatus/subscriptionQuota.js';
import { ILanguageModelsService } from '../../../../workbench/contrib/chat/common/languageModels.js';
import { AgentRolesWidget } from '../../../../workbench/contrib/preferences/browser/agentRolesWidget.js';
import { SettingsPageRenderer } from '../../../../workbench/contrib/preferences/browser/settingsRenderers.js';
import { SettingsSectionRenderer } from '../../../../workbench/contrib/preferences/browser/settingsSectionRenderer.js';
import type { SettingsSectionReference, SettingsTreeNode } from '../../../../workbench/contrib/preferences/browser/settingsTreeModels.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import type { SettingsSectionField } from '../../../../workbench/services/preferences/common/preferences.js';
import type { TeamRole, TeamRun } from '../../../../workbench/services/teams/common/team.js';
import { SessionsConfiguration } from '../../../common/configuration.js';
import type { ISessionsListModelService } from '../../../services/sessions/browser/sessionsListModelService.js';
import { IChatListCatalog, type ArchivedCatalogConversation, type ChatListSource } from '../../chat/browser/chatListModel.js';
import { projectFolders } from '../../chat/browser/sessionWorkspaceProjects.js';
import { TeamsPanel } from './teamsPanel.js';
import './media/sessionsSettingsRenderers.css';

type RetainSettingsElement = (id: string, element: HTMLElement) => SettingsSectionReference;

interface SettingsWidget {
	readonly domNode: HTMLElement;
	readonly keywords?: readonly string[];
	setVisible(visible: boolean): void;
}

interface SettingsWidgetContribution {
	readonly id: string;
	readonly title: () => string;
	getNodes(): readonly SettingsTreeNode<SettingsSectionReference>[];
	setVisible(visible: boolean): void;
}

interface SessionsSettingsRendererOptions {
	readonly container: HTMLElement;
	readonly openWorktrees: () => void;
	readonly beforeOpenAgent: () => Promise<void>;
	readonly openTeamRun: (run: TeamRun) => Promise<void>;
	readonly onOpenAgentFailed: (error: unknown) => void;
}

/** Keeps references to the window's custom settings widgets for the shared settings tree. */
export class SessionsSettingsRenderers extends SettingsPageRenderer<SettingsSectionReference> {
	readonly categoryId = 'sessions';
	readonly onDidChange: Event<void>;
	private readonly widgets: readonly SettingsWidgetContribution[];
	private readonly hooks: HooksSettingsWidget;

	constructor(options: SessionsSettingsRendererOptions, @IInstantiationService instantiation: IInstantiationService) {
		super();
		const { container } = options;
		const account = this._register(instantiation.createInstance(AccountSettingsWidget, container));
		const archivedChats = this._register(instantiation.createInstance(ArchivedChatsSettingsWidget, container));
		const agents = this._register(instantiation.createInstance(AgentsSettingsWidget, container,
			options.beforeOpenAgent, options.openTeamRun, options.onOpenAgentFailed));
		this.onDidChange = Event.any(account.onDidChange, agents.onDidChange);
		const widgets: SettingsWidgetContribution[] = [{
			id: 'account',
			title: () => localize('sessions.settings.account', 'Account'),
			getNodes: () => account.getNodes((id, element) => this.retainElement(id, element)),
			setVisible: visible => account.setVisible(visible),
		}, this.widget('archived-chats', archivedChatsSettingsTitle, archivedChats)];
		if (isNative) {
			const storage = this._register(instantiation.createInstance(StorageSettingsWidget, container, options.openWorktrees));
			widgets.push(this.widget('storage', storageSettingsTitle, storage));
		}
		widgets.push(this.widget('agents', () => localize('sessions.settings.agents', 'Agents'), agents, 'agents.management'));
		this.hooks = this._register(instantiation.createInstance(HooksSettingsWidget, container.ownerDocument));
		widgets.push(this.widget('hooks', () => localize('sessions.settings.hooks', 'Hooks'), this.hooks,
			'sessions.hooks', () => localize({ bundle: 'ash.settings', key: 'hooks.aria' }, 'Agent Hooks')));
		if (isNative) {
			const worktrees = this._register(instantiation.createInstance(WorktreesSettingsWidget, container));
			widgets.push(this.widget('worktrees', () => localize('sessions.settings.worktrees', 'Worktrees'), worktrees));
		}
		this.widgets = widgets;
	}

	private widget(id: string, title: () => string, widget: SettingsWidget, itemId = id, description?: () => string): SettingsWidgetContribution {
		return {
			id,
			title,
			getNodes: () => [this.retainSection({ id: itemId, title: title(), description: description?.() ?? '', keywords: widget.keywords }, widget.domNode)],
			setVisible: visible => widget.setVisible(visible),
		};
	}

	protected override buildNodes(): readonly SettingsTreeNode<SettingsSectionReference>[] {
		return this.widgets.map(widget => ({
			element: { kind: 'group', id: `sessions.category.${widget.id}`, title: widget.title(), description: '' },
			children: widget.getNodes(),
		}));
	}

	setHooksControlsContainer(container: HTMLElement | undefined): void {
		this.hooks.setControlsContainer(container);
	}

	focusHooks(): void {
		this.hooks.focus();
	}

	override setVisible(visible: boolean, activeCategory?: string): void {
		for (const widget of this.widgets) {
			widget.setVisible(visible && (activeCategory === undefined || activeCategory === widget.id));
		}
	}
}

class HooksSettingsWidget extends Disposable {
	readonly domNode: HTMLElement;
	private widget: HooksManagementWidget | undefined;

	constructor(
		document: Document,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IProjectService private readonly projects: IProjectService,
	) {
		super();
		this.domNode = h(document, 'div');
	}

	setVisible(visible: boolean): void {
		const mounted = visible && this.domNode.isConnected;
		if (mounted && !this.widget) {
			this.widget = this._register(this.instantiation.createInstance(HooksManagementWidget, this.domNode, {
				embedded: true,
				projects: {
					onDidChange: this.projects.onDidChange,
					list: async () => {
						const summaries = await this.projects.list('code');
						const projects = await Promise.all(summaries.filter(project => !project.archived).map(project =>
							project.folders ? project : this.projects.read(project.id, 'code')));
						return projects.filter(project => !project.archived).map(project => ({
							id: project.id,
							name: project.name,
							folders: projectFolders(project),
						}));
					},
				},
				editorTarget: 'modalGroup',
			}));
		}
		this.widget?.setVisible(mounted);
	}

	setControlsContainer(container: HTMLElement | undefined): void {
		this.widget?.setControlsContainer(container);
	}

	focus(): void {
		this.widget?.focus();
	}
}

const loginMethods = new Map<string, AccountLoginMethod>([
	['chatgpt-subscription', { type: 'openAiChatGptBrowser' }],
	['chatgpt-web', { type: 'chatGptWebDeviceCode' }],
	['kimi-subscription', { type: 'kimiDeviceCode' }],
	['xai-subscription', { type: 'xaiDeviceCode' }],
	['bigmodel-coding-plan', { type: 'bigModelBrowser' }],
	['zai-coding-plan', { type: 'zaiBrowser' }],
	['bigmodel-start-plan', { type: 'bigModelStartPlanBrowser' }],
	['zai-start-plan', { type: 'zaiStartPlanBrowser' }],
	['github', { type: 'gitHubBrowser' }],
]);

interface AccountEntry {
	readonly id: string;
	readonly provider: string;
	readonly account?: Account;
	readonly title: string;
	readonly description: string;
	readonly status: AccountStatus | 'disconnected';
	quota: string;
}

interface AccountOperation {
	readonly kind: 'connect' | 'disconnect';
	loginId?: string;
	cancelling?: boolean;
}

const accountHelp = () => localize('sessions.account.help', 'Account settings show subscription usage and reset times below each account. Use Tab to reach Connect or Disconnect beside the account name. Connect starts sign-in in the browser. During sign-in, Cancel stops that attempt. Disconnect signs out only the selected account. External client accounts are read-only. Usage updates when this page opens or account state changes. Accessible View reads account details and usage. Escape closes Settings and cancels pending sign-in attempts.');
const usageKeywords = () => [localize('chat.usage.title', 'Usage'), localize('chat.status.subscriptionQuota', 'Subscription quota'), 'usage', 'quota'];

/** A retained account section and its shared header button have one lifetime. */
class AccountRow extends Disposable {
	public readonly content: SettingsSectionRenderer;
	public readonly header: HTMLElement;
	public readonly button: Button | undefined;
	private readonly title: HTMLElement;
	private restoreFocus = false;

	constructor(container: HTMLElement, entry: () => AccountEntry, activate: () => void,
		@IInstantiationService instantiation: IInstantiationService,
	) {
		super();
		const document = container.ownerDocument;
		this.header = h(document, 'span', { className: 'ash-sessions-account-heading' });
		this.title = h(document, 'span');
		this.header.append(this.title);
		if (loginMethods.has(entry().provider)) {
			this.button = this._register(new Button(this.header, { ...defaultButtonStyles, presentation: 'secondary', label: '' }));
			this._register(this.button.onDidClick(activate));
		}
		this.content = this._register(instantiation.createInstance(SettingsSectionRenderer, container, {
			categoryId: 'account', itemId: entry().id, groupId: `${entry().id}.group`, hideInnerTitle: true,
			keywords: usageKeywords(),
			get title() { return entry().title; },
			get description() { return entry().description; },
			get help() { return accountHelp(); },
			get fields(): readonly SettingsSectionField[] {
				const current = entry();
				return [{ id: 'usage', kind: 'status', text: current.quota }];
			},
		}, AccessibleViewProviderId.SessionsSettings, AccessibilityVerbositySettingId.SessionsSettings));
		this._register(toDisposable(() => this.header.remove()));
	}

	public update(entry: AccountEntry, operation: AccountOperation | undefined): void {
		this.title.textContent = entry.title;
		if (!this.button) { return; }
		let label = entry.status === 'ready'
			? localize('sessions.account.disconnect', 'Disconnect') : localize('sessions.account.connect', 'Connect');
		if (operation) {
			label = operation.cancelling ? localize('sessions.account.cancelling', 'Cancelling…') : operation.loginId
				? localize('sessions.account.cancel', 'Cancel')
				: operation.kind === 'disconnect'
					? localize('sessions.account.disconnecting', 'Disconnecting…') : localize('sessions.account.connecting', 'Connecting…');
		}
		if (this.button.hasFocus()) { this.restoreFocus = true; }
		this.button.label = label;
		this.button.enabled = !operation || !!operation.loginId && !operation.cancelling;
		this.button.element.setAttribute('aria-label', localize('sessions.account.actionLabel', '{0}: {1}', label, [entry.title, entry.description].filter(Boolean).join(' · ')));
		this.button.element.setAttribute('aria-busy', String(!!operation));
		const document = this.header.ownerDocument;
		if (this.button.enabled && this.restoreFocus && document.activeElement === document.body) { this.button.focus(); }
		if (document.activeElement !== document.body) { this.restoreFocus = false; }
	}
}

/** Projects identity, authentication actions and quota; the account service owns authentication. */
class AccountSettingsWidget extends Disposable {
	private readonly id = generateUuid();
	private readonly changed = this._register(new Emitter<void>());
	public readonly onDidChange = this.changed.event;
	private readonly request = this._register(new MutableDisposable());
	private readonly rows = this._register(new DisposableMap<string, AccountRow>());
	private readonly status: SettingsSectionRenderer;
	private readonly operations = new Map<string, AccountOperation>();
	private readonly earlyCompletions = new Map<string, AccountLoginCompletion>();
	private entries: readonly AccountEntry[] = [];
	private visible = false;
	private message = '';

	constructor(private readonly container: HTMLElement,
		@IAccountService private readonly accounts: IAccountService,
		@ILanguageModelsService private readonly languageModels: ILanguageModelsService,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@INotificationService private readonly notifications: INotificationService,
	) {
		super();
		const content = this;
		this.status = this._register(instantiation.createInstance(SettingsSectionRenderer, container, {
			categoryId: 'account', itemId: 'sessions.accounts', title: localize('sessions.settings.account', 'Account'),
			description: '', hideInnerTitle: true, keywords: usageKeywords(),
			get help() { return accountHelp(); },
			get fields(): readonly SettingsSectionField[] { return [{ id: 'state', kind: 'status', text: content.message }]; },
			onDidChange: this.onDidChange,
		}, AccessibleViewProviderId.SessionsSettings, AccessibilityVerbositySettingId.SessionsSettings));
		this._register(accounts.onDidChangeAccounts(state => {
			if (this.visible) { void this.load(state); }
		}));
		this._register(languageModels.onDidChangeModels(() => {
			if (this.visible) { void this.load(); }
		}));
		this._register(accounts.onDidCompleteLogin(completion => {
			const pending = [...this.operations].find(([, operation]) => operation.loginId === completion.loginId);
			if (pending) { this.completeLogin(pending[0], completion); }
			else if ([...this.operations.values()].some(operation => operation.kind === 'connect' && !operation.loginId)) {
				// The browser handoff may delay startLogin's response past the completion event.
				this.earlyCompletions.set(completion.loginId, completion);
			}
		}));
		for (const type of [AccessibleViewType.Help, AccessibleViewType.View]) {
			this._register(AccessibleViewRegistry.register({
				type, priority: 110, name: `sessions-account-header-${this.id}-${type}`,
				getProvider: () => {
					const focused = container.ownerDocument.activeElement;
					if (!this.visible || !isHTMLElement(focused)) { return undefined; }
					const row = [...this.rows].find(([, row]) => row.header.contains(focused));
					const entry = row && this.entries.find(entry => entry.id === row[0]);
					if (!entry) { return undefined; }
					return new AccessibleContentProvider(AccessibleViewProviderId.SessionsSettings, { type },
						() => type === AccessibleViewType.Help ? accountHelp() : [entry.title, entry.description, entry.quota].filter(Boolean).join('\n'),
						() => { if (focused.isConnected) { focused.focus(); } }, AccessibilityVerbositySettingId.SessionsSettings);
				},
			}));
		}
		this._register(toDisposable(() => {
			for (const operation of this.operations.values()) {
				if (operation.loginId) { void this.accounts.cancelLogin(operation.loginId).catch(() => undefined); }
			}
			this.operations.clear();
			this.earlyCompletions.clear();
		}));
	}

	getNodes(retain: RetainSettingsElement): readonly SettingsTreeNode<SettingsSectionReference>[] {
		return [...this.message ? this.retainNodes(this.status, retain) : [], ...this.entries.flatMap(entry => {
			let row = this.rows.get(entry.id);
			if (!row) {
				row = this.instantiation.createInstance(AccountRow, this.container,
					() => this.entries.find(candidate => candidate.id === entry.id)!, () => { void this.activate(entry.id); });
				this.rows.set(entry.id, row);
				row.content.setVisible(this.visible);
			}
			row.update(entry, this.operations.get(entry.id));
			const header = retain(`${entry.id}.heading`, row.header);
			return this.retainNodes(row.content, retain).map(node => node.element.kind === 'group'
				? { ...node, element: { ...node.element, header } } : node);
		})];
	}

	private retainNodes(source: SettingsSectionRenderer, retainElement: RetainSettingsElement): readonly SettingsTreeNode<SettingsSectionReference>[] {
		const retain = (node: SettingsTreeNode<SettingsSectionReference>): SettingsTreeNode<SettingsSectionReference> => {
			if (node.element.kind === 'item') {
				return { element: { ...node.element, value: retainElement(node.element.id, source.renderItem(node.element.value)) } };
			}
			return { ...node, children: node.children?.map(retain) };
		};
		return source.getNodes().map(retain);
	}

	public setVisible(visible: boolean): void {
		if (this.visible === visible) { return; }
		this.visible = visible;
		this.status.setVisible(visible);
		for (const [, row] of this.rows) { row.content.setVisible(visible); }
		if (visible) { void this.load(); }
		else { this.request.clear(); }
	}

	private async activate(id: string): Promise<void> {
		const entry = this.entries.find(entry => entry.id === id);
		if (!entry) { return; }
		const pending = this.operations.get(id);
		if (pending) {
			if (!pending.loginId || pending.cancelling) { return; }
			pending.cancelling = true;
			this.changed.fire();
			try {
				await this.accounts.cancelLogin(pending.loginId);
				if (this.operations.get(id) === pending) { this.operations.delete(id); }
			} catch {
				if (this.operations.get(id) === pending) { pending.cancelling = false; }
				if (!this.isDisposed) { this.notifications.error(localize('sessions.account.cancelFailed', 'Could not cancel sign-in. Try again.')); }
			}
			if (!this.isDisposed) { this.changed.fire(); }
			return;
		}
		const method = loginMethods.get(entry.provider);
		if (!method) { return; }
		const disconnect = entry.status === 'ready' && entry.account !== undefined;
		const operation: AccountOperation = { kind: disconnect ? 'disconnect' : 'connect' };
		this.operations.set(id, operation);
		this.changed.fire();
		try {
			if (disconnect) {
				await this.accounts.logout(entry.provider, entry.account!.accountId);
				this.operations.delete(id);
			} else {
				const challenge = await this.accounts.startLogin(method);
				if (this.isDisposed) {
					if (challenge.type !== 'connected') { await this.accounts.cancelLogin(challenge.loginId); }
					return;
				}
				if (challenge.type === 'connected') { this.operations.delete(id); }
				else {
					operation.loginId = challenge.loginId;
					const completed = this.earlyCompletions.get(challenge.loginId);
					if (completed) { this.completeLogin(id, completed); }
				}
			}
			if (!this.isDisposed && this.visible) { await this.load(); }
		} catch {
			this.operations.delete(id);
			if (!this.isDisposed) {
				this.notifications.error(disconnect
					? localize('sessions.account.disconnectFailed', 'Could not disconnect {0}. Try again.', entry.title)
					: localize('sessions.account.connectFailed', 'Could not connect {0}. Try again.', entry.title));
			}
		} finally {
			if (![...this.operations.values()].some(operation => operation.kind === 'connect' && !operation.loginId)) { this.earlyCompletions.clear(); }
			if (!this.isDisposed) { this.changed.fire(); }
		}
	}

	private completeLogin(id: string, completion: AccountLoginCompletion): void {
		this.operations.delete(id);
		if (completion.status.type === 'failed' && completion.status.failure.code !== 'cancelled') {
			this.notifications.error(localize('sessions.account.connectFailed', 'Could not connect {0}. Try again.', this.entries.find(entry => entry.id === id)?.title ?? ''));
		}
		if (this.visible) { void this.load(completion.account); }
		else { this.changed.fire(); }
	}

	private async load(state?: AccountState): Promise<void> {
		const controller = new AbortController();
		this.request.value = toDisposable(() => controller.abort());
		const active = () => !controller.signal.aborted && !this.isDisposed;
		this.message = this.entries.length ? '' : localize('models.connections.loading', 'Loading subscription accounts…');
		this.changed.fire();
		try {
			const [{ accounts }, providers] = await Promise.all([
				state ?? this.accounts.read(), this.languageModels.listModelProviders().catch(() => []),
			]);
			if (!active()) { return; }
			const labels = new Map(providers.map(provider => [provider.connection, provider.displayName]));
			labels.set('github', 'GitHub');
			const managed = new Set<string>();
			this.entries = accounts.map(account => {
				const id = managed.has(account.provider) ? `sessions.account.${JSON.stringify([account.provider, account.accountId])}` : `sessions.account.${account.provider}`;
				managed.add(account.provider);
				return {
					account, id, provider: account.provider,
					title: labels.get(account.provider) ?? getAccountProviderLabel(account.provider) ?? account.provider,
					description: [account.displayName, account.email ?? account.accountId].filter((value, index, values) => value && values.indexOf(value) === index).join(' · '),
					status: account.status,
					quota: account.status === 'ready' && quotaProviders.has(account.provider) ? localize('chat.status.quotaLoading', 'Loading subscription limits…') : '',
				};
			});
			const available = providers.filter(provider => provider.access === 'subscription' && (provider.configured || loginMethods.has(provider.connection)))
				.map(provider => ({ provider: provider.connection, title: provider.displayName, ready: provider.ready }));
			available.push({ provider: 'github', title: 'GitHub', ready: false });
			const webLabel = getAccountProviderLabel('chatgpt-web');
			if (webLabel) { available.push({ provider: 'chatgpt-web', title: webLabel, ready: false }); }
			this.entries = [...this.entries, ...available.filter(provider => !managed.has(provider.provider)).map(provider => ({
				id: `sessions.account.${provider.provider}`, provider: provider.provider, title: provider.title, description: '',
				status: loginMethods.has(provider.provider) ? 'disconnected' as const : provider.ready ? 'ready' as const : 'unavailable' as const,
				quota: loginMethods.has(provider.provider) ? '' : [localize('chat.status.subscriptionQuota', 'Subscription quota'), localize('chat.status.notReported', 'Not reported')].join(' · '),
			}))];
			const ids = new Set(this.entries.map(entry => entry.id));
			for (const [id] of this.rows) { if (!ids.has(id)) { this.rows.deleteAndDispose(id); } }
			this.message = this.entries.length ? '' : localize('models.connections.none', 'No subscription accounts connected.');
			this.changed.fire();
			await Promise.all(this.entries.map(async entry => {
				if (!entry.account || entry.account.status !== 'ready' || !quotaProviders.has(entry.account.provider)) { return; }
				try {
					const limits = await this.accounts.readRateLimits(entry.account.provider, entry.account.accountId, controller.signal);
					if (!active()) { return; }
					entry.quota = formatSubscriptionQuota(limits, (label, description, detail) => [label, description, detail].filter(Boolean).join(' · ')).join('\n');
				} catch {
					if (!active()) { return; }
					entry.quota = localize('sessions.account.quotaFailed', 'Could not load usage. Reopen Account settings to retry.');
				}
				this.changed.fire();
			}));
		} catch {
			if (!active()) { return; }
			this.message = localize('models.connections.loadFailed', 'Could not load subscription accounts.');
			this.changed.fire();
		}
	}
}

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: AccessibilityVerbositySettingId.SessionsAgents,
	defaultValue: true,
	parse(value: unknown): boolean {
		if (typeof value !== 'boolean') throw new TypeError(localize('sessions.agents.verbosityInvalid', 'Agents accessibility verbosity must be boolean.'));
		return value;
	},
	setting: {
		valueType: 'boolean',
		get title() { return localize('sessions.agents.verbosityTitle', 'Agents accessibility help'); },
		get description() { return localize('sessions.agents.verbosityDescription', 'Announce how to open accessibility help for Agent roles and teams.'); },
	},
});

/** Settings owns role and Team management; the existing services remain the state owners. */
export class AgentsSettingsWidget extends Disposable {
	private readonly changed = this._register(new Emitter<void>());
	readonly onDidChange = this.changed.event;
	readonly domNode: HTMLElement;
	private readonly teamsContainer: HTMLElement;
	private readonly roles: AgentRolesWidget;
	private readonly teams: TeamsPanel;
	private visible = false;

	constructor(container: HTMLElement, beforeOpenEditor: () => Promise<void>, openTask: (run: TeamRun) => Promise<void>, onOpenFailed: (error: unknown) => void,
		@IAgentSessionService agents: IAgentSessionService,
		@IInstantiationService instantiation: IInstantiationService,
		@IContextKeyService contextKeys: IContextKeyService,
		@IConfigurationService configuration: IConfigurationService,
		@IAccessibleViewService accessibleView: IAccessibleViewService,
	) {
		super();
		const document = container.ownerDocument;
		const id = `ash-agents-${generateUuid()}`;
		this.domNode = h(document, 'section');
		this.domNode.className = 'ash-sessions-agents';
		this.domNode.setAttribute('aria-label', localize('sessions.settings.agents', 'Agents'));
		this.roles = this._register(instantiation.createInstance(AgentRolesWidget, this.domNode, { beforeOpenEditor, onOpenFailed }));
		this._register(this.roles.onDidChange(() => this.changed.fire()));
		this.teamsContainer = h(document, 'div');
		this.teamsContainer.className = 'ash-settings-card-section';
		const teamsHeading = h(document, 'h4');
		teamsHeading.className = 'ash-settings-card-title';
		teamsHeading.textContent = localize('sessions.teams.title', 'Teams');
		this.teamsContainer.append(teamsHeading);
		this.domNode.append(this.teamsContainer);
		const listRoles = async () => (await agents.listAgents()).agents.map(agent => ({
			name: agent.name, description: agent.description,
			role: { type: 'exact' as const, name: agent.name, source: agent.source },
		}));
		this.teams = this._register(instantiation.createInstance(TeamsPanel, this.teamsContainer, listRoles, (role: Extract<TeamRole, { type: 'exact'; }>) => this.roles.revealRole(role), openTask));
		container.append(this.domNode);
		this._register(toDisposable(() => this.domNode.remove()));
		this._register(contextKeys.createScoped(this.domNode)).createKey(id, true);
		const updateHint = (): void => {
			const hint = accessibleView.getOpenAriaHint(AccessibilityVerbositySettingId.SessionsAgents);
			if (hint) this.domNode.setAttribute('aria-description', hint);
			else this.domNode.removeAttribute('aria-description');
		};
		updateHint();
		this._register(configuration.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(AccessibilityVerbositySettingId.SessionsAgents)) updateHint();
		}));
		for (const type of [AccessibleViewType.Help, AccessibleViewType.View]) {
			this._register(AccessibleViewRegistry.register({
				type, priority: 105, name: `${id}-${type}`, when: ContextKeyExpr.has(id),
				getProvider: () => {
					const focused = document.activeElement;
					if (!this.visible || !isHTMLElement(focused) || !this.domNode.contains(focused)) return undefined;
					return new AccessibleContentProvider(AccessibleViewProviderId.SessionsAgents, { type },
						() => type === AccessibleViewType.Help
							? localize('sessions.agents.help', 'Agent settings\nUse Tab to move through Custom Agents and Teams. Teams manages fixed members, their roles, the lead, tasks and discussion. View role opens the custom definition used by a member. Role changes apply to new runs; existing tasks keep their member and definition snapshots. Escape closes help and returns focus.')
							: this.teamsContainer.contains(focused) ? this.teams.getAccessibleContent() : this.roles.getAccessibleContent(),
						() => { if (focused.isConnected) focused.focus(); }, AccessibilityVerbositySettingId.SessionsAgents);
				},
			}));
		}
	}

	get keywords(): readonly string[] {
		return [...this.roles.keywords, localize({ bundle: 'ash.settings', key: 'roles.custom' }, 'Custom Agents'), localize('sessions.teams.title', 'Teams'), 'teams', 'members'];
	}

	setVisible(visible: boolean): void {
		if (this.visible === visible) return;
		this.visible = visible;
		this.roles.setVisible(visible);
		if (visible) void this.teams.show();
	}
}

export const archivedChatsSettingsTitle = () => localize({ bundle: 'ash.sessions', key: 'sessions.archive.title' }, 'Archived Chats');

class ArchivedChatsSettingsWidget extends Disposable {
	readonly domNode: HTMLElement;
	private readonly tabs: TabList<SessionKind>;
	private readonly tabItems: readonly TabListItem<SessionKind>[];
	private readonly panel: HTMLElement;
	private readonly list: HTMLElement;
	private readonly status: HTMLElement;
	private readonly more: Button;
	private readonly moreContainer: HTMLElement;
	private readonly actions = this._register(new DisposableStore());
	private kind: SessionKind = 'chat';
	private visible = false;
	private pending = false;
	private busy = false;
	private external: { readonly source: NonNullable<ChatListSource['archives']>; readonly scope: string; } | undefined;
	private externalRequest: AbortController | undefined;
	private remoteEntries: readonly ArchivedCatalogConversation[] = [];
	private nextOffset: number | undefined;

	constructor(container: HTMLElement,
		@ISessionsManagementService private readonly sessions: ISessionsManagementService,
		@ICommandService private readonly commands: ICommandService,
		@IDialogService private readonly dialogs: IDialogService,
		@IChatListCatalog catalog: IChatListCatalog,
	) {
		super();
		const document = container.ownerDocument;
		this.domNode = h(document, 'div', { className: 'ash-sessions-management-page' });
		const navigation = h(document, 'div');
		const id = generateUuid();
		this.panel = h(document, 'div', { attributes: { id, role: 'tabpanel' } });
		this.list = h(document, 'ul', { className: 'ash-sessions-management-list' });
		this.status = h(document, 'p', { className: 'ash-sessions-storage-details', attributes: { role: 'status' } });
		this.moreContainer = h(document, 'div');
		this.panel.append(this.status, this.list, this.moreContainer);
		this.more = this._register(new Button(this.moreContainer, {
			...defaultButtonStyles, size: 'small', presentation: 'secondary',
			label: localize({ bundle: 'ash.sessions', key: 'sessions.archive.more' }, 'Load more'),
			onClick: () => { if (this.nextOffset !== undefined) void this.loadExternal(this.nextOffset); },
		}));
		this.domNode.append(navigation, this.panel);
		this.tabs = this._register(new TabList(navigation, {
			ariaLabel: archivedChatsSettingsTitle(), presentation: 'navigation',
			onActivate: kind => {
				this.kind = kind;
				this.status.textContent = '';
				this.resetExternal();
			},
		}));
		this.tabItems = [
			{ id: 'chat', value: 'chat', label: localize({ bundle: 'ash.sessions', key: 'sessions.archive.chat' }, 'Chat'), tabId: `${id}-chat`, panelId: id },
			{ id: 'code', value: 'code', label: localize({ bundle: 'ash.sessions', key: 'sessions.archive.code' }, 'Code'), tabId: `${id}-code`, panelId: id },
		];
		this._register(sessions.onDidChange(() => { if (this.visible) this.render(); }));
		this._register(toDisposable(() => this.externalRequest?.abort()));
		this._register(autorun(reader => {
			let current: typeof this.external;
			for (const { archives } of catalog.sources) {
				const scope = archives?.scope.read(reader);
				if (archives && scope) current ??= { source: archives, scope };
			}
			if (current?.source === this.external?.source && current?.scope === this.external?.scope) return;
			this.external = current;
			this.resetExternal();
		}));
		this.render();
	}

	setVisible(visible: boolean): void {
		const mounted = visible && this.domNode.isConnected;
		if (mounted === this.visible) return;
		this.visible = mounted;
		if (mounted) void this.load();
		this.resetExternal();
	}

	private async load(): Promise<void> {
		if (this.pending) return;
		this.pending = true;
		this.render();
		try {
			await this.sessions.initialize();
		} catch {
			this.status.textContent = localize({ bundle: 'ash.sessions', key: 'sessions.archive.loadFailed' }, 'Could not load archived chats.');
		} finally {
			this.pending = false;
			if (this.visible && !this.isDisposed) this.render();
		}
	}

	private resetExternal(): void {
		this.externalRequest?.abort();
		this.externalRequest = undefined;
		this.remoteEntries = [];
		this.nextOffset = undefined;
		if (this.visible && this.kind === 'chat' && this.external) void this.loadExternal(0);
		else this.render();
	}

	private async loadExternal(offset: number): Promise<void> {
		const external = this.external;
		if (!external || this.externalRequest) return;
		const request = this.externalRequest = new AbortController();
		this.render();
		try {
			const page = await external.source.read(external.scope, offset, request.signal);
			if (request.signal.aborted) return;
			this.remoteEntries = [...new Map([...this.remoteEntries, ...page.entries].map(row => [row.id, row])).values()];
			this.nextOffset = page.nextOffset;
		} catch {
			if (!request.signal.aborted) {
				this.status.textContent = localize({ bundle: 'ash.sessions', key: 'sessions.archive.externalLoadFailed' }, 'Could not load ChatGPT archived chats.');
			}
		} finally {
			if (this.externalRequest === request) {
				this.externalRequest = undefined;
				this.render();
			}
		}
	}

	private render(): void {
		this.tabs.setTabs(this.tabItems, this.kind);
		this.panel.setAttribute('aria-labelledby', this.tabItems[this.kind === 'chat' ? 0 : 1].tabId!);
		const loading = this.pending || !!this.externalRequest;
		this.panel.setAttribute('aria-busy', String(loading));
		this.moreContainer.hidden = this.nextOffset === undefined;
		this.more.enabled = !loading;
		const document = this.domNode.ownerDocument;
		const focused = this.list.contains(document.activeElement);
		this.actions.clear();
		const archived = this.sessions.sessions.filter(session => session.status === 'archived' && session.kind === this.kind).map(session => ({
			title: session.title,
			restore: () => this.sessions.restoreSession(session.sessionId),
			remove: () => this.commands.executeCommand('agentSession.delete', session.sessionId),
		}));
		for (const entry of this.remoteEntries) {
			archived.push({
				title: entry.title,
				restore: async () => { await entry.restore(); this.resetExternal(); },
				remove: async () => {
					await confirmSessionDeletion(this.dialogs, entry.title,
						localize({ bundle: 'ash.sessions', key: 'sessions.archive.deleteDetail' }, 'This chat and its history will be permanently deleted.'),
						async () => { await entry.remove(); this.resetExternal(); });
				},
			});
		}
		const rows = archived.map(session => {
			const title = h(document, 'span', {}, session.title);
			const row = h(document, 'li', { className: 'ash-sessions-management-row' }, title);
			const controls = h(document, 'div', { className: 'ash-sessions-management-actions' });
			row.append(controls);
			this.actions.add(new Button(controls, {
				...defaultButtonStyles, presentation: 'secondary', size: 'small', enabled: !this.busy,
				label: localize({ bundle: 'ash.sessions', key: 'sessions.storage.restore' }, 'Restore'),
				ariaLabel: localize({ bundle: 'ash.sessions', key: 'sessions.archive.restoreChat' }, 'Restore {0}', session.title),
				onClick: () => { void this.act(session.restore); },
			}));
			this.actions.add(new Button(controls, {
				...defaultButtonStyles, presentation: 'secondary', size: 'small', enabled: !this.busy,
				label: localize('sessions.list.delete', 'Delete'),
				ariaLabel: localize({ bundle: 'ash.sessions', key: 'sessions.archive.deleteChat' }, 'Delete {0}', session.title),
				onClick: () => { void this.act(session.remove); },
			}));
			return row;
		});
		if (!rows.length && !loading) {
			rows.push(h(document, 'li', { className: 'ash-sessions-storage-details' },
				localize({ bundle: 'ash.sessions', key: 'sessions.archive.empty' }, 'No archived chats')));
		}
		this.list.replaceChildren(...rows);
		if (focused) document.getElementById(this.tabItems[this.kind === 'chat' ? 0 : 1].tabId!)?.focus();
	}

	private async act(operation: () => Promise<unknown>): Promise<void> {
		if (this.busy) return;
		this.busy = true;
		this.status.textContent = '';
		try {
			await operation();
		} catch {
			if (!this.isDisposed && this.visible) this.status.textContent = localize({ bundle: 'ash.sessions', key: 'sessions.archive.actionFailed' }, 'Could not update the archived chat.');
		} finally {
			this.busy = false;
			if (this.visible && !this.isDisposed) this.render();
		}
	}
}

export const storageSettingsTitle = () => localize({ bundle: 'ash.sessions', key: 'sessions.storage.deviceTitle' }, 'Device Storage');

export function registerWorktreeStorageSuggestion(
	sessions: ISessionsManagementService,
	storage: IProfileStorageService,
	notifications: INotificationService,
	list: ISessionsListModelService,
	configuration: IConfigurationService,
	openWorktrees: () => Promise<void>,
) {
	const store = new DisposableStore();
	const lifetime = new AbortController();
	store.add(toDisposable(() => lifetime.abort()));
	let archived = -1;
	let notified = false;
	let revision = 0;
	const presentation = store.add(new DisposableStore());
	const setting = SessionsConfiguration.storageCleanupSuggestion;
	const scheduler = store.add(new RunOnceScheduler(async () => {
		try {
			const requested = revision;
			const overview = await storage.readOverview(lifetime.signal);
			if (requested !== revision || !archived || lifetime.signal.aborted || notified || !configuration.getValue(setting) || !overview.worktrees.length) return;
			const gibibyte = 1024 ** 3;
			const lowDisk = overview.worktreeAvailableBytes !== undefined && overview.worktreeAvailableBytes < 5 * gibibyte;
			const reclaimable = overview.worktrees.reduce((total, worktree) => total + (worktree.sizeBytes ?? 0), 0);
			if (!lowDisk && reclaimable < 5 * gibibyte && overview.worktrees.length < 10) return;
			notified = true;
			const label = localize({ bundle: 'ash.sessions', key: 'sessions.storage.reviewWorktrees' }, 'Review worktrees');
			const message = lowDisk
				? localize({ bundle: 'ash.sessions', key: 'sessions.storage.lowDisk' }, 'The worktree volume is low on disk space. Archived worktrees can be cleaned up.')
				: localize({ bundle: 'ash.sessions', key: 'sessions.storage.cleanupSuggestion' }, 'Archived sessions have worktrees that can be cleaned up.');
			const dismiss = () => presentation.clear();
			const review = async () => { await openWorktrees(); dismiss(); };
			presentation.add(list.showNotice({
				message, dismiss,
				actions: [
					{ label, run: review },
					{ label: localize('sessions.storage.dismissSuggestion', 'Dismiss'), run: dismiss },
					{ label: localize('sessions.storage.disableSuggestion', "Don't show again"), run: () => configuration.updateValue(setting, false, ConfigurationTarget.USER_LOCAL) },
				],
			}));
			const notification = notifications.notify({
				severity: lowDisk ? Severity.Warning : Severity.Info, message,
				actions: { primary: [{ id: 'sessions.storage.reviewWorktrees', label, tooltip: label, enabled: true, run: review }] },
			});
			presentation.add(toDisposable(() => notification.close()));
		} catch {
			// Storage diagnostics are optional when the local backend is unavailable.
		}
	}, 5000));
	const schedule = () => {
		const count = sessions.state === 'ready' && configuration.getValue(setting) ? sessions.sessions.filter(session => session.status === 'archived' && session.workspace?.authorityId === 'local').length : 0;
		if (count === archived) return;
		archived = count;
		revision++;
		if (!count) { scheduler.cancel(); presentation.clear(); }
		else if (!notified) scheduler.schedule();
	};
	store.add(configuration.onDidChangeConfiguration(event => {
		if (!event.affectsConfiguration(setting)) return;
		scheduler.cancel();
		presentation.clear();
		archived = -1;
		notified = false;
		schedule();
	}));
	store.add(sessions.onDidChange(schedule));
	schedule();
	return store;
}

class StorageSettingsWidget extends Disposable {
	readonly domNode: HTMLElement;
	private readonly total: HTMLElement;
	private readonly chart: HTMLElement;
	private readonly legend: HTMLElement;
	private readonly pathDetails: HTMLDetailsElement;
	private readonly roots: HTMLElement;
	private readonly status: HTMLElement;
	private readonly refreshButton: Button;
	private request: AbortController | undefined;
	private visible = false;

	constructor(container: HTMLElement, openWorktrees: () => void,
		@IProfileStorageService private readonly storage: IProfileStorageService,
	) {
		super();
		const document = container.ownerDocument;
		this.domNode = h(document, 'section', { className: 'ash-sessions-storage' });
		const summary = h(document, 'div', { className: 'ash-sessions-storage-summary' });
		const header = h(document, 'div', { className: 'ash-sessions-storage-header' });
		this.total = h(document, 'span', { className: 'ash-sessions-storage-total' });
		const usageTitle = h(document, 'h3', { className: 'ash-sessions-storage-section-title' },
			localize({ bundle: 'ash.sessions', key: 'sessions.storage.usage' }, 'Disk space used'));
		header.append(usageTitle, this.total);
		const actions = h(document, 'div', { className: 'ash-sessions-form-actions' });
		this.refreshButton = this._register(new Button(actions, {
			...defaultButtonStyles, presentation: 'secondary', size: 'small',
			icon: Lxicon.refresh,
			label: localize({ bundle: 'ash.sessions', key: 'sessions.storage.refresh' }, 'Refresh'),
			onClick: () => { void this.refresh(); },
		}));
		this._register(new Button(actions, {
			...defaultButtonStyles, presentation: 'secondary', size: 'small',
			label: localize({ bundle: 'ash.sessions', key: 'sessions.storage.manageWorktrees' }, 'Manage worktrees'),
			onClick: openWorktrees,
		}));
		this.chart = h(document, 'div', { className: 'ash-sessions-storage-chart', attributes: { 'aria-hidden': 'true' } });
		this.chart.hidden = true;
		this.legend = h(document, 'ul', { className: 'ash-sessions-storage-legend' });
		this.roots = h(document, 'p', { className: 'ash-sessions-storage-details' });
		this.status = h(document, 'p', { className: 'ash-sessions-storage-details', attributes: { role: 'status' } });
		summary.append(header, this.status, this.chart, this.legend);
		this.pathDetails = h(document, 'details', { className: 'ash-sessions-storage-disclosure' },
			storageDisclosureSummary(document, localize({ bundle: 'ash.sessions', key: 'sessions.storage.pathDetails' }, 'Details')),
			this.roots);
		this.pathDetails.hidden = true;
		this.domNode.append(summary, this.pathDetails, actions);
		this._register(toDisposable(() => this.request?.abort()));
	}

	setVisible(visible: boolean): void {
		const mounted = visible && this.domNode.isConnected;
		if (mounted === this.visible) return;
		this.visible = mounted;
		if (mounted) void this.refresh();
		else {
			this.request?.abort();
			this.request = undefined;
		}
	}

	private async refresh(): Promise<void> {
		if (this.request) return;
		const request = this.request = new AbortController();
		this.refreshButton.element.setAttribute('aria-disabled', 'true');
		this.status.textContent = localize({ bundle: 'ash.sessions', key: 'sessions.storage.measuring' }, 'Measuring storage…');
		try {
			const overview = await this.storage.readOverview(request.signal);
			if (request.signal.aborted) return;
			const categories = [
				{ id: 'worktrees', label: localize({ bundle: 'ash.sessions', key: 'sessions.storage.worktrees' }, 'Worktrees'), bytes: overview.worktreeBytes },
				{ id: 'sessions', label: localize({ bundle: 'ash.sessions', key: 'sessions.storage.sessions' }, 'Session data'), bytes: overview.sessionBytes },
				{ id: 'other', label: localize({ bundle: 'ash.sessions', key: 'sessions.storage.other' }, 'Other'), bytes: overview.otherBytes },
			];
			const total = categories.reduce((bytes, category) => bytes + category.bytes, 0);
			const formattedTotal = formatStorageBytes(total);
			this.total.textContent = overview.complete ? formattedTotal
				: localize({ bundle: 'ash.sessions', key: 'sessions.storage.partial' }, 'At least {0}', formattedTotal);
			this.chart.replaceChildren();
			this.chart.hidden = total === 0;
			this.legend.replaceChildren();
			for (const { id, label, bytes } of categories) {
				const document = this.domNode.ownerDocument;
				if (bytes > 0) {
					const segment = h(document, 'span', { className: `ash-sessions-storage-${id}` });
					segment.style.flexGrow = String(bytes);
					this.chart.append(segment);
				}
				const item = h(document, 'li', { className: `ash-sessions-storage-${id}` });
				const marker = h(document, 'span', { className: 'ash-sessions-storage-marker', attributes: { 'aria-hidden': 'true' } });
				item.append(marker, localize({ bundle: 'ash.sessions', key: 'sessions.storage.legend' }, '{0} · {1}', label, formatStorageBytes(bytes)));
				this.legend.append(item);
			}
			this.roots.textContent = localize({ bundle: 'ash.sessions', key: 'sessions.storage.roots' }, 'Profile at {0}\nWorktrees at {1}', overview.profileRoot, overview.worktreeRoot);
			if (overview.desktopRoot) this.roots.append('\n', localize({ bundle: 'ash.sessions', key: 'sessions.storage.desktopRoot' }, 'Desktop data at {0}', overview.desktopRoot));
			this.pathDetails.hidden = false;
			this.status.textContent = overview.complete
				? localize({ bundle: 'ash.sessions', key: 'sessions.storage.measured' }, 'Estimated file sizes. Session data includes the shared database and attachments.')
				: localize({ bundle: 'ash.sessions', key: 'sessions.storage.incomplete' }, 'Some locations could not be measured.');
		} catch {
			if (!request.signal.aborted) this.status.textContent = localize({ bundle: 'ash.sessions', key: 'sessions.storage.failed' }, 'Could not measure local storage. Try refreshing.');
		} finally {
			if (this.request === request) this.request = undefined;
			if (!request.signal.aborted) {
				this.refreshButton.element.removeAttribute('aria-disabled');
			}
		}
	}
}

function storageDisclosureSummary(document: Document, label: string): HTMLElement {
	const summary = h(document, 'summary');
	appendIcon(Lxicon.chevronRight, summary);
	appendIcon(Lxicon.chevronDown, summary);
	summary.append(label);
	return summary;
}

function formatStorageBytes(bytes: number): string {
	const unit = bytes >= 10 ** 9 ? 'gigabyte' : bytes >= 10 ** 6 ? 'megabyte' : bytes >= 10 ** 3 ? 'kilobyte' : 'byte';
	const divisor = { gigabyte: 10 ** 9, megabyte: 10 ** 6, kilobyte: 10 ** 3, byte: 1 }[unit];
	return new Intl.NumberFormat(undefined, { style: 'unit', unit, unitDisplay: 'short', maximumFractionDigits: 1 }).format(bytes / divisor);
}

class WorktreesSettingsWidget extends Disposable {
	readonly domNode: HTMLElement;
	private readonly changes = this._register(new Emitter<void>());
	private readonly rows = this._register(new DisposableStore());
	private readonly settings: SettingsSectionRenderer;
	private readonly list: HTMLElement;
	private readonly status: HTMLElement;
	private readonly refreshButton: Button;
	private readonly cleanupButton: Button;
	private snapshot: ManagedWorktrees | undefined;
	private request: AbortController | undefined;
	private visible = false;
	private busy = false;
	private selectedRows: readonly { target: WorktreeCleanupTarget; checkbox: Checkbox; }[] = [];
	private draftRoot: string | undefined;
	private draftCount: string | undefined;
	private rootError: string | undefined;
	private countError: string | undefined;

	constructor(container: HTMLElement,
		@IProfileStorageService private readonly storage: IProfileStorageService,
		@IInstantiationService instantiation: IInstantiationService,
	) {
		super();
		const document = container.ownerDocument;
		this.domNode = h(document, 'div', { className: 'ash-sessions-management-page' });
		const owner = this;
		this.settings = this._register(instantiation.createInstance(SettingsSectionRenderer, { container, rowPresentation: 'general' }, {
			categoryId: 'worktrees', groupId: null, title: localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.createAndCleanup' }, 'Creation and cleanup'),
			description: '', help: localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.help' }, 'Use Tab to move between settings. Press Enter to save an input. Choose eligible worktrees with Space, then select Clean up.'),
			get fields() { return owner.fields; }, onDidChange: this.changes.event,
		}, AccessibleViewProviderId.SessionsSettings, AccessibilityVerbositySettingId.SessionsSettings));
		const panel = h(document, 'section', { className: 'ash-sessions-management-panel' });
		const header = h(document, 'div', { className: 'ash-sessions-management-header' });
		const title = h(document, 'h3', { className: 'ash-sessions-storage-section-title' },
			localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.managed' }, 'Managed worktrees'));
		const actions = h(document, 'div', { className: 'ash-sessions-management-actions' });
		this.refreshButton = this._register(new Button(actions, {
			...defaultButtonStyles, presentation: 'secondary', size: 'small', icon: Lxicon.refresh,
			label: localize({ bundle: 'ash.sessions', key: 'sessions.storage.refresh' }, 'Refresh'), onClick: () => { void this.refresh(); },
		}));
		this.cleanupButton = this._register(new Button(actions, {
			...defaultButtonStyles, presentation: 'secondary', size: 'small', enabled: false,
			label: localize({ bundle: 'ash.sessions', key: 'sessions.storage.confirmRemove' }, 'Clean up'),
			onClick: () => { void this.cleanup(); },
		}));
		header.append(title, actions);
		this.status = h(document, 'p', { className: 'ash-sessions-storage-details', attributes: { role: 'status' } });
		this.list = h(document, 'ul', { className: 'ash-sessions-management-list' });
		panel.append(header, this.status, this.list);
		this.domNode.append(this.settings.renderSection(), panel);
		this._register(toDisposable(() => this.request?.abort()));
	}

	private get fields(): readonly SettingsSectionField[] {
		const snapshot = this.snapshot;
		const prefs = snapshot?.preferences;
		const enabled = !!prefs && !this.busy && !this.request;
		return [{
			kind: 'text', id: 'root', enabled,
			label: localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.root' }, 'Worktree root directory'),
			description: localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.rootDescription' }, 'Leave blank for the default. Changing the directory requires an App Server restart.'),
			value: this.draftRoot ?? prefs?.root ?? '', placeholder: snapshot?.defaultRoot ?? '', commitOnChange: true,
			validationMessage: this.rootError,
			setValue: value => {
				this.draftRoot = value;
				this.rootError = undefined;
				void this.save({ root: value.trim() || null });
			},
		}, {
			kind: 'boolean', id: 'fetch', enabled,
			label: localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.fetch' }, 'Fetch remote updates before creating a worktree'),
			description: localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.fetchDescription' }, 'Update remote-tracking branches before creating a worktree.'),
			value: prefs?.fetchBeforeCreate ?? false, setValue: fetchBeforeCreate => { void this.save({ fetchBeforeCreate }); },
		}, {
			kind: 'boolean', id: 'auto-cleanup', enabled,
			label: localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.autoCleanup' }, 'Automatically clean up old worktrees'),
			description: localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.autoCleanupDescription' }, 'Clean up eligible archived worktrees when the retention limit is exceeded.'),
			value: prefs?.autoCleanupEnabled ?? false, setValue: autoCleanupEnabled => { void this.save({ autoCleanupEnabled }); },
		}, {
			kind: 'text', id: 'keep-count', enabled, placeholder: '', commitOnChange: true,
			label: localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.keepCount' }, 'Worktrees to keep'),
			description: localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.keepCountDescription' }, 'Worktrees linked to active chats count toward the limit and are kept.'),
			value: this.draftCount ?? (prefs ? String(prefs.keepCount) : ''), validationMessage: this.countError,
			setValue: value => {
				this.draftCount = value;
				const count = Number(value);
				this.countError = /^\d+$/u.test(value.trim()) && count > 0 && count <= 0xffffffff ? undefined
					: localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.invalidCount' }, 'Enter a positive whole number.');
				if (this.countError) this.changes.fire();
				else void this.save({ keepCount: count });
			},
		}, {
			kind: 'boolean', id: 'confirm', enabled,
			label: localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.confirmDelete' }, 'Ask before deleting worktrees'),
			description: localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.confirmDeleteDescription' }, 'Show a confirmation for manual cleanup from this page.'),
			value: prefs?.confirmDelete ?? true, setValue: confirmDelete => { void this.save({ confirmDelete }); },
		}];
	}

	get keywords(): readonly string[] {
		return this.fields.flatMap(field => field.kind === 'status' ? [] : [field.label]);
	}

	setVisible(visible: boolean): void {
		const mounted = visible && this.domNode.isConnected;
		if (mounted === this.visible) return;
		this.visible = mounted;
		this.settings.setVisible(mounted);
		if (mounted) void this.refresh();
		else {
			this.request?.abort();
			this.request = undefined;
		}
	}

	private async refresh(): Promise<void> {
		if (!this.visible || this.request || this.busy) return;
		const request = this.request = new AbortController();
		this.updateControls();
		try {
			const snapshot = await this.storage.readWorktrees(request.signal);
			if (request.signal.aborted) return;
			this.snapshot = snapshot;
			this.renderWorktrees(snapshot);
		} catch {
			if (!request.signal.aborted) this.status.textContent = localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.loadFailed' }, 'Could not load worktrees. Try refreshing.');
		} finally {
			if (this.request === request) {
				this.request = undefined;
				this.updateControls();
			}
		}
	}

	private async save(update: Partial<WorktreePreferences>): Promise<void> {
		if (this.busy || this.request || !this.snapshot) return;
		const { preferences, revision } = this.snapshot;
		this.busy = true;
		this.updateControls();
		this.status.textContent = '';
		try {
			await this.storage.configureWorktrees({ ...preferences, ...update }, revision);
			if ('root' in update) this.draftRoot = undefined;
			if ('keepCount' in update) this.draftCount = undefined;
		} catch {
			if ('root' in update) this.rootError = localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.invalidRoot' }, 'Enter an absolute path. Clean up existing managed worktrees before changing their root.');
			if ('keepCount' in update) this.countError = localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.saveFailed' }, 'Could not save worktree settings.');
			this.status.textContent = localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.saveFailed' }, 'Could not save worktree settings.');
		} finally {
			this.busy = false;
			if (!this.isDisposed) {
				this.updateControls();
				await this.refresh();
			}
		}
	}

	private renderWorktrees(snapshot: ManagedWorktrees): void {
		const keys = new Set(this.selectedRows.filter(row => row.checkbox.checked).map(row => cleanupKey(row.target)));
		const document = this.domNode.ownerDocument;
		this.rows.clear();
		this.list.replaceChildren();
		this.selectedRows = snapshot.items.flatMap(({ title, path, cleanup, active }) => {
			const row = h(document, 'li', { className: 'ash-sessions-management-row' });
			const label = h(document, 'span', { className: 'ash-sessions-worktree-label' },
				h(document, 'span', {}, title || path),
				h(document, 'span', { className: 'ash-sessions-storage-details' }, path));
			this.list.append(row);
			if (!cleanup) {
				row.append(label, h(document, 'span', { className: 'ash-sessions-storage-details' }, active
					? localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.inUse' }, 'In use')
					: localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.kept' }, 'Kept')));
				return [];
			}
			const checkbox = this.rows.add(new Checkbox(row, {
				...defaultCheckboxStyles, content: label, checked: keys.has(cleanupKey(cleanup)),
				ariaLabel: localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.select' }, 'Select worktree {0} at {1}', title, path),
				onChange: () => this.updateControls(),
			}));
			return [{ target: cleanup, checkbox }];
		});
		if (!snapshot.items.length) {
			this.list.append(h(document, 'li', { className: 'ash-sessions-storage-details' },
				localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.empty' }, 'No worktrees')));
		}
	}

	private updateControls(): void {
		const blocked = this.busy || !!this.request;
		this.refreshButton.element.setAttribute('aria-disabled', String(blocked));
		this.cleanupButton.enabled = !blocked && this.selectedRows.some(({ checkbox }) => checkbox.checked);
		for (const { checkbox } of this.selectedRows) checkbox.enabled = !blocked;
		this.changes.fire();
	}

	private async cleanup(): Promise<void> {
		const selected = this.selectedRows.filter(row => row.checkbox.checked);
		if (this.busy || this.request || !selected.length || !this.snapshot) return;
		this.busy = true;
		this.updateControls();
		try {
			if (this.snapshot.preferences.confirmDelete) {
				using confirmation = new Dialog(this.domNode,
					localize({ bundle: 'ash.sessions', key: 'sessions.storage.confirmCleanup' }, 'Clean up selected worktrees?'), [
					localize({ bundle: 'ash.sessions', key: 'sessions.storage.confirmRemove' }, 'Clean up'),
					localize({ bundle: 'ash.sessions', key: 'sessions.storage.cancel' }, 'Cancel'),
				], createWorkbenchDialogOptions({
					type: 'warning', cancelId: 1, focusCancelButton: true,
					detail: localize({ bundle: 'ash.sessions', key: 'sessions.storage.cleanupDetail' }, 'Save open files in the selected worktrees first. Ash keeps the conversation history and skips worktrees with uncommitted changes or a changed detached HEAD. Files ignored by Git may be removed.'),
				}));
				if ((await confirmation.show()).button !== 0 || this.isDisposed || !this.visible) return;
			}
			this.refreshButton.element.focus();
			this.status.textContent = localize({ bundle: 'ash.sessions', key: 'sessions.storage.cleaning' }, 'Cleaning up selected worktrees…');
			let cleaned = 0;
			for (const { target, checkbox } of selected) {
				try {
					await this.storage.cleanWorktree(target);
					checkbox.checked = false;
					cleaned++;
				} catch {
					// A stale or dirty checkout does not prevent cleanup of the other selections.
				}
			}
			this.status.textContent = localize({ bundle: 'ash.sessions', key: 'sessions.storage.cleanupResult' }, 'Cleaned up {0} of {1} selected worktrees.', cleaned, selected.length);
		} finally {
			this.busy = false;
			if (!this.isDisposed) {
				this.updateControls();
				await this.refresh();
			}
		}
	}
}

function cleanupKey({ sessionId, threadId, path, revision }: WorktreeCleanupTarget): string {
	return JSON.stringify([sessionId, threadId, path, revision]);
}
