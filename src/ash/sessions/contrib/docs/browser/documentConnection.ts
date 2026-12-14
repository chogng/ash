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
import { saveArtifactSessionBinding, EXTERNAL_DOCUMENT_SCHEME, isDocumentToolList } from '../../../common/artifactSessionBinding.js';
import { SHOW_ASH_CHAT_COMMAND } from '../../../common/chatWorkspace.js';
import { AgentWindowModeContext } from '../../../common/contextkeys.js';

export const IDocumentConnection = createServiceIdentifier<DocumentConnection>('documentConnection');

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

interface Application extends Provider {
	readonly threads: Map<string, Promise<string | undefined>>;
	readonly targeted: boolean;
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
export class DocumentConnection extends Disposable {
	private readonly applications = new Map<string, Application>();
	private binding?: Binding;
	private connecting = false;
	private readonly lifetime = new AbortController();

	constructor(
		@IInstantiationService private readonly services: IInstantiationService,
		@IExtensionManagementService private readonly extensions: IExtensionManagementService,
		@IConnectorService private readonly connectors: IConnectorService,
	) {
		super();
		this._register(toDisposable(() => {
			this.lifetime.abort();
			for (const app of this.applications.values()) void this.disconnect(app);
			void this.releaseBinding();
		}));
		this._register(extensions.onDidChangeInstalled(() => {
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
					if (!present || !enabled) void this.disconnect(provider);
				}
			}, () => { for (const provider of current) void this.disconnect(provider); });
		}));
	}

	public application(provider: Provider): Provider | undefined {
		const current = this.applications.get(provider.serverId);
		return sameProvider(current, provider) ? current : undefined;
	}

	public document(provider: Provider): Provider | undefined {
		return sameProvider(this.binding?.provider, provider) ? this.binding?.provider : undefined;
	}

	public async connectApplication(provider: Provider, isCurrent: () => boolean): Promise<void> {
		// The v1 connect request pins a document. Only probe the application here.
		const info = await this.describe(provider);
		if (!isCurrent() || this.lifetime.signal.aborted) return;
		if (!info.available) throw new Error(localize({ bundle: 'ash.docs', key: 'appUnavailable' }, '{0} is unavailable.', info.name));
		this.applications.set(provider.serverId, { ...provider, targeted: info.targeted, threads: new Map() });
	}

	/** Authorize the ordinary local chat, without selecting a file or narrowing its tool catalog. */
	public async prepareChat(sessionId: string, threadId: string): Promise<void> {
		const key = JSON.stringify([sessionId, threadId]);
		for (const app of this.applications.values()) {
			if (!app.targeted) continue;
			let pending = app.threads.get(key);
			if (!pending) {
				// An unavailable optional plugin must not prevent sending an unrelated message.
				pending = this.bindApplication(app, sessionId, threadId).catch(() => undefined);
				app.threads.set(key, pending);
			}
			if (!await pending && app.threads.get(key) === pending) app.threads.delete(key);
		}
	}

	private async bindApplication(app: Application, sessionId: string, threadId: string): Promise<string | undefined> {
		return this.leased(app, async () => {
			if (this.application(app) !== app) return;
			const grant = await this.invoke(app, { action: 'connect' });
			if (!token(grant.id)) return;
			let bound = false;
			try {
				if (grant.kind !== 'application' || this.application(app) !== app) return;
				const reply = await this.invoke(app, { action: 'bind', id: grant.id, sessionId, threadId });
				if (reply.kind !== 'bound' || !isDocumentToolList(reply.tools)) return;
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
		return this.leased(provider, async () => {
			const reply = await this.invoke(provider, { action: 'describe' });
			if (reply.kind !== 'provider' || reply.version !== 1 || !label(reply.name) || typeof reply.available !== 'boolean') throw unavailable();
			return { name: reply.name, available: reply.available, targeted: reply.scope === 'application' };
		});
	}

	private async release(provider: Provider, id: string): Promise<void> {
		await this.invoke(provider, { action: 'disconnect', id }, AbortSignal.timeout(5000)).catch(() => undefined);
	}

	public async disconnect(provider: Provider): Promise<void> {
		const app = this.applications.get(provider.serverId);
		if (app === provider) {
			this.applications.delete(app.serverId);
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
		if (this.connecting || !isCurrent()) return;
		this.connecting = true;
		try {
			await this.leased(provider, async () => {
				if (!isCurrent()) return;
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
						creation: { kind: 'chat', catalogOnly: true, token: CancellationToken.None },
					});
					const sessionId = session.sessionId;
					await sessions.prepareThread(sessionId, threadId);
					if (!isCurrent()) return;
					const bound = await this.invoke(provider, { action: 'bind', id, sessionId, threadId });
					if (bound.kind !== 'bound' || !isDocumentToolList(bound.tools)) throw providerError(bound);
					if (!isCurrent()) return;
					const resource = URI.from({ scheme: EXTERNAL_DOCUMENT_SCHEME, path: '/' + generateUuid() });
					await saveArtifactSessionBinding(this.services.get(IStorageService), { resource, kind: 'docs', sessionId, threadId, documentTools: bound.tools });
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
		} finally { this.connecting = false; }
	}
}

export async function documentConnectorAction(accessor: ServicesAccessor, installation: ExtensionsInstalledPackage, connectorId: string) {
	if (installation.state !== 'installed') return undefined;
	const connector = installation.capabilities.find(item => item.kind === 'connector' && item.id === connectorId);
	if (!connector || connector.contractVersion !== '1' || connector.authenticationProvider !== null) return undefined;
	const context = accessor.get(IContextKeyService);
	const inChat = () => context.getValue(AgentWindowModeContext.key) === 'chat';
	if (!inChat() || !accessor.getOptional(INativeHostService)) return undefined;
	const connection = accessor.get(IDocumentConnection);
	const extensions = accessor.get(IExtensionManagementService);
	const { lease, spec } = await extensions.acquireCapability(connector.reference.id);
	let mcp;
	try {
		if (lease.installationId !== installation.installationId || lease.capability.id !== connector.reference.id || spec.kind !== 'connector') return undefined;
		mcp = installation.capabilities.find(item => item.kind === 'mcp' && item.reference.id === spec.mcp?.id);
		if (!mcp || mcp.contractVersion !== '1' || (connectorId !== 'document-provider' && mcp.id !== connectorId)) return undefined;
	} finally {
		await extensions.releaseCapability(lease.id);
	}
	const provider = { installation, connector: connector.reference.id, mcp: mcp.reference.id, serverId: getMarketplaceMcpServerId(installation.package.id, mcp.id) };
	const info = await connection.describe(provider).catch(() => undefined);
	const application = info?.name ?? installation.summary?.displayName ?? installation.package.id;
	const app = connection.application(provider);
	const separateSelection = installation.package.id === 'ash.docs@ash' && (mcp.id === 'word-live' || mcp.id === 'word');
	const connected = separateSelection ? app : connection.document(provider);
	return {
		status: connected ? 'connected' as const : info?.available ? 'disconnected' as const : 'unavailable' as const,
		name: application, serverId: provider.serverId,
		async run(isCurrent: () => boolean) {
			if (!isCurrent() || !inChat()) return;
			if (connected) return connection.disconnect(connected);
			if (!info?.available) return;
			if (separateSelection) return connection.connectApplication(provider, () => isCurrent() && inChat());
			await connection.useDocument(provider, application, () => isCurrent() && inChat());
		},
	};
}
