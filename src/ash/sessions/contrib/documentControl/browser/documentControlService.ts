import { encodeHex, VSBuffer } from '../../../../base/common/buffer.js';
import { Emitter, type Event } from '../../../../base/common/event.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { isRecord } from '../../../../base/common/types.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { getNLSLanguage, localize } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IConnectorService, type DocumentProviderRequest } from '../../../../platform/connectors/common/connectorService.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IExtensionManagementService, type ExtensionsInstalledPackage } from '../../../../platform/extensionManagement/common/extensionManagementService.js';
import { createServiceIdentifier, IInstantiationService, type ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { INativeHostService } from '../../../../workbench/common/services.js';
import { getMarketplaceMcpServerId } from '../../../../workbench/contrib/extensions/browser/extensionsActions.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { saveArtifactSessionBinding, EXTERNAL_DOCUMENT_SCHEME } from '../../../../workbench/contrib/sessions/common/artifactSessionBinding.js';
import { SHOW_ASH_CHAT_COMMAND } from '../../../../workbench/services/sessions/common/chatWorkspace.js';
import { AgentWindowModeContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';

export interface IDocumentControlService {
	readonly _serviceBrand: undefined;
	readonly onDidChange: Event<void>;
	listApplications(): Promise<readonly DocumentApplication[]>;
	prepareChat(sessionId: string, threadId: string): Promise<void>;
	application(provider: Provider): Provider | undefined;
	document(provider: Provider): Provider | undefined;
	describe(provider: Provider): Promise<{ name: string; available: boolean; targeted: boolean; }>;
	disconnect(provider: Provider): Promise<void>;
	connectApplication(provider: Provider, isCurrent: () => boolean): Promise<void>;
	useDocument(provider: Provider, application: string, isCurrent: () => boolean): Promise<void>;
}

export const IDocumentControlService = createServiceIdentifier<IDocumentControlService>('documentControlService');

interface Provider {
	readonly installation: ExtensionsInstalledPackage;
	readonly connector: string;
	readonly mcp: string;
	readonly serverId: string;
}

interface Binding {
	readonly provider: Provider;
	readonly id: string;
}

export interface DocumentApplication {
	readonly id: string;
	readonly name: string;
	readonly enabled: boolean;
	readonly busy: boolean;
	readonly revokeFailed: boolean;
	setEnabled(enabled: boolean, isCurrent: () => boolean): Promise<void>;
}

interface Application extends Provider {
	readonly grant: string;
	state: 'active' | 'revoking' | 'failed';
	readonly threads: Map<string, Promise<string | undefined>>;
}

// Only the host projects a reviewed desktop permission onto an installed MCP.
// A provider's self-reported scope alone cannot authorize ordinary chats.
function desktopApplication(provider: Provider): string | undefined {
	return provider.installation.capabilities.find(item => item.kind === 'mcp' && item.reference.id === provider.mcp)
		?.permissions.find(value => value.startsWith('desktop:'))?.slice('desktop:'.length);
}

function sameProvider(current: Provider | undefined, provider: Provider): boolean {
	return current?.serverId === provider.serverId && current.connector === provider.connector
		&& current.installation.installationId === provider.installation.installationId
		&& current.installation.package.digest === provider.installation.package.digest;
}

function unavailable(): Error {
	return new Error(localize({ bundle: 'ash.docs', key: 'providerUnavailable' }, 'The document is unavailable. Select a document again.'));
}

function label(value: unknown): value is string {
	return typeof value === 'string' && value.trim().length > 0 && value.length <= 512 && !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(value);
}

function token(value: unknown): value is string {
	return typeof value === 'string' && /^[0-9a-f]{64}$/u.test(value);
}

function providerError(reply: Record<string, unknown>): Error {
	if (isRecord(reply.message)) {
		const message = getNLSLanguage()?.startsWith('zh') ? reply.message['zh-CN'] : reply.message.en;
		if (label(message)) return new Error(message);
	}
	return unavailable();
}

/** Live handles never enter the workspace store, chat context or model input. */
export class DocumentControlService extends Disposable implements IDocumentControlService {
	declare readonly _serviceBrand: undefined;
	private readonly applications = new Map<string, Application>();
	private readonly changed = this._register(new Emitter<void>());
	readonly onDidChange = this.changed.event;
	private revision = 0;
	private binding?: Binding;
	private readonly connectingApplications = new Set<string>();
	private connectingDocument = false;
	private readonly lifetime = new AbortController();

	constructor(
		@IInstantiationService private readonly services: IInstantiationService,
		@IExtensionManagementService private readonly extensions: IExtensionManagementService,
		@IConnectorService private readonly connectors: IConnectorService,
	) {
		super();
		this._register(toDisposable(() => {
			this.lifetime.abort();
			for (const app of this.applications.values()) void this.disconnect(app, true);
			void this.releaseBinding();
		}));
		this._register(extensions.onDidChangeInstalled(() => {
			this.revision++;
			this.changed.fire();
			const current = new Set<Provider>(this.applications.values());
			if (this.binding) current.add(this.binding.provider);
			if (!current.size) return;
			void Promise.all([extensions.listInstalled(), extensions.listEditorExtensions()]).then(([installed, policy]) => {
				for (const provider of current) {
					const { installationId, package: pkg } = provider.installation;
					const enabled = !policy.extensions.some(item => item.installationId === installationId && !item.enabled);
					const present = installed.some(item => item.state === 'installed'
						&& item.installationId === installationId && item.package.digest === pkg.digest
						&& item.capabilities.some(cap => cap.reference.id === provider.connector));
					if (!present || !enabled) void this.disconnect(provider, true);
				}
			}, () => { for (const provider of current) void this.disconnect(provider, true); });
		}));
	}

	public application(provider: Provider): Application | undefined {
		const current = this.applications.get(provider.serverId);
		return sameProvider(current, provider) ? current : undefined;
	}

	public document(provider: Provider): Provider | undefined {
		return sameProvider(this.binding?.provider, provider) ? this.binding?.provider : undefined;
	}

	// A rebuilt backend may have the same installed packages but no longer own
	// this window's grant. This request is consumed entirely by the host.
	private async refreshAccess(app: Application): Promise<void> {
		if (app.state !== 'active') return;
		const result = await this.invoke(app, { action: 'checkAccess', id: app.grant }, AbortSignal.timeout(1500));
		if (result.kind !== 'access' || typeof result.enabled !== 'boolean') throw unavailable();
		if (!result.enabled && this.application(app) === app) {
			this.applications.delete(app.serverId);
			this.changed.fire();
		}
	}

	/** Read reviewed installation metadata only. Opening Settings never starts a plugin or probes the desktop. */
	public async listApplications(): Promise<readonly DocumentApplication[]> {
		if (!this.services.getOptional(INativeHostService)) return [];
		const revision = this.revision;
		const [installed, policy] = await Promise.all([
			this.extensions.listInstalled(), this.extensions.listEditorExtensions(),
			...Array.from(this.applications.values(), app => this.refreshAccess(app).catch(() => undefined)),
		]);
		const rows: DocumentApplication[] = [];
		for (const installation of installed) {
			if (installation.state !== 'installed' || policy.extensions.some(item => item.installationId === installation.installationId && !item.enabled)) continue;
			const connector = installation.capabilities.find(item => item.kind === 'connector' && item.id === 'document-provider');
			if (!connector || connector.contractVersion !== '1' || connector.authenticationProvider !== null) continue;
			for (const mcp of installation.capabilities) {
				if (mcp.kind !== 'mcp' || mcp.contractVersion !== '1') continue;
				const serverId = getMarketplaceMcpServerId(installation.package.id, mcp.id);
				const provider = { installation, connector: connector.reference.id, mcp: mcp.reference.id, serverId };
				const id = desktopApplication(provider);
				if (!id) continue;
				const current = this.application(provider);
				const title = installation.summary?.displayName;
				rows.push({
					id, name: label(title) ? title : id, enabled: !!current,
					busy: current?.state === 'revoking', revokeFailed: current?.state === 'failed',
					setEnabled: async (enabled, isCurrent) => {
						const valid = () => isCurrent() && revision === this.revision && current === this.application(provider);
						if (!valid()) return;
						if (enabled && !current) await this.connectApplication(provider, valid);
						if (!enabled && current) await this.disconnect(current);
					},
				});
			}
		}
		return rows;
	}

	public async connectApplication(provider: Provider, isCurrent: () => boolean): Promise<void> {
		if (this.connectingApplications.has(provider.serverId) || !isCurrent() || this.application(provider)) return;
		this.connectingApplications.add(provider.serverId);
		const revision = this.revision;
		const valid = () => isCurrent() && !this.lifetime.signal.aborted && this.revision === revision;
		try {
			const info = await this.describe(provider);
			const application = desktopApplication(provider);
			if (!valid()) return;
			if (!info.available || !info.targeted || !application) {
				throw new Error(localize({ bundle: 'ash.docs', key: 'appUnavailable' }, '{0} is unavailable.', info.name));
			}
			const { confirmed } = await this.services.get(IDialogService).confirm({
				custom: true,
				message: localize({ bundle: 'ash.docs', key: 'applicationConsent' }, 'Allow local chats to access {0}?', application),
				detail: localize({ bundle: 'ash.docs', key: 'applicationConsentDetail' }, 'Until disconnected, local chats in this window can read and edit named documents in {0}, including unsaved changes. Document content may be sent to the selected model.', application),
				primaryButton: localize({ bundle: 'ash.docs', key: 'providerConfirm' }, 'Connect'),
			});
			if (!confirmed || !valid()) return;
			await this.leased(provider, async () => {
				if (!valid()) return;
				const grant = encodeHex(VSBuffer.wrap(crypto.getRandomValues(new Uint8Array(32))));
				const reply = await this.invoke(provider, { action: 'authorize', application, id: grant });
				if (reply.kind !== 'authorized') throw unavailable();
				const app: Application = { ...provider, grant, state: 'active', threads: new Map() };
				const accepted = valid();
				this.applications.set(provider.serverId, app);
				if (!accepted) await this.disconnect(app, true);
				else this.changed.fire();
			});
		} finally { this.connectingApplications.delete(provider.serverId); }
	}

	/** Authorize the ordinary local chat, without selecting a file or narrowing its tool catalog. */
	public async prepareChat(sessionId: string, threadId: string): Promise<void> {
		const key = JSON.stringify([sessionId, threadId]);
		await Promise.all(Array.from(this.applications.values(), async app => {
			if (app.state !== 'active') return;
			let pending = app.threads.get(key);
			if (!pending) {
				// An unavailable optional plugin must not prevent sending an unrelated message.
				pending = this.bindApplication(app, sessionId, threadId).catch(async () => {
					await this.refreshAccess(app).catch(() => undefined);
					return undefined;
				});
				app.threads.set(key, pending);
			}
			if (!await pending && app.threads.get(key) === pending) app.threads.delete(key);
		}));
	}

	private async bindApplication(app: Application, sessionId: string, threadId: string): Promise<string | undefined> {
		return this.leased(app, async () => {
			if (app.state !== 'active' || this.application(app) !== app) return;
			const grant = await this.invoke(app, { action: 'connect' });
			if (!token(grant.id)) return;
			let bound = false;
			try {
				if (grant.kind !== 'application' || app.state !== 'active' || this.application(app) !== app) return;
				const reply = await this.invoke(app, { action: 'bind', id: grant.id, grant: app.grant, sessionId, threadId });
				if (reply.kind !== 'bound' || app.state !== 'active' || this.application(app) !== app) return;
				bound = true;
				return grant.id;
			} finally {
				if (!bound) await this.release(app, grant.id);
			}
		});
	}

	private async invoke(provider: Provider, request: DocumentProviderRequest, signal: AbortSignal = this.lifetime.signal) {
		const reply = await this.connectors.requestChatSession({ serverId: provider.serverId }, provider.installation.package.digest, request, signal);
		if (!isRecord(reply) || typeof reply.kind !== 'string') throw unavailable();
		return reply;
	}

	private async leased<T>(provider: Provider, operation: () => Promise<T>): Promise<T> {
		const { lease, spec } = await this.extensions.acquireCapability(provider.connector);
		try {
			if (lease.installationId !== provider.installation.installationId || lease.capability.id !== provider.connector
				|| spec.kind !== 'connector' || spec.contractVersion !== '1' || spec.authenticationProvider !== null
				|| spec.mcp?.id !== provider.mcp) throw unavailable();
			return await operation();
		} finally {
			await this.extensions.releaseCapability(lease.id);
		}
	}

	public async describe(provider: Provider) {
		const active = this.application(provider);
		if (active) await this.refreshAccess(active);
		return this.leased(provider, async () => {
			const reply = await this.invoke(provider, { action: 'describe' });
			if (reply.kind !== 'provider' || reply.version !== 1 || !label(reply.name) || typeof reply.available !== 'boolean') throw unavailable();
			return { name: reply.name, available: reply.available, targeted: reply.scope === 'application' };
		});
	}

	private async release(provider: Provider, id: string): Promise<void> {
		await this.invoke(provider, { action: 'disconnect', id }, AbortSignal.timeout(5000)).catch(() => undefined);
	}

	public async disconnect(provider: Provider, retired = false): Promise<void> {
		const app = this.applications.get(provider.serverId);
		if (app === provider && app.state !== 'revoking') {
			app.state = 'revoking';
			this.changed.fire();
			try {
				const result = await this.invoke(app, { action: 'revoke', id: app.grant }, AbortSignal.timeout(5000));
				if (result.kind !== 'revoked') throw unavailable();
			} catch {
				// Never show a successful revocation without the host's acknowledgment.
				if (!retired) {
					app.state = 'failed';
					this.changed.fire();
					throw unavailable();
				}
			}
			if (this.applications.get(app.serverId) === app) this.applications.delete(app.serverId);
			this.changed.fire();
			await Promise.all([...app.threads.values()].map(async pending => {
				const id = await pending;
				if (id) await this.release(app, id);
			}));
		}
		if (this.binding?.provider === provider) await this.releaseBinding();
	}

	private async releaseBinding(): Promise<void> {
		const current = this.binding;
		this.binding = undefined;
		if (current) await this.release(current.provider, current.id);
	}

	public async useDocument(provider: Provider, application: string, isCurrent: () => boolean): Promise<void> {
		if (this.connectingDocument || !isCurrent()) return;
		this.connectingDocument = true;
		try {
			await this.leased(provider, async () => {
				if (!isCurrent()) return;
				if (desktopApplication(provider)) throw unavailable();
				const document = await this.invoke(provider, { action: 'connect' });
				if (document.kind !== 'document' || !token(document.id)) throw providerError(document);
				const { id, name } = document;
				try {
					if (!label(name)) throw unavailable();
					if (!isCurrent()) return;
					const { confirmed } = await this.services.get(IDialogService).confirm({
						custom: true,
						message: localize({ bundle: 'ash.docs', key: 'providerConsent' }, 'Connect to “{0}” in {1}?', name, application),
						detail: localize({ bundle: 'ash.docs', key: 'providerConsentDetail' }, 'This chat can read and edit the document in the app, including unsaved changes. Document content may be shared with the selected model. Connecting replaces the current document connection in this window.'),
						primaryButton: localize({ bundle: 'ash.docs', key: 'providerConfirm' }, 'Connect'),
					});
					if (!confirmed || !isCurrent()) return;
					const sessions = this.services.get(ISessionsManagementService);
					const { session, threadId } = await sessions.startNewSession(name, {
						workspace: { type: 'current' }, providerId: LOCAL_AGENT_HOST_PROVIDER_ID,
						creation: { windowMode: 'chat', catalogOnly: true, token: CancellationToken.None },
					});
					const sessionId = session.sessionId;
					await sessions.prepareThread(sessionId, threadId);
					if (!isCurrent()) return;
					const bound = await this.invoke(provider, { action: 'bind', id, sessionId, threadId });
					if (bound.kind !== 'bound' || typeof bound.bindingId !== 'string' || !/^[a-f0-9]{32}$/u.test(bound.bindingId)) throw providerError(bound);
					if (!isCurrent()) return;
					const resource = URI.from({ scheme: EXTERNAL_DOCUMENT_SCHEME, path: '/' + generateUuid() });
					await saveArtifactSessionBinding(this.services.get(IStorageService), { resource, kind: 'docs', sessionId, threadId, bindingId: bound.bindingId });
					if (!isCurrent()) return;
					await this.releaseBinding();
					if (!isCurrent() || this.lifetime.signal.aborted) return;
					this.binding = { provider, id };
					this.services.get(ISessionsService).selectChatThread(sessionId, threadId);
					await this.services.get(ICommandService).executeCommand(SHOW_ASH_CHAT_COMMAND);
				} catch (error) {
					if (this.binding?.id === id) this.binding = undefined;
					throw error;
				} finally {
					if (this.binding?.id !== id) await this.release(provider, id);
				}
			});
		} finally { this.connectingDocument = false; }
	}
}

export async function documentConnectorAction(accessor: ServicesAccessor, installation: ExtensionsInstalledPackage, connectorId: string) {
	if (installation.state !== 'installed' || connectorId !== 'document-provider') return undefined;
	const connector = installation.capabilities.find(item => item.kind === 'connector' && item.id === connectorId);
	if (!connector || connector.contractVersion !== '1' || connector.authenticationProvider !== null) return undefined;
	const context = accessor.get(IContextKeyService);
	const inChat = () => context.getValue(AgentWindowModeContext.key) === 'chat';
	if (!inChat() || !accessor.getOptional(INativeHostService)) return undefined;
	const connection = accessor.get(IDocumentControlService);
	const extensions = accessor.get(IExtensionManagementService);
	const { lease, spec } = await extensions.acquireCapability(connector.reference.id);
	let mcp;
	try {
		if (lease.installationId !== installation.installationId || lease.capability.id !== connector.reference.id || spec.kind !== 'connector') return undefined;
		mcp = installation.capabilities.find(item => item.kind === 'mcp' && item.reference.id === spec.mcp?.id);
		if (!mcp || mcp.contractVersion !== '1') return undefined;
	} finally {
		await extensions.releaseCapability(lease.id);
	}
	const provider = { installation, connector: connector.reference.id, mcp: mcp.reference.id, serverId: getMarketplaceMcpServerId(installation.package.id, mcp.id) };
	const info = await connection.describe(provider).catch(() => undefined);
	const desktop = desktopApplication(provider);
	const application = desktop ?? info?.name ?? installation.summary?.displayName ?? installation.package.id;
	const connected = connection.application(provider) ?? connection.document(provider);
	const available = info?.available && info.targeted === !!desktop;
	const name = desktop && !info?.targeted
		? localize({ bundle: 'ash.docs', key: 'desktopUpgrade' }, '{0} unavailable. Check for plugin updates.', desktop)
		: application;
	return {
		status: connected ? 'connected' as const : available ? 'disconnected' as const : 'unavailable' as const,
		name, serverId: provider.serverId,
		async run(isCurrent: () => boolean) {
			if (!isCurrent() || !inChat()) return;
			if (connected) return connection.disconnect(connected);
			if (!available) return;
			if (info.targeted) return connection.connectApplication(provider, () => isCurrent() && inChat());
			await connection.useDocument(provider, application, () => isCurrent() && inChat());
		},
	};
}
