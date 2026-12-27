import { IndexedDB } from '../../../../../base/browser/indexedDB.js';
import { decodeBase64Strict, encodeBase64, VSBuffer } from '../../../../../base/common/buffer.js';
import { Emitter } from '../../../../../base/common/event.js';
import { validateJsonValue, type JsonValue } from '../../../../../base/common/jsonValue.js';
import { Disposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { IConnectorService, type ChatArchiveRequest } from '../../../../../platform/connectors/common/connectorService.js';
import type { ChatArchiveFile, ChatSessionMessage, IChatSessionArchive } from '../../common/chatSessionsService.js';
import { IUserDataProfileService } from '../../../../services/userDataProfile/common/userDataProfile.js';
import { catalog, invalid, messages, record, text, type ChatSessionData } from './chatSessionData.js';

const storeName = 'conversations';
const catalogKey = '';
const maxBytes = 64 * 1024 * 1024;
const pageSize = 128 * 1024;

function parse(value: unknown): JsonValue {
	return validateJsonValue(value, { maxDepth: 6, maxCollectionSize: 4096, maxNodes: 1048576, maxStringLength: 1048576 });
}

function homepage(value: JsonValue): URL {
	const description = record(value);
	const target = text(description.homepage, 2048);
	const url = URL.parse(target);
	if (description.version !== 1 || !url || url.protocol !== 'https:' || url.origin + '/' !== target
		|| !/^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}$/u.test(url.hostname) || url.port) throw invalid();
	return url;
}

function conversationPath(value: JsonValue | undefined): string | undefined {
	if (value === undefined) return undefined;
	const path = text(value, 2048);
	if (!/^\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/u.test(path)) throw invalid();
	return path;
}

interface Transcript {
	readonly path?: string;
	readonly messages: readonly ChatSessionMessage[];
}

/** The plugin only converts files. Ash stores one local snapshot per profile and package,
 * so reopening a conversation never sends its contents back to the package. */
export class McpChatArchive extends Disposable implements IChatSessionArchive {
	private readonly changed = this._register(new Emitter<void>());
	readonly onDidChange = this.changed.event;
	private database?: Promise<IndexedDB>;
	private readonly name: string;
	private readonly channel?: BroadcastChannel;
	private importing = false;

	constructor(
		packageId: string,
		private readonly serverId: string,
		private readonly digest: string,
		private readonly lifetime: AbortSignal,
		@IConnectorService private readonly connectors: IConnectorService,
		@IUserDataProfileService profiles: IUserDataProfileService,
	) {
		super();
		this.name = 'ash.chatArchive.' + JSON.stringify([profiles.currentProfile.id, packageId]);
		if (typeof BroadcastChannel !== 'undefined') {
			this.channel = new BroadcastChannel(this.name);
			this.channel.onmessage = () => this.changed.fire();
		}
		this._register(toDisposable(() => {
			this.channel?.close();
			void this.database?.then(db => db.close(), () => undefined);
		}));
	}

	private open(): Promise<IndexedDB> {
		this.lifetime.throwIfAborted();
		return this.database ??= IndexedDB.create(this.name, 1, [storeName]).catch(error => {
			this.database = undefined;
			throw error;
		});
	}

	private async get(key: string, signal: AbortSignal): Promise<unknown> {
		const db = await this.open();
		signal.throwIfAborted();
		const result: unknown = await db.runInTransaction(storeName, 'readonly', store => store.get(key));
		signal.throwIfAborted();
		this.lifetime.throwIfAborted();
		if (result === undefined) return undefined;
		if (typeof result !== 'string' || result.length > maxBytes) throw invalid();
		return JSON.parse(result);
	}

	async list(signal: AbortSignal): Promise<ChatSessionData> {
		const value = await this.get(catalogKey, signal);
		return value === undefined ? { projects: [], sessions: [], models: [] } : catalog(parse(value));
	}

	async read(sessionId: string, signal: AbortSignal): Promise<readonly ChatSessionMessage[]> {
		return messages(record(parse(await this.get(sessionId, signal))).messages);
	}

	private async invoke(request: ChatArchiveRequest, signal: AbortSignal): Promise<Record<string, JsonValue>> {
		const combined = AbortSignal.any([this.lifetime, signal]);
		combined.throwIfAborted();
		const result = await this.connectors.requestChatSession({ serverId: this.serverId }, this.digest, request, combined);
		combined.throwIfAborted();
		return record(result);
	}

	async location(sessionId: string | undefined, signal: AbortSignal): Promise<URL> {
		const site = homepage(await this.invoke({ action: 'describe' }, signal));
		if (!sessionId) return site;
		const snapshot = record(parse(await this.get(sessionId, signal)));
		const path = conversationPath(snapshot.path);
		// A service change must never send an old conversation identifier to a new origin.
		return path && snapshot.origin === site.origin ? new URL(path, site) : site;
	}

	private async convert(file: ChatArchiveFile, remaining: number, signal: AbortSignal): Promise<{ bytes: number; result: Record<string, JsonValue>; }> {
		const transferId = generateUuid();
		let finished = false;
		try {
			let bytes: JsonValue | undefined;
			for (let start = 0, index = 0; start < file.size; start += pageSize, index++) {
				signal.throwIfAborted();
				const chunk = new Uint8Array(await file.slice(start, start + pageSize).arrayBuffer());
				const data = encodeBase64(VSBuffer.wrap(chunk));
				const final = start + pageSize >= file.size;
				const result = await this.invoke({ action: 'append', transferId, index, data, final }, signal);
				if (final) bytes = result.bytes;
				else if (result.next !== index + 1) throw invalid();
			}
			if (typeof bytes !== 'number' || !Number.isInteger(bytes) || bytes < 1 || bytes > remaining) throw invalid();
			const output = new Uint8Array(bytes);
			for (let start = 0, index = 0; start < bytes; start += pageSize, index++) {
				const result = await this.invoke({ action: 'read', transferId, index }, signal);
				const encoded = text(result.data, 174764);
				let chunk: VSBuffer;
				try { chunk = decodeBase64Strict(encoded); } catch { throw invalid(); }
				if (chunk.byteLength !== Math.min(pageSize, bytes - start)) throw invalid();
				output.set(chunk.buffer, start);
			}
			finished = true;
			return { bytes, result: record(parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(output)))) };
		} finally {
			if (!finished && !this.lifetime.aborted) {
				await this.invoke({ action: 'discard', transferId }, AbortSignal.timeout(2000)).catch(() => undefined);
			}
		}
	}

	async replace(files: readonly ChatArchiveFile[], signal: AbortSignal): Promise<number> {
		if (this.importing || !files.length || files.length > 64 || files.some(file => !file.size)
			|| files.reduce((sum, file) => sum + file.size, 0) > maxBytes) throw invalid();
		this.importing = true;
		try {
			const { origin } = homepage(await this.invoke({ action: 'describe' }, signal));
			const projects = new Map<string, ChatSessionData['projects'][number]>();
			const sessions: ChatSessionData['sessions'][number][] = [];
			const transcripts = new Map<string, Transcript>();
			let remaining = maxBytes;
			for (const file of files) {
				const { result, bytes } = await this.convert(file, remaining, signal);
				remaining -= bytes;
				const data = catalog(result);
				if (!Array.isArray(result.sessions) || sessions.length + data.sessions.length > 4096) throw invalid();
				for (const project of data.projects) {
					if (!projects.has(project.id) || project.title !== project.id) projects.set(project.id, project);
				}
				for (const [i, session] of data.sessions.entries()) {
					if (transcripts.has(session.id)) throw invalid();
					const item = record(result.sessions[i]);
					const content = messages(item.messages);
					if (!content.length) throw invalid();
					transcripts.set(session.id, { messages: content, path: conversationPath(item.path) });
					sessions.push(session);
				}
			}
			if (!sessions.length || projects.size > 1024) throw invalid();
			const db = await this.open();
			signal.throwIfAborted();
			this.lifetime.throwIfAborted();
			// A failed conversion, cancellation or quota error preserves the previous snapshot.
			await db.runInTransaction(storeName, 'readwrite', store => {
				store.clear();
				for (const [id, transcript] of transcripts) store.put(JSON.stringify({ ...transcript, origin }), id);
				return store.put(JSON.stringify({ sessions, projects: [...projects.values()] }), catalogKey);
			});
			this.publish();
			return sessions.length;
		} finally {
			this.importing = false;
		}
	}

	async clear(signal: AbortSignal): Promise<void> {
		if (this.importing) throw invalid();
		const db = await this.open();
		signal.throwIfAborted();
		this.lifetime.throwIfAborted();
		await db.runInTransaction(storeName, 'readwrite', store => store.clear());
		this.publish();
	}

	private publish(): void {
		if (!this.isDisposed) {
			this.channel?.postMessage(null);
			this.changed.fire();
		}
	}
}
