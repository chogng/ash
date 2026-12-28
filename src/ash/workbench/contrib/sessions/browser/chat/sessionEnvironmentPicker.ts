import { Lxicon } from '../../../../../base/common/lxicons.js';
import { localize } from '../../../../../nls.js';
import { isSSHAgentHost, IRemoteAgentHostService, remoteAgentHostRoot, type RemoteAgentHostConnection } from '../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { IRemoteConnectionService, type RemoteConnectionDefinition } from '../../../../../platform/remote/common/remoteConnectionService.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID, type IAgentHostSessionsProvider } from '../../common/agentHostSessionsProvider.js';
import type { ISessionsProvider } from '../../common/sessionsProvider.js';
import { listSavedTunnelEndpoints, tunnelEnvironmentLabel } from '../tunnelAgentHostStorage.js';
import { trackChatInputPickerFocus } from '../../../chat/browser/widget/input/chatInputPickerActionItem.js';
import { ActionWidgetDropdown } from '../../../../../platform/actionWidget/browser/actionWidgetDropdown.js';
import { parseEnvFile } from '../../../../../base/common/envfile.js';
import { isSessionEnvironmentSelection } from '../../../../services/sessions/browser/sessionGridState.js';
import { IHostService } from '../../../../services/host/browser/host.js';
import { NewEnvironmentDialog } from './newEnvironmentDialog.js';
import { projectForFolder, readLocalProjects } from './sessionWorkspaceProjects.js';
import { ILayoutService } from '../../../../../platform/layout/browser/layoutService.js';
import { IDialogService, IFileDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { IWorkspacesService } from '../../../../../platform/workspaces/common/workspaces.js';
import { IAgentConnection } from '../../../../../platform/agentHost/common/agentService.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { extUriBiasedIgnorePathCase } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { buildAgentHostSessionWorkspace } from '../../common/agentHostSessionWorkspace.js';
import { selectionFromResource, type SessionExecutionTarget, type SessionWorkspaceSelection } from '../../../../services/sessions/common/workspaceSelection.js';
import { sessionWorkspaceUri, type SessionEnvironmentSelection, type ISessionComposerState } from '../../../../services/sessions/common/session.js';
import { IActionWidgetService } from '../../../../../platform/actionWidget/browser/actionWidget.js';
import { ActionListItemKind, type IActionListItem } from '../../../../../platform/actionWidget/browser/actionList.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IProjectService } from '../../../../../platform/projects/common/projectService.js';
import { isCancellationError } from '../../../../../base/common/errors.js';
import { addDisposableListener, h } from '../../../../../base/browser/dom.js';
import { appendDropdownIndicator } from '../../../../../base/browser/ui/dropdown/dropdown.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable, type IDisposable } from '../../../../../base/common/lifecycle.js';
import { AgentWindowModeContext } from '../../common/sessionContextKeys.js';
import { ISessionsProvidersService } from '../sessionsProvidersService.js';
import { ISessionsManagementService } from '../../common/sessionsManagement.js';
import { chatInputStateChanges } from '../../../chat/browser/widget/input/chatInput.js';
import type { IChatWidgetModel } from '../../../chat/browser/widget/chatWidget.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { DraftWorkspaceChanges } from './draftWorkspaceChanges.js';

export function isWSLEnvironmentProvider(provider: ISessionsProvider): boolean {
	const workspace = provider.currentWorkspace();
	return workspace.type === 'remote' && workspace.authority.startsWith('wsl+');
}

/** Resolves the hosts offered by the environment picker independently of the active draft. */
export class SessionEnvironmentCatalog {
	constructor(
		private readonly remoteHosts: IRemoteAgentHostService,
		private readonly connections: IRemoteConnectionService,
		private readonly storage: IStorageService,
	) { }

	load() {
		return {
			saved: this.remoteHosts.isAvailable && this.connections.available ? this.connections.list() : Promise.resolve([]),
			distros: this.remoteHosts.isAvailable ? this.remoteHosts.listWSLDistros().catch(() => []) : Promise.resolve([]),
		};
	}

	getHostGroups(providers: readonly ISessionsProvider[], saved: readonly RemoteConnectionDefinition[]) {
		const disconnected = saved.filter(target => !this.findSSHProvider(target, providers));
		const local = providers.find(provider => provider.id === LOCAL_AGENT_HOST_PROVIDER_ID);
		const wslProviders = providers.filter(isWSLEnvironmentProvider);
		const savedTunnels = this.remoteHosts.isAvailable ? listSavedTunnelEndpoints(this.storage) : [];
		const tunnelByAuthority = new Map(this.remoteHosts.connections.flatMap(({ connection, host }) =>
			!isSSHAgentHost(connection) && connection.type === 'tunnel' && host
				? [[host.directory.uri.authority, connection.endpoint] as const] : []));
		const tunnelForProvider = (provider: ISessionsProvider): string | undefined => {
			const workspace = provider.currentWorkspace();
			return workspace.type === 'remote' ? tunnelByAuthority.get(workspace.authority) : undefined;
		};
		const remote = providers.filter(provider => {
			if (provider === local || wslProviders.includes(provider)) return false;
			const endpoint = tunnelForProvider(provider);
			return !endpoint || !savedTunnels.includes(endpoint) || this.getRemoteConnection(provider) !== undefined;
		});
		const offlineTunnels = savedTunnels.filter(endpoint => !remote.some(provider => tunnelForProvider(provider) === endpoint));
		return { local, wslProviders, remote, disconnected, offlineTunnels };
	}

	findRemoteProvider(providers: readonly ISessionsProvider[], authority: string, root?: string): ISessionsProvider | undefined {
		return providers.find(provider => {
			const workspace = provider.currentWorkspace();
			return workspace.type === 'remote' && workspace.authority === authority && (root === undefined || workspace.root === root);
		});
	}

	findSSHProvider(target: RemoteConnectionDefinition, providers: readonly ISessionsProvider[]): ISessionsProvider | undefined {
		return providers.find(provider => {
			const workspace = provider.currentWorkspace();
			return workspace.type === 'ssh' && workspace.host === target.host && workspace.root === target.workspace;
		});
	}

	getRemoteConnection(provider: ISessionsProvider) {
		const workspace = provider.currentWorkspace();
		return this.remoteHosts.connections.find(({ connection, host }) => {
			if (!host || (workspace.type !== 'ssh' && workspace.type !== 'remote') || workspace.root !== connection.workspace) return false;
			return isSSHAgentHost(connection) ? workspace.type === 'ssh' && workspace.host === connection.host
				: workspace.type === 'remote' && workspace.authority === host.directory.uri.authority;
		});
	}

	getConnectionPresentation(provider: ISessionsProvider) {
		if (provider.id === LOCAL_AGENT_HOST_PROVIDER_ID) return;
		const connection = this.getRemoteConnection(provider);
		const state = connection?.state;
		if (state === 'restarting' || connection?.host?.api.appServer.recovery?.status === 'recovering') {
			return { label: localize({ bundle: 'ash.workbench', key: 'agentHosts.status.reconnecting' }, 'Reconnecting'), icon: Lxicon.progress };
		}
		if (state === 'crashed' || state === 'stopped' || provider.connectionStatus?.get() === 'disconnected') {
			return { label: localize('sessions.environment.disconnectedStatus', 'Disconnected'), icon: Lxicon.circle };
		}
		if (state === 'starting' || state === 'initializing' || provider.connectionStatus?.get() === 'connecting') {
			return { label: localize('sessions.environment.connectingStatus', 'Connecting'), icon: Lxicon.progress };
		}
		if (state === 'ready' || provider.connectionStatus?.get() === 'connected') {
			return { label: localize('sessions.environment.connectedStatus', 'Connected'), icon: Lxicon.remote };
		}
	}
}

export class SessionEnvironmentPicker extends Disposable {
	private readonly catalog: SessionEnvironmentCatalog;
	private readonly newEnvironment = this._register(new MutableDisposable<NewEnvironmentDialog>());
	private dropdown: ActionWidgetDropdown | undefined;
	private readonly connecting = this._register(new MutableDisposable());
	private readonly folderAuthorization = this._register(new MutableDisposable());
	private host: HTMLElement | undefined;
	private updateSetup: ((enabled: boolean) => void) | undefined;
	private rendered = false;
	private visible = true;

	constructor(
		private readonly model: IChatWidgetModel,
		private readonly persistDraft: () => Promise<void>,
		@ISessionsManagementService private readonly sessions: ISessionsManagementService,
		@ISessionsProvidersService private readonly providers: ISessionsProvidersService,
		@IActionWidgetService private readonly menus: IActionWidgetService,
		@ICommandService private readonly commands: ICommandService,
		@IRemoteAgentHostService private readonly remoteHosts: IRemoteAgentHostService,
		@IRemoteConnectionService private readonly connections: IRemoteConnectionService,
		@INotificationService private readonly notifications: INotificationService,
		@IStorageService private readonly storage: IStorageService,
		@ILayoutService private readonly layout: ILayoutService,
		@IFileDialogService private readonly fileDialogs: IFileDialogService,
		@IWorkspacesService private readonly workspaces: IWorkspacesService,
		@IAgentConnection private readonly localHost: IAgentConnection,
		@IProjectService private readonly projects: IProjectService,
		@IContextKeyService private readonly contextKeys: IContextKeyService,
		@IInstantiationService private readonly instantiation: IInstantiationService,
	) {
		super();
		this.catalog = new SessionEnvironmentCatalog(remoteHosts, connections, storage);
	}

	render(container: HTMLElement, setupContainer?: HTMLElement): IDisposable & { readonly element: HTMLElement; } {
		if (this.rendered || this.isDisposed) throw new Error('The environment picker can only be mounted once.');
		this.rendered = true;
		const lifetime = this._register(new DisposableStore());
		const element = this.host = h(container.ownerDocument, 'div', { className: 'ash-sessions-environment' });
		container.prepend(element);
		lifetime.add(toDisposable(() => {
			this.dropdown = undefined;
			this.host = undefined;
			this.updateSetup = undefined;
			this.connecting.clear();
			this.folderAuthorization.clear();
			this.newEnvironment.clear();
		}));
		const dropdown = this.dropdown = lifetime.add(new ActionWidgetDropdown(element, {
			label: '', ariaLabel: '',
			buttonOptions: { presentation: 'secondary', size: 'small', icon: undefined, title: localize('sessions.environment.tooltip', 'Environment') },
			onOpen: () => this.openPicker(),
			tabLeavesPopup: true,
			onError: error => {
				if (this.dropdown === dropdown && !isCancellationError(error)) this.notifications.error(error instanceof Error ? error : String(error));
			},
			listOptions: {
				className: 'ash-sessions-environment-menu ash-action-widget-accent-checks',
				menuIconPlacement: 'leading-with-trailing-check',
				showFilter: true,
				showRowTooltips: true,
				focusFilterOnOpen: true,
				filterPlaceholder: localize('sessions.environment.search', 'Search environments'),
				ariaLabel: localize('sessions.environment.menu', 'Run on'),
			},
		}, this.menus));
		dropdown.element.classList.add('ash-sessions-environment-picker');
		if (setupContainer) this.renderSetup(setupContainer, lifetime);
		lifetime.add(trackChatInputPickerFocus(element));
		lifetime.add(this.sessions.onDidChange(() => this.update()));
		lifetime.add(this.providers.onDidChangeProviders(() => { dropdown.hide(); this.update(); }));
		lifetime.add(this.remoteHosts.onDidChangeConnections(() => this.update(true)));
		lifetime.add(chatInputStateChanges(this.model)(() => this.update()));
		lifetime.add(toDisposable(() => element.remove()));
		this.update();
		return Object.assign(toDisposable(() => lifetime.dispose()), { element });
	}

	private renderSetup(container: HTMLElement, lifetime: DisposableStore): void {
		const document = container.ownerDocument;
		const trigger = h(document, 'button', {
			className: 'ash-sessions-environment-card-trigger',
			attributes: { type: 'button', 'aria-haspopup': 'dialog' },
		}, localize('sessions.environment.choose', 'Choose environment'));
		appendDropdownIndicator(trigger, { compactIndicator: true });
		container.append(trigger);
		lifetime.add(toDisposable(() => trigger.remove()));
		lifetime.add(addDisposableListener(trigger, 'click', () => {
			const draft = this.draft;
			if (!draft || !this.isCurrent(draft) || this.newEnvironment.value) return;
			trigger.focus();
			void this.showNewEnvironment(draft, this.catalog.load()).catch(error => {
				if (!this.isDisposed && !isCancellationError(error)) this.notifications.error(error instanceof Error ? error : String(error));
			});
		}));
		const changes = lifetime.add(this.instantiation.createInstance(DraftWorkspaceChanges, container, trigger));
		this.updateSetup = enabled => {
			trigger.disabled = !enabled;
			changes.update(enabled ? this.draft : undefined);
		};
	}

	private get draft() {
		return this.sessions.untitledSessions.find(draft => draft.untitledSessionId === this.model.untitledSessionId);
	}

	private label(id: string | undefined, name?: string): string {
		return id === LOCAL_AGENT_HOST_PROVIDER_ID
			? localize('sessions.environment.local', 'This Computer')
			: name ?? localize('sessions.environment.unavailable', 'Host unavailable');
	}

	setVisible(visible: boolean): void {
		this.visible = visible;
		if (!visible) {
			this.dropdown?.hide();
			this.connecting.clear();
			this.folderAuthorization.clear();
			this.newEnvironment.clear();
			this.dropdown?.element.removeAttribute('aria-busy');
		}
		this.update();
	}

	private update(keepOpen = false): void {
		const { dropdown, host } = this;
		if (!dropdown || !host) return;
		const draft = this.draft;
		const provider = draft?.providerId ? this.providers.getProvider(draft.providerId) : undefined;
		const name = draft?.environment?.name ?? this.label(draft?.providerId, provider?.label);
		const connection = provider && this.catalog.getRemoteConnection(provider);
		const status = provider && this.catalog.getConnectionPresentation(provider);
		const label = status && status.icon !== Lxicon.remote
			? localize('sessions.environment.labelWithStatus', '{0} ({1})', name, status.label) : name;
		host.hidden = !this.visible || !draft;
		const icon = draft?.providerId === LOCAL_AGENT_HOST_PROVIDER_ID ? Lxicon.local : status?.icon ?? Lxicon.remote;
		dropdown.setIcon(icon);
		dropdown.setLabel(label, { keepOpen });
		dropdown.element.setAttribute('aria-label', localize('sessions.environment.label', 'Run on: {0}', label));
		dropdown.setTitle(status?.icon === Lxicon.circle && connection
			? localize('sessions.environment.retrySelected', 'Select {0} again to reconnect.', name)
			: localize('sessions.environment.label', 'Run on: {0}', label));
		const enabled = this.visible && !!draft && !this.model.inputState.aiDisabled && this.model.inputState.phase !== 'submitting';
		dropdown.setEnabled(enabled);
		this.updateSetup?.(enabled);
	}

	public showPicker(): void {
		this.dropdown?.focus();
		this.openPicker();
	}

	private openPicker(): void {
		const draft = this.draft;
		const dropdown = this.dropdown;
		if (!draft || !dropdown || dropdown.element.disabled) { return; }
		let catalog: ReturnType<SessionEnvironmentCatalog['load']> | undefined;
		const loadCatalog = () => catalog ??= this.catalog.load();
		const openNewEnvironment = () => this.showNewEnvironment(draft, loadCatalog());
		dropdown.showItems({
			requireIdle: true,
			restoreFocusOnSelect: true,
			load: () => this.buildItems(draft, [], [], openNewEnvironment),
			refresh: async (token, publish) => {
				let saved: readonly RemoteConnectionDefinition[] = [];
				let distros: readonly string[] = [];
				const isOpen = () => !token.isCancellationRequested && this.isCurrent(draft);
				const update = () => {
					if (isOpen()) publish(this.buildItems(draft, saved, distros, openNewEnvironment));
				};
				const catalog = loadCatalog();
				await Promise.all([
					catalog.saved.then(targets => {
						saved = targets;
						update();
					}, error => {
						if (isOpen() && !isCancellationError(error)) {
							this.notifications.error(error instanceof Error ? error : String(error));
						}
					}),
					catalog.distros.then(names => {
						distros = names;
						update();
					}),
				]);
			},
			select: run => run(),
		});
	}

	private buildItems(
		draft: ISessionComposerState,
		saved: readonly RemoteConnectionDefinition[],
		distros: readonly string[],
		openNewEnvironment: () => Promise<void>,
	): readonly IActionListItem<() => Promise<unknown>>[] {
		const { local, wslProviders, remote, disconnected, offlineTunnels } = this.catalog.getHostGroups(this.providers.getProviders(), saved);
		const items: IActionListItem<() => Promise<unknown>>[] = [];
		const providerItem = (provider: ISessionsProvider): IActionListItem<() => Promise<void>> => ({
			kind: ActionListItemKind.Action,
			id: `provider:${provider.id}`,
			label: this.label(provider.id, provider.label),
			detail: provider.id === LOCAL_AGENT_HOST_PROVIDER_ID
				? localize('sessions.environment.localHelp', 'Run on this computer.')
				: localize('sessions.environment.remoteHostHelp', 'Run on {0}.', provider.label),
			group: { title: '', icon: provider.id === LOCAL_AGENT_HOST_PROVIDER_ID ? Lxicon.local : Lxicon.remote },
			checked: provider.id === draft.providerId && !draft.environment,
			badge: this.catalog.getConnectionPresentation(provider)?.label,
			disabled: provider.connectionStatus?.get() === 'disconnected' && !this.catalog.getRemoteConnection(provider),
			item: () => this.select(draft, provider),
		});
		if (local) items.push(providerItem(local));
		items.push(...wslProviders.map(providerItem));
		for (const distro of distros) {
			if (wslProviders.some(provider => provider.label === distro)) continue;
			items.push({
				kind: ActionListItemKind.Action, id: `wsl:${distro}`, label: localize('sessions.environment.wslDistro', 'WSL: {0}', distro), checked: false,
				detail: localize('sessions.environment.wslHelp', 'Connect to the {0} WSL distribution.', distro),
				group: { title: '', icon: Lxicon.remote },
				item: async () => {
					const target = await this.commands.executeCommand<RemoteAgentHostConnection | undefined>('sessions.action.connectWSLAgentHost', distro);
					if (!target || !this.isCurrent(draft)) return;
					const authority = remoteAgentHostRoot(target).authority;
					const provider = this.catalog.findRemoteProvider(this.providers.getProviders(), authority, target.workspace);
					if (provider) await this.select(draft, provider);
				},
			});
		}
		if (items.length > 0 && (this.remoteHosts.isAvailable || remote.length || disconnected.length || offlineTunnels.length)) {
			items.push({ kind: ActionListItemKind.Separator, label: '' });
		}
		items.push(...remote.map(providerItem), ...disconnected.map(target => ({
			kind: ActionListItemKind.Action,
			id: `ssh:${target.name}`,
			label: target.name,
			group: { title: '', icon: Lxicon.remote },
			badge: localize('sessions.environment.disconnectedStatus', 'Disconnected'),
			detail: localize('sessions.environment.sshHostHelp', 'Connect to the saved SSH host {0}.', target.host),
			checked: false,
			item: () => this.connect(draft, target),
		})));
		items.push(...offlineTunnels.map(endpoint => ({
			kind: ActionListItemKind.Action,
			label: tunnelEnvironmentLabel(endpoint),
			detail: localize('sessions.environment.tunnelHostHelp', 'Reconnect to this saved Ash Tunnel.'),
			group: { title: '', icon: Lxicon.remote },
			badge: localize('sessions.environment.disconnectedStatus', 'Disconnected'),
			checked: false,
			item: async () => {
				if (!this.isCurrent(draft)) return;
				const authority = await this.commands.executeCommand<string | undefined>('sessions.action.connectTunnelAgentHost', endpoint);
				if (!authority || !this.isCurrent(draft)) return;
				const provider = this.catalog.findRemoteProvider(this.providers.getProviders(), authority);
				if (!provider) throw new Error(localize('sessions.environment.connectionUnavailable', 'The connected host is unavailable for this session.'));
				await this.select(draft, provider);
			},
		})));
		for (const key of this.storage.keys(StorageScope.PROFILE, StorageTarget.MACHINE)) {
			if (!key.startsWith('sessions.environment.profile.')) continue;
			const saved = readEnvironment(this.storage.get(key, StorageScope.PROFILE));
			if (!saved) continue;
			const provider = this.providers.getProvider(saved.providerId);
			items.push({
				kind: ActionListItemKind.Action, id: key, label: saved.environment.name,
				detail: localize('sessions.environment.profileHelp', 'Use the saved environment settings.'),
				badge: provider && this.catalog.getConnectionPresentation(provider)?.label,
				disabled: !provider || provider.connectionStatus?.get() === 'disconnected' && !this.catalog.getRemoteConnection(provider),
				checked: draft.environment?.id === saved.environment.id && draft.providerId === saved.providerId,
				item: async () => { await this.applyEnvironment(draft, saved.providerId, saved.environment, { projectId: saved.projectId }); },
			});
		}
		if (this.remoteHosts.isAvailable) {
			const connect = async (transport: 'ssh' | 'tunnel') => {
				const saved = await this.commands.executeCommand<boolean>('sessions.action.newRemoteEnvironment', transport);
				if (saved && this.isCurrent(draft)) this.showPicker();
			};
			items.push({
				kind: ActionListItemKind.Action, id: 'remote', label: localize('sessions.environment.remote', 'Remote'),
				detail: localize('sessions.environment.remoteHelp', 'Choose how to connect to a remote host.'),
				group: { title: '', icon: Lxicon.remote },
				submenu: [
					{
						kind: ActionListItemKind.Action, label: localize('sessions.environment.ssh', 'SSH'),
						detail: localize('sessions.environment.sshHelp', 'Add an SSH connection using an OpenSSH host alias.'),
						disabled: !this.connections.available, item: () => connect('ssh'),
					},
					{
						kind: ActionListItemKind.Action, label: localize('sessions.environment.tunnel', 'Ash Tunnel'),
						detail: localize('sessions.environment.tunnelHelp', 'Connect using an authenticated Ash Tunnel URL.'),
						item: () => connect('tunnel'),
					},
				],
			});
		}
		items.push({
			kind: ActionListItemKind.Action, label: localize('sessions.environment.cloud', 'Cloud'),
			detail: localize('sessions.environment.cloudHelp', 'Cloud execution is unavailable.'),
			group: { title: '', icon: Lxicon.cloud }, disabled: true,
		}, { kind: ActionListItemKind.Separator, label: '' }, {
			kind: ActionListItemKind.Action, id: 'newEnvironment', label: localize('sessions.environment.newEnvironment', 'New Environment'),
			detail: localize('sessions.environment.newEnvironmentHelp', 'Save a reusable environment for this session.'),
			group: { title: '', icon: Lxicon.addLarge },
			item: openNewEnvironment,
		});
		return items;
	}

	private async applyEnvironment(
		draft: ISessionComposerState,
		providerId: string,
		environment: SessionEnvironmentSelection,
		options: { readonly projectFolder?: SessionExecutionTarget; readonly projectId?: string; readonly signal?: AbortSignal; } = {},
	): Promise<{ readonly projectId?: string; } | undefined> {
		const { signal } = options;
		const isCurrent = () => !signal?.aborted && this.isCurrent(draft);
		if (!isCurrent()) return;
		const provider = this.providers.getProvider(providerId) as IAgentHostSessionsProvider | undefined;
		if (!provider || !await this.ensureConnected(draft, provider) || !isCurrent()) return;
		const remembered = await this.resolveWorkspace(draft, provider, environment.id);
		const workspace = remembered?.workspace ?? environment.folders[0] ?? provider.currentWorkspace();
		const folders = [...environment.folders, ...workspaceTargets(workspace)];
		if (!isCurrent() || !await this.authorizeFolders(provider, folders, signal) || !isCurrent()) return;
		const projectFolder = options.projectFolder ?? (workspace.type === 'local' ? workspace : environment.folders[0]);
		let projectId: string | undefined;
		let projectResource: URI | undefined;
		if (providerId === LOCAL_AGENT_HOST_PROVIDER_ID && projectFolder?.type === 'local'
			&& this.contextKeys.getValue(AgentWindowModeContext.key) === 'code') {
			const resource = URI.file(projectFolder.root);
			const projects = await readLocalProjects(this.projects);
			if (!isCurrent()) return;
			projectId = remembered?.projectId ?? options.projectId ?? (draft.workspace.type === 'local'
				&& extUriBiasedIgnorePathCase.isEqual(URI.file(draft.workspace.root), resource) ? draft.projectId : undefined);
			const project = projectId ? projects.find(project => project.id === projectId && !project.archived)
				: await projectForFolder(this.projects, projects, resource);
			if (!project) {
				throw new Error(localize({ bundle: 'ash.sessions', key: 'sessions.project.unavailable' }, 'This project is unavailable. Choose another project.'));
			}
			projectId = project.id;
			projectResource = resource;
		}
		await this.persistDraft();
		if (!isCurrent() || this.providers.getProvider(providerId) !== provider || provider.connectionStatus?.get() === 'disconnected') return;
		this.sessions.setUntitledSessionWorkspace(draft.untitledSessionId, workspace, {
			providerId, environment, projectId, devContainer: remembered?.devContainer, branchName: remembered?.branchName,
		});
		if (projectResource) {
			void this.workspaces.addRecentlyOpened([{ folderUri: projectResource }]).catch(error => {
				if (!this.isDisposed && !isCancellationError(error)) this.notifications.error(error instanceof Error ? error : String(error));
			});
		}
		return { projectId };
	}

	private async authorizeFolders(provider: IAgentHostSessionsProvider, folders: readonly SessionExecutionTarget[], parentSignal?: AbortSignal): Promise<boolean> {
		if (!provider.authorizeWorkspace) return true;
		const controller = new AbortController();
		const signal = parentSignal ? AbortSignal.any([controller.signal, parentSignal]) : controller.signal;
		const operation = this.folderAuthorization.value = toDisposable(() => controller.abort());
		try {
			const authorized = new Set<string>();
			for (const target of folders) {
				const key = sessionWorkspaceUri(buildAgentHostSessionWorkspace(target)!).toString();
				if (authorized.has(key)) continue;
				if (!await provider.authorizeWorkspace(target, signal) || signal.aborted) return false;
				authorized.add(key);
			}
			return true;
		} finally {
			if (this.folderAuthorization.value === operation) this.folderAuthorization.clear();
		}
	}

	private async showNewEnvironment(draft: ISessionComposerState, catalog: ReturnType<SessionEnvironmentCatalog['load']>): Promise<void> {
		if (this.newEnvironment.value || !this.isCurrent(draft)) return;
		const sourceOf = (provider: ISessionsProvider) => {
			const workspace = provider.currentWorkspace();
			return { providerId: provider.id, source: workspace.type === 'current' || workspace.type === 'multiple' ? undefined : workspace };
		};
		const hosts: { id: string; label: string; group: 'local' | 'remote'; needsWorkspace?: boolean; resolve: (workspace: string) => Promise<ReturnType<typeof sourceOf> | undefined>; }[] = [];
		for (const provider of this.providers.getProviders()) {
			if (provider.connectionStatus?.get() === 'disconnected') continue;
			const isWSL = isWSLEnvironmentProvider(provider);
			hosts.push({
				id: provider.id,
				label: isWSL ? localize('sessions.environment.wslDistro', 'WSL: {0}', provider.label) : this.label(provider.id, provider.label),
				group: isWSL || provider.id === LOCAL_AGENT_HOST_PROVIDER_ID ? 'local' : 'remote',
				resolve: async () => this.providers.getProvider(provider.id) === provider ? sourceOf(provider) : undefined,
			});
		}
		const controller = new AbortController();
		const selected = Math.max(0, hosts.findIndex(host => host.id === draft.providerId));
		const workspace = draft.workspace;
		const initialFolders = hosts[selected]?.id !== draft.providerId || workspace.type === 'current' ? []
			: workspace.type === 'multiple' ? workspace.folders.map(folder => folder.target) : [workspace];
		const accepts = (candidate: SessionExecutionTarget, source?: SessionExecutionTarget) =>
			buildAgentHostSessionWorkspace(candidate)?.authorityId === (buildAgentHostSessionWorkspace(source)?.authorityId ?? 'local');
		const dialog = new NewEnvironmentDialog(this.layout.activeContainer, {
			hosts, selected, initialFolders,
			browse: async source => {
				const defaultUri = source && sessionWorkspaceUri(buildAgentHostSessionWorkspace(source)!);
				const resources = await this.fileDialogs.showOpenDialog({ canSelectFiles: false, canSelectFolders: true, canSelectMany: true, defaultUri });
				return (resources ?? []).map(selectionFromResource).filter(target => accepts(target, source));
			},
			recent: async source => (await this.workspaces.getRecentlyOpened()).workspaces.flatMap(entry => {
				if (!('folderUri' in entry)) return [];
				try {
					const target = selectionFromResource(entry.folderUri);
					return accepts(target, source) ? [target] : [];
				} catch { return []; }
			}),
			worktrees: async (providerId, target) => await this.providers.getProvider(providerId)?.getWorktrees?.(target, CancellationToken.None) ?? [],
			create: async (name, providerId, folders, variables) => {
				const key = 'sessions.environment.profile.' + generateUuid();
				const parsed = parseEnvFile(variables);
				const environment = {
					id: key, name, folders: folders.map(folder => folder.worktree ?? folder.target),
					hasVariables: 'variables' in parsed && Object.keys(parsed.variables).length > 0,
				};
				if (environment.hasVariables && 'variables' in parsed) {
					const session = this.localHost.session;
					if (!session.saveEnvironmentProfile) {
						throw new Error(localize('sessions.environment.variablesMissing', 'The saved environment variables are unavailable.'));
					}
					await session.saveEnvironmentProfile(key, parsed.variables);
				}
				const applied = await this.applyEnvironment(draft, providerId, environment, { projectFolder: folders[0]?.target, signal: controller.signal });
				if (applied) {
					// Project membership is independent of the Worktree execution folders.
					this.storage.store(key, JSON.stringify({ providerId, environment, projectId: applied.projectId }), StorageScope.PROFILE, StorageTarget.MACHINE);
				}
			},
		}, this.menus, this.instantiation.get(IDialogService), this.instantiation.getOptional(IHostService));
		this.newEnvironment.value = dialog;
		const canUpdate = () => this.newEnvironment.value === dialog && this.isCurrent(draft);
		void catalog.distros.then(distros => {
			if (!canUpdate()) return;
			for (const distro of distros) {
				const label = localize('sessions.environment.wslDistro', 'WSL: {0}', distro);
				if (this.providers.getProviders().some(provider => provider.label === distro && isWSLEnvironmentProvider(provider))) continue;
				dialog.appendHost({
					label, group: 'local', needsWorkspace: true,
					resolve: async workspace => {
						const { connection } = await this.remoteHosts.connect({ type: 'wsl', name: distro, distro, workspace }, controller.signal);
						if (!connection) return;
						const authority = remoteAgentHostRoot(connection).authority;
						const provider = this.catalog.findRemoteProvider(this.providers.getProviders(), authority, connection.workspace);
						return provider && sourceOf(provider);
					},
				});
			}
		});
		void catalog.saved.then(saved => {
			if (!canUpdate()) return;
			for (const target of saved) {
				if (this.catalog.findSSHProvider(target, this.providers.getProviders())) continue;
				dialog.appendHost({
					label: target.name, group: 'remote',
					resolve: async () => {
						await this.remoteHosts.connect(target, controller.signal);
						const provider = this.catalog.findSSHProvider(target, this.providers.getProviders());
						return provider && sourceOf(provider);
					},
				});
			}
		}, error => {
			if (canUpdate() && !isCancellationError(error)) {
				this.notifications.error(error instanceof Error ? error : String(error));
			}
		});
		try { await dialog.show(); }
		finally {
			controller.abort();
			if (this.newEnvironment.value === dialog) this.newEnvironment.clear();
		}
	}

	private isCurrent(draft: ISessionComposerState): boolean {
		const current = this.draft;
		return !this.isDisposed && this.dropdown?.element.disabled === false && current?.untitledSessionId === draft.untitledSessionId
			&& current.providerId === draft.providerId && current.environment === draft.environment
			&& current.workspace === draft.workspace && current.projectId === draft.projectId
			&& current.devContainer === draft.devContainer && current.branchName === draft.branchName;
	}

	private async ensureConnected(draft: ISessionComposerState, provider: ISessionsProvider): Promise<boolean> {
		if (!this.isCurrent(draft) || this.providers.getProvider(provider.id) !== provider) return false;
		const connection = this.catalog.getRemoteConnection(provider);
		if (connection && (connection.state === 'stopped' || connection.state === 'crashed' || connection.state === 'restarting'
			|| connection.host?.api.appServer.recovery?.status === 'recovering')) {
			await this.remoteHosts.reconnect(connection.id);
		}
		return this.isCurrent(draft) && this.providers.getProvider(provider.id) === provider && provider.connectionStatus?.get() !== 'disconnected';
	}

	private async select(draft: ISessionComposerState, provider: ISessionsProvider): Promise<void> {
		if (!await this.ensureConnected(draft, provider) || (provider.id === draft.providerId && !draft.environment)) return;
		const remembered = await this.resolveWorkspace(draft, provider);
		const workspace = remembered?.workspace ?? provider.currentWorkspace();
		if (!this.isCurrent(draft) || !await this.authorizeFolders(provider as IAgentHostSessionsProvider, workspaceTargets(workspace)) || !this.isCurrent(draft)) return;
		await this.persistDraft();
		if (!this.isCurrent(draft) || this.providers.getProvider(provider.id) !== provider || provider.connectionStatus?.get() === 'disconnected') return;
		this.sessions.setUntitledSessionWorkspace(draft.untitledSessionId, workspace, {
			providerId: provider.id, clearEnvironment: true, projectId: remembered?.projectId,
			devContainer: remembered?.devContainer, branchName: remembered?.branchName,
		});
	}

	private async resolveWorkspace(draft: ISessionComposerState, provider: ISessionsProvider, environmentId?: string) {
		const remembered = await this.sessions.resolveUntitledSessionWorkspace(draft.untitledSessionId, provider, environmentId);
		if (remembered?.projectId && this.contextKeys.getValue(AgentWindowModeContext.key) === 'code') {
			const projects = await readLocalProjects(this.projects);
			if (!projects.some(project => project.id === remembered.projectId && !project.archived)) return undefined;
		}
		return remembered;
	}

	private async connect(draft: ISessionComposerState, target: RemoteConnectionDefinition): Promise<void> {
		const dropdown = this.dropdown;
		if (!dropdown || !this.isCurrent(draft)) return;
		const controller = new AbortController();
		const pending = toDisposable(() => controller.abort());
		this.connecting.value = pending;
		dropdown.element.setAttribute('aria-busy', 'true');
		try {
			await this.remoteHosts.connect(target, controller.signal);
			if (controller.signal.aborted || !this.isCurrent(draft)) return;
			const provider = this.catalog.findSSHProvider(target, this.providers.getProviders());
			if (!provider) throw new Error(localize('sessions.environment.connectionUnavailable', 'The connected host is unavailable for this session.'));
			await this.select(draft, provider);
		} catch (error) {
			if (!controller.signal.aborted && !isCancellationError(error)) throw error;
		} finally {
			if (this.connecting.value === pending) {
				this.connecting.clear();
				this.dropdown?.element.removeAttribute('aria-busy');
			}
		}
	}

}

function workspaceTargets(workspace: SessionWorkspaceSelection): readonly SessionExecutionTarget[] {
	if (workspace.type === 'current') return [];
	return workspace.type === 'multiple' ? workspace.folders.map(folder => folder.target) : [workspace];
}

function readEnvironment(raw: string | undefined): { providerId: string; environment: SessionEnvironmentSelection; projectId?: string; } | undefined {
	if (!raw) return;
	try {
		const entry = JSON.parse(raw);
		if (typeof entry?.providerId !== 'string' || !isSessionEnvironmentSelection(entry.environment)) return;
		if (entry.projectId !== undefined && (typeof entry.projectId !== 'string' || !entry.projectId)) return;
		return { providerId: entry.providerId, environment: entry.environment, projectId: entry.projectId };
	} catch { return; }
}
