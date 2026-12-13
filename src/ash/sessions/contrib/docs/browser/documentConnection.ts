import { CancellationToken } from '../../../../base/common/cancellation.js';
import { validateJsonValue, type JsonValue } from '../../../../base/common/jsonValue.js';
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
import { saveArtifactSessionBinding, EXTERNAL_DOCUMENT_SCHEME } from '../../../common/artifactSessionBinding.js';
import { SHOW_ASH_CHAT_COMMAND } from '../../../common/chatWorkspace.js';
import { AgentWindowModeContext } from '../../../common/contextkeys.js';

export const DOCUMENT_PROVIDER_CAPABILITY = 'document-provider';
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
	readonly name: string;
	readonly resource: URI;
}

function unavailable(): Error {
	return new Error(localize({ bundle: 'ash.docs', key: 'providerUnavailable' }, 'The document is unavailable. Reconnect from the plugin.'));
}

function label(value: unknown): value is string {
	return typeof value === 'string' && value.trim().length > 0 && value.length <= 512 && !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(value);
}

function token(value: unknown): value is string {
	return typeof value === 'string' && /^[0-9a-f]{64}$/u.test(value);
}

interface ProviderOperation {
	readonly name: string;
	readonly description: string;
}

function readOperations(value: unknown): ProviderOperation[] {
	if (value === undefined) return [];
	if (!Array.isArray(value) || value.length > 32) throw unavailable();
	const seen = new Set<string>();
	return value.map(item => {
		if (!isRecord(item) || typeof item.name !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/u.test(item.name)
			|| seen.has(item.name) || !label(item.description)) throw unavailable();
		seen.add(item.name);
		return { name: item.name, description: item.description };
	});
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
			void this.disconnect();
		}));
		this._register(extensions.onDidChangeInstalled(() => {
			const current = this.binding;
			if (!current) return;
			void Promise.all([extensions.listInstalled(), extensions.listEditorExtensions()]).then(([installed, policy]) => {
				const { installationId, package: pkg } = current.provider.installation;
				const enabled = !policy.extensions.some(item => item.installationId === installationId && !item.enabled);
				const present = installed.some(item => item.state === 'installed'
					&& item.installationId === installationId && item.package.digest === pkg.digest
					&& item.capabilities.some(cap => cap.reference.id === current.provider.connector));
				if (this.binding === current && (!present || !enabled)) {
					void this.disconnect();
				}
			}, () => { if (this.binding === current) void this.disconnect(); });
		}));
	}

	public name(provider: Provider): string | undefined {
		return this.binding?.provider.connector === provider.connector ? this.binding.name : undefined;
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
			return { name: reply.name, available: reply.available };
		});
	}

	private async release(provider: Provider, id: string): Promise<void> {
		await this.invoke(provider, { action: 'disconnect', id }, AbortSignal.timeout(5000)).catch(() => undefined);
	}

	public async disconnect(): Promise<void> {
		const current = this.binding;
		this.binding = undefined;
		if (current) await this.release(current.provider, current.id);
	}

	public async connect(provider: Provider, application: string, isCurrent: () => boolean): Promise<void> {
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
					const resource = URI.from({ scheme: EXTERNAL_DOCUMENT_SCHEME, path: '/' + generateUuid() });
					await saveArtifactSessionBinding(this.services.get(IStorageService), { resource, kind: 'docs', sessionId, threadId });
					if (!isCurrent()) return;
					await this.disconnect();
					if (!isCurrent() || this.lifetime.signal.aborted) return;
					this.binding = { provider, id, name, resource };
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

	public async withDocument<T>(resource: URI, signal: AbortSignal, operation: (view: {
		content: string; instructions: string; revision: string;
		operations: readonly ProviderOperation[];
		details?: JsonValue;
		invoke(name: string, input: string): Promise<{ applied: true; saved: boolean; }>;
		apply(changes: readonly { start: number; end: number; text: string; }[]): Promise<{ applied: true; saved: boolean; }>;
	}) => Promise<T>): Promise<T> {
		const current = this.binding;
		if (!current || current.resource.toString() !== resource.toString()) throw unavailable();
		const { provider, id } = current;
		const request = async (input: DocumentProviderRequest) => {
			if (this.binding !== current) throw unavailable();
			signal.throwIfAborted();
			const response = await this.invoke(provider, input, AbortSignal.any([signal, this.lifetime.signal]));
			if (this.binding !== current) throw unavailable();
			if (response.kind === 'unavailable') await this.disconnect();
			if (response.kind === 'conflict') throw new Error(localize('sessions.artifacts.toolRevisionConflict', 'The bound artifact changed. Read it again before saving.'));
			if (response.kind === 'tooLarge') throw new Error(localize('sessions.artifacts.toolContentTooLarge', 'The artifact content exceeds the tool size limit.'));
			return response;
		};
		return this.leased(provider, async () => {
			let content = '', instructions = '', revision: string | undefined;
			let operations: ProviderOperation[] = [], details: JsonValue | undefined;
			for (let page = 0; ; page++) {
				if (page >= 32) throw unavailable();
				const response = await request({ action: 'read', id, offset: content.length, revision });
				if (response.kind !== 'text') throw providerError(response);
				if (!page) {
					operations = readOperations(response.operations);
					if (response.details !== undefined) {
						details = validateJsonValue(response.details, { maxDepth: 6, maxNodes: 4096, maxStringLength: 16384 });
						if (new TextEncoder().encode(JSON.stringify(details)).length > 49152) throw unavailable();
					}
				}
				if (typeof response.content !== 'string' || typeof response.more !== 'boolean' || !token(response.revision)
					|| (revision && revision !== response.revision) || !label(response.instructions)
					|| (response.more && !response.content) || content.length + response.content.length > 524288) throw unavailable();
				content += response.content;
				instructions = response.instructions;
				revision = response.revision;
				if (!response.more) break;
			}
			const snapshot = revision;
			const commit = async (input: DocumentProviderRequest) => {
				const result = await request(input);
				if (result.kind !== 'applied' || typeof result.saved !== 'boolean') throw providerError(result);
				return { applied: true as const, saved: result.saved };
			};
			return operation({
				content, instructions, revision: snapshot, operations, details,
				apply: changes => commit({ action: 'edit', id, changes, revision: snapshot }),
				invoke: async (name, encoded) => {
					if (!operations.some(item => item.name === name) || new TextEncoder().encode(encoded).length > 131072) throw unavailable();
					const input = validateJsonValue(JSON.parse(encoded), { maxDepth: 6, maxNodes: 4096, maxStringLength: 131072 });
					if (!isRecord(input)) throw unavailable();
					return commit({ action: 'apply', id, revision: snapshot, name, input });
				},
			});
		});
	}
}

export async function documentConnectorAction(accessor: ServicesAccessor, installation: ExtensionsInstalledPackage) {
	if (installation.state !== 'installed') return undefined;
	const connector = installation.capabilities.find(item => item.kind === 'connector' && item.id === DOCUMENT_PROVIDER_CAPABILITY);
	const mcp = installation.capabilities.find(item => item.kind === 'mcp' && item.id === DOCUMENT_PROVIDER_CAPABILITY);
	if (!connector || !mcp || connector.contractVersion !== '1' || mcp.contractVersion !== '1' || connector.authenticationProvider !== null) return undefined;
	const context = accessor.get(IContextKeyService);
	const inChat = () => context.getValue(AgentWindowModeContext.key) === 'chat';
	if (!inChat() || !accessor.getOptional(INativeHostService)) return undefined;
	const connection = accessor.get(IDocumentConnection);
	const provider = { installation, connector: connector.reference.id, mcp: mcp.reference.id, serverId: getMarketplaceMcpServerId(installation.package.id, DOCUMENT_PROVIDER_CAPABILITY) };
	const info = await connection.describe(provider).catch(() => undefined);
	const application = info?.name ?? installation.summary?.displayName ?? installation.package.id;
	const name = connection.name(provider);
	return {
		label: name ? localize({ bundle: 'ash.docs', key: 'providerDisconnect' }, 'Disconnect {0}', application)
			: localize({ bundle: 'ash.docs', key: 'providerConnect' }, 'Connect {0}…', application),
		status: name ? localize({ bundle: 'ash.docs', key: 'providerConnected' }, 'Connected to “{0}” in {1}.', name, application)
			: info?.available ? localize({ bundle: 'ash.docs', key: 'providerStatus' }, 'Ready to connect. Open a document in {0} to edit it in Chat.', application)
				: localize({ bundle: 'ash.docs', key: 'providerMissing' }, 'The local document provider is unavailable.'),
		available: !!name || !!info?.available,
		name: application, serverId: provider.serverId,
		async run(isCurrent: () => boolean) {
			if (!isCurrent() || !inChat()) return;
			if (name) { await connection.disconnect(); return; }
			if (info?.available) await connection.connect(provider, application, () => isCurrent() && inChat());
		},
	};
}
