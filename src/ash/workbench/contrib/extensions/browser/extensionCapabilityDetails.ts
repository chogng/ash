import { Event } from '../../../../base/common/event.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { observableValue } from '../../../../base/common/observable.js';
import { localize } from '../../../../nls.js';
import { IConnectorService } from '../../../../platform/connectors/common/connectorService.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { ExtensionUiTarget, IExtensionManagementService } from '../../../../platform/extensionManagement/common/extensionManagementService.js';
import { IMcpServerManagementService, McpOAuthClientRequiredError } from '../../../../platform/mcp/common/mcpServerManagementService.js';
import { IMcpServerStatusService } from '../../../../platform/mcp/common/mcpServerStatusService.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IPromptsService } from '../../chat/common/promptSyntax/service/promptsService.js';
import { ILanguageModelToolsService } from '../../chat/common/tools/languageModelToolsService.js';
import { ExtensionsCapabilityInput, ExtensionsInput, type ExtensionsCapabilityTarget } from '../common/extensionsInput.js';
import { extensionDetailRegistry, type ExtensionDetailAction, type ExtensionDetailContext, type ExtensionDetailEnablement, type ExtensionDetailProvider, type ExtensionDetailSection, type ExtensionDetails } from './extensionDetails.js';
import { configureMcpServer, describeConnectorState, describeMcpServerState, getSkillSummary, promptConnectorApiToken } from './extensionsActions.js';

type SkillTarget = Extract<ExtensionsCapabilityTarget, { kind: 'skill'; }>;
type ConnectorTarget = Extract<ExtensionsCapabilityTarget, { kind: 'connector'; }>;
type McpTarget = Extract<ExtensionsCapabilityTarget, { kind: 'mcp'; }>;

class SkillDetailsProvider implements ExtensionDetailProvider {
	public get onDidChange(): Event<unknown> { return this.prompts.onDidChangeSkills; }

	constructor(
		private readonly target: SkillTarget,
		@IPromptsService private readonly prompts: IPromptsService,
		@IEditorService private readonly editors: IEditorService,
	) { }

	public preview(): ExtensionDetails {
		return { title: this.target.name, icon: { glyph: Lxicon.skill }, facts: { identifier: this.target.name } };
	}

	public async resolve(context: ExtensionDetailContext): Promise<void> {
		const { name, source, sessionId } = this.target;
		const snapshot = await this.prompts.readSkillManagement(sessionId);
		if (!context.isCurrent()) { return; }
		const skill = snapshot.catalog.skills.find(skill => skill.id.source === source && skill.id.name === name);
		if (!skill) {
			context.update({ status: localize({ bundle: 'ash.extensions', key: 'skillMissing' }, 'This skill is no longer available. Refresh Skills.') });
			return;
		}
		const author = skill.metadata?.author;
		const compatibility = skill.compatible ? localize({ bundle: 'ash.extensions', key: 'skillCompatible' }, 'Compatible')
			: localize({ bundle: 'ash.extensions', key: 'skillCompatibilityUnknown' }, 'Compatibility unknown');
		const diagnostics = localize({ bundle: 'ash.extensions', key: 'detailDiagnostics' }, 'Diagnostics');
		context.update({
			description: getSkillSummary(skill), overview: skill.description,
			metadata: [
				author ? localize({ bundle: 'ash.extensions', key: 'detailDeveloper' }, 'Developer: {0}', author) : '',
				skill.metadata?.version ? localize({ bundle: 'ash.extensions', key: 'detailVersionValue' }, 'Version: {0}', skill.metadata.version) : '',
				skill.metadata?.['updated-at'] ? localize({ bundle: 'ash.extensions', key: 'detailUpdated' }, 'Updated: {0}', skill.metadata['updated-at']) : '',
			].filter(Boolean).join(' · '),
			facts: {
				label: localize({ bundle: 'ash.extensions', key: 'skillDetails' }, 'Skill details'),
				identifier: skill.id.name, developer: author ? { name: author } : undefined, version: skill.metadata?.version,
				updated: skill.metadata?.['updated-at'], source: skill.id.source === 'builtin:skill-source:ash-release'
					? localize({ bundle: 'ash.extensions', key: 'builtInFilter' }, 'Built-in') : skill.id.source,
				compatibility,
			},
			resources: [{ label: 'SKILL.md', open: () => this.editors.openEditor({ resource: skill.uri, label: `${name}/SKILL.md`, languageId: 'markdown', readOnly: true }, { pinned: true }) }],
			tabs: [{
				id: 'instructions', label: localize({ bundle: 'ash.extensions', key: 'detailInstructions' }, 'Instructions'),
				content: {
					kind: 'markdown', load: async token => {
						const prompt = await this.prompts.parseNew(skill.uri, token);
						return { markdown: prompt.body?.getContent() ?? '', source: { prompt } };
					}
				},
			}, {
				id: 'diagnostics', label: diagnostics, content: {
					kind: 'text', heading: diagnostics, text: [
						compatibility,
						localize({ bundle: 'ash.extensions', key: 'skillInvoke' }, 'Invoke enabled skills with ${0} in chat.', name),
						...(snapshot.diagnostics.length ? snapshot.diagnostics.map(entry => `${entry.source}${entry.subject ? ` / ${entry.subject}` : ''}: ${entry.message}`)
							: [localize({ bundle: 'ash.extensions', key: 'skillNoDiagnostics' }, 'No skill diagnostics.')]),
					].join('\n\n')
				},
			}],
			enablement: {
				label: localize({ bundle: 'ash.extensions', key: 'enableSkill' }, 'Enable skill'), checked: skill.enabled,
				change: checked => this.prompts.setSkillEnablement(skill.id, checked, snapshot.revision, sessionId),
			},
			status: '',
		});
	}
}

class ConnectorDetailsProvider implements ExtensionDetailProvider {
	public get onDidChange(): Event<unknown> { return Event.any(this.connectors.onDidChange, this.mcpManagement.onDidChange); }

	constructor(
		private readonly target: ConnectorTarget,
		@IDialogService private readonly dialogs: IDialogService,
		@IConnectorService private readonly connectors: IConnectorService,
		@IMcpServerManagementService private readonly mcpManagement: IMcpServerManagementService,
		@IMcpServerStatusService private readonly mcpStatus: IMcpServerStatusService,
	) { }

	public preview(): ExtensionDetails {
		return { title: this.target.connectorId, icon: { glyph: Lxicon.connectors }, facts: { identifier: this.target.connectorId } };
	}

	public async resolve(context: ExtensionDetailContext): Promise<void> {
		const catalog = await this.connectors.list();
		if (!context.isCurrent()) { return; }
		const connector = catalog.connectors.find(entry => entry.id === this.target.connectorId);
		if (!connector) {
			context.update({ status: localize({ bundle: 'ash.extensions', key: 'connectorMissing' }, 'This connection is no longer available. Refresh Connections.') });
			return;
		}
		const serverId = connector.mcpServerId ?? connector.mcpDeclarationId;
		const account = connector.state.status === 'connected' || connector.state.status === 'reauthorizationRequired' ? connector.state.account : undefined;
		const state = describeConnectorState(connector.state, connector.enabled);
		let featuresLabel = localize({ bundle: 'ash.extensions', key: 'connectionAccount' }, 'Service account');
		const sections: ExtensionDetailSection[] = [{
			label: featuresLabel, rows: [
				{ label: localize({ bundle: 'ash.extensions', key: 'connectorAccountId' }, 'Account ID'), value: account?.id ?? '' },
				{ label: localize({ bundle: 'ash.extensions', key: 'connectorAccountName' }, 'Account name'), value: account?.displayName ?? '' },
				{ label: localize({ bundle: 'ash.extensions', key: 'mcpState' }, 'Status'), value: state },
			],
		}];
		const content = [
			localize({ bundle: 'ash.extensions', key: 'connectorLifecycle' }, 'Connecting or disconnecting this service keeps its package installed. Skills are managed separately.'),
			connector.state.status === 'unavailable' ? connector.state.reason : '',
		];
		if (serverId) {
			const [result] = await Promise.allSettled([this.mcpStatus.isAvailable ? this.mcpStatus.read() : Promise.resolve(undefined)]);
			if (!context.isCurrent()) { return; }
			const snapshot = result.status === 'fulfilled' ? result.value : undefined;
			const server = snapshot?.servers.find(entry => entry.id === connector.mcpServerId);
			const mcpState = server ? describeMcpServerState(server.state) : snapshot
				? localize({ bundle: 'ash.extensions', key: 'mcpStatusNotReported' }, 'No runtime status reported')
				: localize({ bundle: 'ash.extensions', key: 'mcpStatusUnavailable' }, 'MCP server status is unavailable.');
			const diagnostic = result.status === 'rejected'
				? localize({ bundle: 'ash.extensions', key: 'mcpStatusReadFailed' }, 'Could not load MCP server status: {0}', String(result.reason))
				: server?.state.status === 'unavailable' ? server.state.reason : '';
			featuresLabel = localize({ bundle: 'ash.extensions', key: 'connectionMcpServer' }, 'MCP server');
			content.push(serverId, mcpState, diagnostic);
			sections.push({
				label: featuresLabel, rows: [
					{ label: localize({ bundle: 'ash.extensions', key: 'detailIdentifier' }, 'Identifier'), value: serverId },
					{ label: localize({ bundle: 'ash.extensions', key: 'mcpState' }, 'Status'), value: mcpState },
					{ label: localize({ bundle: 'ash.extensions', key: 'mcpDiagnostic' }, 'Diagnostic'), value: diagnostic },
					...(server ? [{ label: localize({ bundle: 'ash.extensions', key: 'mcpToolsHeading' }, 'Tools'), value: String(server.toolCount) }] : []),
				]
			});
		}
		const connectWithToken = async () => {
			const token = await promptConnectorApiToken(this.dialogs, connector.displayName);
			if (!token || !context.isCurrent()) { return false; }
			await this.connectors.connectApiToken(connector, catalog.generation, token);
		};
		const actions: ExtensionDetailAction[] = [];
		if (connector.canConnectOAuth) {
			actions.push({ label: localize({ bundle: 'ash.extensions', key: 'mcpSignIn' }, 'Sign in'), run: () => context.refreshAfter(() => this.connectors.connectOAuth(connector, catalog.generation)) });
		}
		if (connector.canConnectApiToken) {
			actions.push({ label: localize({ bundle: 'ash.extensions', key: 'connectorConnectToken' }, 'Connect with API token'), run: () => context.refreshAfter(connectWithToken) });
		}
		if (connector.canRefreshOAuth) {
			actions.push({ label: localize({ bundle: 'ash.extensions', key: 'refresh' }, 'Refresh'), run: () => context.refreshAfter(() => this.connectors.refreshOAuth(connector)) });
		}
		if (connector.canRevokeOAuth) {
			actions.push({ label: localize({ bundle: 'ash.extensions', key: 'mcpSignOut' }, 'Sign out'), run: () => context.refreshAfter(() => this.connectors.revokeOAuth(connector, catalog.generation)) });
		}
		const mcpServerId = connector.mcpServerId;
		if (mcpServerId) {
			actions.push({ label: localize({ bundle: 'ash.extensions', key: 'connectionMcpDetails' }, 'Open MCP server details'), run: () => context.open(new ExtensionsCapabilityInput({ kind: 'mcp', serverId: mcpServerId })) });
		}
		const overview = serverId ? localize({ bundle: 'ash.extensions', key: 'connectionAccountDescription' }, 'This connection uses a service account. Account authorization and the associated MCP server have separate statuses.') : undefined;
		context.update({
			title: connector.displayName, metadata: connector.id,
			description: context.target === ExtensionUiTarget.IDE ? [connector.description, overview].filter(Boolean).join('\n\n') : connector.description,
			overview,
			sections,
			status: state,
			tabs: [{ id: 'connection', label: featuresLabel, content: { kind: 'text', heading: featuresLabel, text: content.filter(Boolean).join('\n\n') } }],
			actions,
			enablement: {
				label: localize({ bundle: 'ash.extensions', key: 'connectService' }, 'Connect service'),
				checked: connector.enabled && (connector.state.status === 'connected' || connector.state.status === 'connecting'),
				enabled: connector.state.status === 'connected' || connector.canConnectOAuth || connector.canConnectApiToken,
				change: async checked => {
					if (connector.state.status === 'connected') { return this.connectors.setEnabled(connector, catalog.generation, checked); }
					if (connector.canConnectOAuth) { return this.connectors.connectOAuth(connector, catalog.generation); }
					return connectWithToken();
				},
			},
		});
	}
}

class McpDetailsProvider implements ExtensionDetailProvider {
	public get onDidChange(): Event<unknown> {
		return Event.any(this.mcpManagement.onDidChange, this.extensions.onDidChangeInstalled);
	}

	constructor(
		private readonly target: McpTarget,
		@IDialogService private readonly dialogs: IDialogService,
		@IExtensionManagementService private readonly extensions: IExtensionManagementService,
		@ILanguageModelToolsService private readonly languageModelTools: ILanguageModelToolsService,
		@IMcpServerManagementService private readonly mcpManagement: IMcpServerManagementService,
		@IMcpServerStatusService private readonly mcpStatus: IMcpServerStatusService,
	) { }

	public preview(): ExtensionDetails {
		return { title: this.target.serverId, icon: { glyph: Lxicon.connectors }, facts: { identifier: this.target.serverId } };
	}

	public async resolve(context: ExtensionDetailContext): Promise<void> {
		const target = this.target;
		const [installedResult, statusResult, catalogResult, configurationResult] = await Promise.allSettled([
			this.extensions.listInstalled(),
			this.mcpStatus.isAvailable ? this.mcpStatus.read() : Promise.resolve(undefined),
			this.languageModelTools.isAvailable ? this.languageModelTools.refresh().then(() => [...this.languageModelTools.getAllToolsIncludingDisabled()]) : Promise.resolve(undefined),
			this.mcpManagement.isAvailable ? this.mcpManagement.readConfiguration() : Promise.resolve(undefined),
		]);
		if (!context.isCurrent()) { return; }
		const installed = installedResult.status === 'fulfilled' ? installedResult.value : [];
		const installation = installed.find(entry => entry.installationId === target.installationId);
		const capability = installation?.capabilities.find(entry => entry.kind === 'mcp' && entry.reference.id === target.capabilityId);
		const snapshot = statusResult.status === 'fulfilled' ? statusResult.value : undefined;
		const server = snapshot?.servers.find(server => server.id === target.serverId);
		const configuration = configurationResult.status === 'fulfilled' ? configurationResult.value : undefined;
		const configuredServer = configuration?.servers.find(server => server.id === target.serverId);
		const statusLabel = server ? describeMcpServerState(server.state) : snapshot
			? localize({ bundle: 'ash.extensions', key: 'mcpStatusNotReported' }, 'No runtime status reported')
			: localize({ bundle: 'ash.extensions', key: 'mcpStatusUnavailable' }, 'MCP server status is unavailable.');
		const diagnostic = statusResult.status === 'rejected'
			? localize({ bundle: 'ash.extensions', key: 'mcpStatusReadFailed' }, 'Could not load MCP server status: {0}', String(statusResult.reason))
			: server?.state.status === 'unavailable' ? server.state.reason : '';
		const catalog = catalogResult.status === 'fulfilled' ? catalogResult.value : undefined;
		const tools = catalog?.filter(tool => tool.source === 'mcp' && tool.sourceDetails.includes(target.serverId)) ?? [];
		const toolsLabel = localize({ bundle: 'ash.extensions', key: 'mcpToolsHeading' }, 'Tools');
		const rows = [
			{ label: localize({ bundle: 'ash.extensions', key: 'mcpState' }, 'Status'), value: statusLabel },
			...(configuredServer?.enablement === 'disabled' ? [{
				label: localize({ bundle: 'ash.extensions', key: 'mcpSavedEnablement' }, 'Saved enablement'),
				value: localize({ bundle: 'ash.extensions', key: 'disabledState' }, 'Disabled'),
			}] : []),
			{ label: localize({ bundle: 'ash.extensions', key: 'mcpDiagnostic' }, 'Diagnostic'), value: diagnostic },
			{ label: localize({ bundle: 'ash.extensions', key: 'mcpOrigin' }, 'HTTP origin'), value: server?.httpOrigin ?? '' },
			{ label: localize({ bundle: 'ash.extensions', key: 'detailPackage' }, 'Package'), value: installation?.package.id ?? '' },
			{ label: localize({ bundle: 'ash.extensions', key: 'detailContract' }, 'Contract version'), value: capability?.contractVersion ?? '' },
			{ label: toolsLabel, value: server ? String(server.toolCount) : '' },
		];
		const actions: ExtensionDetailAction[] = [];
		const enableLabel = localize({ bundle: 'ash.extensions', key: 'enableMcpServer' }, 'Enable MCP server');
		let enablement: ExtensionDetailEnablement = { label: enableLabel, checked: !!server && server.state.status !== 'disabled', enabled: false };
		const action = (label: string, operation: () => Promise<unknown>, enabled = true) => {
			actions.push({ label, run: () => context.refreshAfter(operation), enabled });
		};
		if (configuredServer && configuration) {
			if (configuredServer.transport.type === 'streamableHttp' && this.mcpManagement.isOAuthAvailable) {
				let loginCancellation: AbortController | undefined;
				const cancelEnabled = observableValue('MCP sign-in active', false);
				const signIn = localize({ bundle: 'ash.extensions', key: 'mcpSignIn' }, 'Sign in');
				actions.push({
					label: localize({ bundle: 'ash.extensions', key: 'mcpCancelSignIn' }, 'Cancel sign-in'), enabled: cancelEnabled,
					allowWhileWorking: true, run: async () => { loginCancellation?.abort(); },
				});
				action(signIn, async () => {
					loginCancellation = new AbortController();
					cancelEnabled.set(true, undefined);
					context.showStatus(localize({ bundle: 'ash.extensions', key: 'mcpWaitingSignIn' }, 'Complete sign-in in your browser.'));
					try {
						const loginSignal = AbortSignal.any([context.signal, loginCancellation.signal]);
						try { await this.mcpManagement.login(configuredServer.id, {}, loginSignal); }
						catch (error) {
							if (!(error instanceof McpOAuthClientRequiredError) || loginSignal.aborted) { throw error; }
							const details = await this.dialogs.input({
								title: signIn, message: error.message,
								inputs: [
									{ placeholder: localize({ bundle: 'ash.extensions', key: 'mcpOAuthClientId' }, 'Registered OAuth client ID'), value: '' },
									{ placeholder: localize({ bundle: 'ash.extensions', key: 'mcpOAuthMetadataUrl' }, 'Client metadata URL (optional)'), value: '' },
								], primaryButton: signIn,
							});
							if (!details.confirmed || loginSignal.aborted) { return false; }
							await this.mcpManagement.login(configuredServer.id, { clientId: details.values?.[0]?.trim() || undefined, clientMetadataUrl: details.values?.[1]?.trim() || undefined }, loginSignal);
						}
					} finally {
						cancelEnabled.set(false, undefined);
						loginCancellation = undefined;
					}
				});
				action(localize({ bundle: 'ash.extensions', key: 'mcpSignOut' }, 'Sign out'), () => this.mcpManagement.logout(configuredServer.id));
			}
			action(localize({ bundle: 'ash.extensions', key: 'mcpEditServer' }, 'Edit MCP server'), async () => {
				const id = await configureMcpServer(this.mcpManagement, this.dialogs, configuration, configuredServer, context.signal);
				return id !== undefined;
			});
			const enabled = configuredServer.enablement === 'enabled';
			enablement = { label: enableLabel, checked: enabled, change: checked => this.mcpManagement.setEnablement(configuredServer.id, checked, configuration.revision) };
			action(localize({ bundle: 'ash.extensions', key: 'mcpConnect' }, 'Connect'), () => this.mcpManagement.connect(configuredServer.id), enabled);
			action(localize({ bundle: 'ash.extensions', key: 'mcpDisconnect' }, 'Disconnect'), () => this.mcpManagement.disconnect(configuredServer.id), enabled);
			action(localize({ bundle: 'ash.extensions', key: 'mcpRemoveServer' }, 'Remove MCP server'), async () => {
				const review = await this.dialogs.confirm({
					title: localize({ bundle: 'ash.extensions', key: 'mcpRemoveServer' }, 'Remove MCP server'),
					message: localize({ bundle: 'ash.extensions', key: 'mcpRemoveConfirmation' }, 'Remove {0} ({1}) from your configuration?', configuredServer.displayName, configuredServer.id),
					primaryButton: localize({ bundle: 'ash.extensions', key: 'mcpRemove' }, 'Remove'),
				});
				if (!review.confirmed || !context.isCurrent()) { return false; }
				await this.mcpManagement.remove(configuredServer.id, configuration.revision);
				return true;
			});
		}
		if (installation && capability) {
			const { id, version } = installation.package;
			actions.push({ label: localize({ bundle: 'ash.extensions', key: 'openPackage' }, 'Open package'), run: () => context.open(new ExtensionsInput({ id, version, displayName: id, description: '', packageType: 'plugin' }, installation.installationId)) });
		}
		actions.push({ label: localize({ bundle: 'ash.extensions', key: 'refresh' }, 'Refresh'), run: () => context.refreshAfter() });
		const title = configuredServer?.displayName || server?.displayName || capability?.id || target.serverId;
		const description = localize({ bundle: 'ash.extensions', key: 'detailMcpDescription' }, 'Tools provided by {0}.', title);
		const overview = localize({ bundle: 'ash.extensions', key: 'connectionServerDescription' }, 'This connection uses an MCP server. Its status and tools are shown here; an account is optional.');
		context.update({
			title, metadata: installation ? [installation.package.id, installation.package.version].join(' · ') : target.serverId,
			description: context.target === ExtensionUiTarget.IDE ? [description, overview].join('\n\n') : description, overview,
			facts: { identifier: target.serverId, version: installation?.package.version },
			sections: [{ label: localize({ bundle: 'ash.extensions', key: 'detailServer' }, 'Server'), rows }],
			status: [statusLabel, diagnostic,
				installedResult.status === 'rejected' ? localize({ bundle: 'ash.extensions', key: 'mcpPackagesReadFailed' }, 'Could not load installed packages: {0}', String(installedResult.reason)) : '',
				configurationResult.status === 'rejected' ? localize({ bundle: 'ash.extensions', key: 'mcpConfigurationReadFailed' }, 'Could not load MCP configuration: {0}', String(configurationResult.reason)) : '',
			].filter(Boolean).join(' · '),
			tabs: [{
				id: 'tools', label: toolsLabel, content: {
					kind: 'text', heading: toolsLabel, text: [
						...(capability ? [localize({ bundle: 'ash.extensions', key: 'mcpContract' }, 'Contract version: {0}', capability.contractVersion), localize({ bundle: 'ash.extensions', key: 'localExtensionPermissions' }, 'Requested permissions: {0}', capability.permissions.join(', '))] : []),
						catalogResult.status === 'rejected' ? localize({ bundle: 'ash.extensions', key: 'mcpToolsReadFailed' }, 'Could not load tool descriptions: {0}', String(catalogResult.reason)) : '',
						server?.toolCount === 0 ? localize({ bundle: 'ash.extensions', key: 'mcpNoTools' }, 'No tools are currently registered for this server.') : '',
						...tools.map(tool => `${tool.displayName}\n${tool.modelDescription}`),
					].filter(Boolean).join('\n\n')
				}
			}],
			actions, enablement,
		});
	}
}

export function registerExtensionCapabilityDetails(): void {
	extensionDetailRegistry.register(ExtensionsCapabilityInput, ({ target }, service) => {
		switch (target.kind) {
			case 'skill': return service.createInstance(SkillDetailsProvider, target);
			case 'connector': return service.createInstance(ConnectorDetailsProvider, target);
			case 'mcp': return service.createInstance(McpDetailsProvider, target);
		}
	});
}
