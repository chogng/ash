import { Event } from '../../../../../base/common/event.js';
import type { JsonValue } from '../../../../../base/common/jsonValue.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { IConnectorService, type ConnectorChatRequest } from '../../../../../platform/connectors/common/connectorService.js';
import { ExtensionUiTarget, IExtensionManagementService, type ExtensionsInstalledPackage } from '../../../../../platform/extensionManagement/common/extensionManagementService.js';
import { IPluginManagementService, type PluginPackageView } from '../../../../../platform/extensionManagement/common/pluginManagementService.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IChatSessionsService } from '../../common/chatSessionsService.js';
import { getMarketplaceConnectorId, getMarketplaceMcpServerId } from '../../../extensions/browser/extensionsActions.js';
import { getPackageIcon } from '../../../extensions/common/extensionsInput.js';
import { ChatSessionContentProvider, ChatSessionItemController } from './chatSession.js';
import { ChatSessionConnection } from './chatSessionConnection.js';
import { McpChatArchive } from './mcpChatArchive.js';
import { catalog, messages, parseChatSessionReply, text } from './chatSessionData.js';

const sessionCapability = 'chat-session';
const archiveId = 'chat-archive';

interface Registration {
	readonly installationId: string;
	readonly digest: string;
	readonly lifetime: DisposableStore;
}

interface Provider {
	readonly id: string;
	readonly installationId: string;
	readonly digest: string;
	readonly title: string;
	readonly iconSlug?: string;
	readonly serverId: string;
	readonly archive: boolean;
	readonly connectorId?: string;
}

function marketplace(entry: ExtensionsInstalledPackage): Provider[] {
	const { summary } = entry;
	if (entry.state !== 'installed' || summary?.packageType !== 'plugin'
		|| !summary.uiTargets?.includes(ExtensionUiTarget.Agents)) return [];
	const supports = (id: string) => entry.capabilities.some(item => item.kind === 'mcp' && item.id === id);
	const archive = !supports(sessionCapability);
	if (archive && !supports(archiveId)) return [];
	const capability = archive ? archiveId : sessionCapability;
	const connected = entry.capabilities.some(item => item.kind === 'connector' && item.id === capability);
	if (archive && connected) return [];
	const { id, digest } = entry.package;
	return [{
		id: 'marketplace:' + encodeURIComponent(id), title: summary.displayName,
		installationId: entry.installationId, digest, archive,
		serverId: getMarketplaceMcpServerId(id, capability),
		connectorId: connected ? getMarketplaceConnectorId(id, capability) : undefined,
	}];
}

function local(plugin: PluginPackageView): Provider[] {
	// The package authority controls activation and grants, including in a development window.
	if (!plugin.enabled || !plugin.granted || !plugin.effective || plugin.revoked
		|| !plugin.uiTargets?.includes(ExtensionUiTarget.Agents)) return [];
	const session = plugin.mcpServers?.find(server => server.id === sessionCapability);
	const server = session ?? plugin.mcpServers?.find(server => server.id === archiveId);
	// Never guess an account or downgrade a declared live service to an archive.
	if (!server || server.connectors.length !== (session ? 1 : 0)) return [];
	return [{
		id: 'plugin:' + encodeURIComponent(plugin.id), title: plugin.displayName, iconSlug: plugin.iconSlug,
		installationId: plugin.id, digest: plugin.digest, archive: !session,
		serverId: 'plugin:' + plugin.id + ':mcp:' + server.id,
		connectorId: session ? plugin.id + ':connector:' + server.connectors[0] : undefined,
	}];
}

/** Native sessions follow the effective package in each independent catalog. No package
 * code is imported into the workbench, including during local development. */
export class McpChatSessions extends Disposable {
	static readonly ID = 'sessions.mcpChatSessions';

	constructor(
		@IExtensionManagementService extensions: IExtensionManagementService,
		@IPluginManagementService plugins: IPluginManagementService,
		@IConnectorService private readonly connectors: IConnectorService,
		@IChatSessionsService private readonly sessions: IChatSessionsService,
		@IInstantiationService private readonly instantiation: IInstantiationService,
	) {
		super();
		this.observe(extensions.onDidChangeInstalled, async () => (await extensions.listInstalled()).flatMap(marketplace));
		this.observe(plugins.onDidChange, async () => (await plugins.list()).packages.flatMap(local));
	}

	private observe<T>(changed: Event<T>, read: () => Promise<Provider[]>): void {
		const active = new Map<string, Registration>();
		this._register(toDisposable(() => {
			for (const entry of active.values()) entry.lifetime.dispose();
			active.clear();
		}));
		let revision = 0;
		const refresh = async () => {
			const before = ++revision;
			const available = await read();
			if (this.isDisposed || revision !== before) return;
			const desired = new Map(available.map(provider => [provider.id, provider]));
			for (const [id, previous] of active) {
				const next = desired.get(id);
				if (next?.installationId === previous.installationId && next.digest === previous.digest) {
					desired.delete(id);
					continue;
				}
				active.delete(id);
				previous.lifetime.dispose();
			}
			for (const provider of desired.values()) {
				try { active.set(provider.id, this.register(provider)); }
				catch (error) { console.error('Could not register MCP chat provider', provider.id, error); }
			}
		};
		const update = () => { void refresh().catch(error => console.error('Chat session discovery failed', error)); };
		this._register(changed(update));
		update();
	}

	private register(entry: Provider): Registration {
		const { id, digest, serverId, connectorId } = entry;
		const registration = { id, title: text(entry.title, 128), icon: getPackageIcon(entry.iconSlug) ?? Lxicon.extensions };
		const lifetime = new DisposableStore();
		const controller = new AbortController();
		lifetime.add(toDisposable(() => controller.abort()));
		try {
			let items: ChatSessionItemController;
			let content: ChatSessionContentProvider;
			if (entry.archive) {
				const archive = lifetime.add(this.instantiation.createInstance(McpChatArchive, id, serverId, digest, controller.signal));
				items = new ChatSessionItemController({ ...registration, archive }, archive.onDidChange, signal => archive.list(signal));
				content = new ChatSessionContentProvider((sessionId, signal) => archive.read(sessionId, signal));
			} else {
				const connection = connectorId
					? lifetime.add(this.instantiation.createInstance(ChatSessionConnection, sessionCapability, connectorId, digest, serverId))
					: undefined;
				const invoke = async (request: ConnectorChatRequest, caller: AbortSignal): Promise<JsonValue> => {
					const signal = AbortSignal.any([caller, controller.signal]);
					signal.throwIfAborted();
					const result = connection
						? await connection.bind(request, signal).execute()
						: await this.connectors.requestChatSession({ serverId }, digest, request, signal);
					signal.throwIfAborted();
					return result;
				};
				items = new ChatSessionItemController({ ...registration, connection }, Event.None,
					async signal => catalog(await invoke({ action: 'list' }, signal)));
				content = new ChatSessionContentProvider(
					async (sessionId, signal) => messages(await invoke({ action: 'read', sessionId }, signal)),
					async (request, append, signal) => {
						const result = await invoke({ action: 'respond', ...request, text: text(request.text, 1048576) }, signal);
						const reply = parseChatSessionReply(result, request.sessionId);
						append(reply.text);
						return reply.sessionId;
					},
				);
			}
			lifetime.add(this.sessions.registerChatSessionContentProvider(items.chatSessionType, content));
			lifetime.add(this.sessions.registerChatSessionItemController(items.chatSessionType, items));
			return { installationId: entry.installationId, digest, lifetime };
		} catch (error) {
			lifetime.dispose();
			throw error;
		}
	}
}
