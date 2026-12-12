import { throwIfCancelled } from '../../../base/common/cancellation.js';
import { CancellationError } from '../../../base/common/errors.js';
import { Emitter } from '../../../base/common/event.js';
import { Disposable, DisposableStore, toDisposable } from '../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../base/common/themables.js';
import { generateUuid } from '../../../base/common/uuid.js';
import type { ConnectorChatRequest } from '../../../platform/connectors/common/connectorService.js';
import { IExtensionHostApi, type ExtensionClientSource, type ExtensionHostFleetSnapshot, type JsonValue } from '../../../platform/extensions/common/extensionHostApi.js';
import { IInstantiationService } from '../../../platform/instantiation/common/instantiation.js';
import { ChatSessionContentProvider, ChatSessionItemController } from '../../contrib/chat/browser/chatSessions/chatSession.js';
import { ChatSessionConnection } from '../../contrib/chat/browser/chatSessions/chatSessionConnection.js';
import { catalog, invalid, messages, parseChatSessionReply, record, text } from '../../contrib/chat/browser/chatSessions/chatSessionData.js';
import { IChatSessionsService, type ChatSessionRequest } from '../../contrib/chat/common/chatSessionsService.js';
import { IExtensionService, type ExtensionManifest } from '../../services/extensions/common/extensionService.js';

interface Binding {
	readonly identity: string;
	readonly source: ExtensionClientSource;
	readonly registrationId: string;
	readonly lifetime: DisposableStore;
	readonly signal: AbortSignal;
	readonly changed: Emitter<void>;
	readonly streams: Map<string, (delta: string) => void>;
	readonly connection?: ChatSessionConnection;
	readonly requests: Map<string, () => Promise<JsonValue>>;
}

/** A session source belongs to a specific declared extension, activation and registration. */
export class MainThreadChatSessions extends Disposable {
	private readonly bindings = new Map<string, Binding>();

	constructor(
		private readonly timeout: number,
		@IExtensionHostApi private readonly runtime: IExtensionHostApi,
		@IExtensionService private readonly extensions: IExtensionService,
		@IChatSessionsService private readonly sessions: IChatSessionsService,
		@IInstantiationService private readonly instantiation: IInstantiationService,
	) {
		super();
		this._register(toDisposable(() => this.clear()));
	}

	update(snapshot: ExtensionHostFleetSnapshot): void {
		const declarations = this.extensions.getExtensionPointContributions<ExtensionManifest['contributes']['chatSessions']>('chatSessions');
		const desired = new Map<string, { identity: string; install(): void; }>();
		const ids = new Set<string>();
		for (const owner of snapshot.extensions) {
			if (owner.lifecycle !== 'ready' || owner.incarnation === undefined) continue;
			const declaration = declarations.find(({ description }) => description.runtimeBinding
				? description.runtimeBinding.runtimeId === owner.id && description.runtimeBinding.packageDigest === owner.packageDigest
				: description.id === owner.id);
			if (!declaration) continue;
			const source = { extensionId: owner.id, incarnation: owner.incarnation, activationGeneration: owner.activationGeneration };
			for (const registration of owner.registrations) {
				if (registration.kind !== 'dataChannel' || registration.channelId !== 'chat.sessions.v1') continue;
				const { registrationId } = registration;
				const match = /^chat\.session\.[1-9]\d*\.([A-Za-z0-9._-]+)$/.exec(registrationId);
				const item = match && declaration.value.find(entry => entry.id === match[1]);
				if (!item) continue;
				// The backend attests local runtime IDs as publisher/package:contribution.
				// Never derive connector authority from package.json's publisher or display name.
				const packageId = declaration.description.sourceKind === 'plugin' && declaration.description.runtimeBinding
					? /^([a-z0-9-]+\/[a-z0-9-]+):[a-z0-9-]+$/.exec(owner.id)?.[1] : undefined;
				if (item.connector && !packageId) continue;
				const id = encodeURIComponent(declaration.description.id) + ':' + item.id;
				if (ids.has(id)) continue;
				ids.add(id);
				const key = JSON.stringify([owner.id, registrationId]);
				const identity = JSON.stringify([owner.packageDigest, source, id, item]);
				desired.set(key, {
					identity, install: () => {
						const lifetime = new DisposableStore();
						const controller = new AbortController();
						lifetime.add(toDisposable(() => controller.abort()));
						const binding: Binding = {
							identity, source, registrationId, lifetime, signal: controller.signal,
							changed: lifetime.add(new Emitter<void>()), streams: new Map(), requests: new Map(),
							connection: item.connector ? lifetime.add(this.instantiation.createInstance(ChatSessionConnection,
								item.connector, packageId + ':connector:' + item.connector, owner.packageDigest, undefined)) : undefined,
						};
						this.bindings.set(key, binding);
						try {
							const items = new ChatSessionItemController({
								id, title: item.displayName, icon: ThemeIcon.fromString(item.icon)!, connection: binding.connection,
							}, binding.changed.event, async signal => catalog(await this.invoke(binding, { action: 'list' }, signal)));
							const content = new ChatSessionContentProvider(
								async (sessionId, signal) => messages(await this.invoke(binding, { action: 'read', sessionId }, signal)),
								(request, append, signal) => this.respond(binding, request, append, signal),
							);
							lifetime.add(this.sessions.registerChatSessionContentProvider(items.chatSessionType, content));
							lifetime.add(this.sessions.registerChatSessionItemController(items.chatSessionType, items));
						} catch (error) {
							this.bindings.delete(key);
							lifetime.dispose();
							throw error;
						}
					}
				});
			}
		}
		// Retire old handles first. A re-registration can keep its public id.
		for (const [key, binding] of this.bindings) {
			if (desired.get(key)?.identity === binding.identity) continue;
			this.bindings.delete(key);
			binding.lifetime.dispose();
		}
		for (const [key, entry] of desired) if (!this.bindings.has(key)) entry.install();
	}

	handleEvent(payload: JsonValue, source: ExtensionClientSource): Promise<JsonValue> | undefined {
		const event = record(payload);
		const binding = this.bindings.get(JSON.stringify([source.extensionId, text(event.registrationId, 256)]));
		if (!binding || binding.source.incarnation !== source.incarnation || binding.source.activationGeneration !== source.activationGeneration) throw new CancellationError();
		if (event.method === 'chatSessionsChanged' && Object.keys(event).length === 2) {
			binding.changed.fire();
			return;
		}
		if (event.method === 'chatSessionRequest' && Object.keys(event).length === 3) {
			const requestId = text(event.requestId);
			const execute = binding.requests.get(requestId);
			if (!execute) throw new CancellationError();
			binding.requests.delete(requestId);
			return execute();
		}
		if (event.method !== 'chatSessionProgress' || Object.keys(event).length !== 4) throw invalid();
		const append = binding.streams.get(text(event.requestId));
		if (!append) throw new CancellationError();
		append(text(event.delta, 65536, true));
	}

	clear(): void {
		for (const binding of this.bindings.values()) binding.lifetime.dispose();
		this.bindings.clear();
	}

	private async invoke(binding: Binding, data: ConnectorChatRequest, signal: AbortSignal, streamId?: string): Promise<JsonValue> {
		const invocation = new AbortController();
		const caller = AbortSignal.any([binding.signal, signal, invocation.signal]);
		const connection = binding.connection?.bind(data, caller);
		const combined = connection?.signal ?? caller;
		throwIfCancelled(combined);
		const requestId = connection && generateUuid();
		if (connection && requestId) {
			binding.requests.set(requestId, async (): Promise<JsonValue> => {
				const result = await connection.execute();
				switch (data.action) {
					case 'list': {
						const { sessions, projects, models } = catalog(result);
						return {
							projects, models, sessions: sessions.map(item => ({
								id: item.id, title: item.title, ...(item.projectId && { projectId: item.projectId }),
								...(item.updatedAt !== undefined && { updatedAt: item.updatedAt }),
							}))
						};
					}
					case 'read': return messages(result).map(message => ({ ...message }));
					case 'respond': return parseChatSessionReply(result, data.sessionId);
				}
			});
		}
		try {
			const result = await this.runtime.invoke({
				...binding.source, registrationId: binding.registrationId, operation: 'receiveData',
				payload: {
					data: {
						...data, ...(streamId && { requestId: streamId }),
						...(connection && requestId && { connection: { id: connection.id, scope: connection.scope, requestId } }),
					}
				}, deadlineUnixMillis: Date.now() + this.timeout,
			}, combined);
			throwIfCancelled(combined);
			return result;
		} finally {
			if (requestId) binding.requests.delete(requestId);
			invocation.abort();
		}
	}

	private async respond(binding: Binding, request: ChatSessionRequest, append: (delta: string) => void, signal: AbortSignal): Promise<string> {
		const requestId = generateUuid();
		const scope = binding.connection?.scope.get();
		let size = 0;
		binding.streams.set(requestId, delta => {
			throwIfCancelled(signal);
			throwIfCancelled(binding.signal);
			if (scope !== binding.connection?.scope.get()) throw new CancellationError();
			size += delta.length;
			if (size > 1048576) throw invalid();
			append(delta);
		});
		try {
			const result = record(await this.invoke(binding, {
				action: 'respond', text: text(request.text, 1048576),
				...(request.sessionId && { sessionId: request.sessionId }),
				...(request.projectId && { projectId: request.projectId }),
				...(request.modelId && { modelId: request.modelId }),
			}, signal, requestId));
			const sessionId = text(result.sessionId);
			if (request.sessionId && request.sessionId !== sessionId) throw invalid();
			return sessionId;
		} finally {
			binding.streams.delete(requestId);
		}
	}
}
