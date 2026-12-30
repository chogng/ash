import { CancellationError } from '../../../base/common/errors.js';
import { Disposable, DisposableMap, DisposableStore, toDisposable } from '../../../base/common/lifecycle.js';
import { URI } from '../../../base/common/uri.js';
import { IExtensionHostApi, type ExtensionClientSource, type ExtensionHostFleetSnapshot, type JsonValue } from '../../../platform/extensions/common/extensionHostApi.js';
import { ICommentService, validRange, type CommentController, type CommentMessage, type CommentSource, type CommentThread } from '../../contrib/comments/common/commentService.js';

interface Binding {
	readonly source: ExtensionClientSource;
	readonly registrationId: string;
	readonly abort: AbortController;
	readonly identity: string;
	controllerId?: string;
	revision: number;
	controller?: CommentController;
	registration?: CommentSource;
	ready?: Promise<void>;
}

function record(value: JsonValue): Record<string, JsonValue> {
	if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Invalid comment payload');
	return value as Record<string, JsonValue>;
}

function text(value: JsonValue, max = 256): string {
	if (typeof value !== 'string' || !value.trim() || value.includes('\0') || value.length > max) throw new TypeError('Invalid comment text');
	return value;
}

function array(value: JsonValue, limit: number): readonly JsonValue[] {
	if (!Array.isArray(value) || value.length > limit) throw new TypeError('Invalid comment list');
	return value;
}

function icon(value: JsonValue): URI | undefined {
	if (typeof value !== 'string' || !value || value.length > 65536) return undefined;
	try {
		const uri = URI.parse(value, true);
		if (uri.scheme === 'data' && /^image\/(?:png|gif|jpeg|webp);base64,/i.test(uri.path)) return uri;
		if (uri.scheme === 'file' && !uri.authority || uri.scheme === 'vscode-remote' || uri.scheme === 'ash-remote') return uri;
	} catch { /* A malformed optional icon must not hide the discussion. */ }
	return undefined;
}

function message(value: JsonValue): CommentMessage {
	const item = record(value);
	const createdAt = item.createdAt;
	if (createdAt !== undefined && (typeof createdAt !== 'number' || !Number.isFinite(new Date(createdAt).getTime()))) throw new TypeError('Invalid comment timestamp');
	return {
		id: text(item.id), authorName: text(item.authorName), authorIcon: icon(item.authorIcon), body: text(item.body, 65536), createdAt,
		markdown: item.markdown === true, editing: item.editing === true, label: item.label ? text(item.label) : undefined,
		contextValue: item.contextValue ? text(item.contextValue) : undefined,
		reactions: array(item.reactions ?? [], 64).map(entry => {
			const reaction = record(entry);
			const count = reaction.count;
			if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) throw new TypeError('Invalid reaction count');
			return { label: text(reaction.label, 64), icon: icon(reaction.icon), count, authorHasReacted: reaction.authorHasReacted === true };
		}),
	};
}

function thread(value: JsonValue): CommentThread {
	const item = record(value);
	const range = item.range;
	if (range !== undefined && !validRange(range)) throw new TypeError('Invalid comment range');
	const resource = URI.parse(text(item.uri, 8192), true);
	if (['command', 'javascript', 'data'].includes(resource.scheme.toLowerCase())) throw new TypeError('Invalid comment URI');
	return {
		id: text(item.id), resource, range, messages: array(item.messages, 2048).map(message),
		label: item.label ? text(item.label) : undefined, contextValue: item.contextValue ? text(item.contextValue) : undefined,
		replyAuthor: item.replyAuthor ? text(item.replyAuthor) : undefined, replyIcon: icon(item.replyIcon),
		expanded: item.expanded === true, resolved: item.resolved === true, canReply: item.canReply !== false,
	};
}

/** The extension owns its threads. A new incarnation cannot reuse the previous incarnation's callbacks. */
export class MainThreadComments extends Disposable {
	private readonly bindings = new Map<string, Binding>();
	private readonly lifetimes = this._register(new DisposableMap<string, DisposableStore>());

	constructor(
		private readonly timeout: number,
		@IExtensionHostApi private readonly runtime: Pick<IExtensionHostApi, '_serviceBrand' | 'invoke'>,
		@ICommentService private readonly comments: ICommentService,
	) { super(); }

	async update(snapshot: ExtensionHostFleetSnapshot): Promise<void> {
		const active = new Set<string>();
		const pending: Promise<void>[] = [];
		for (const owner of snapshot.extensions) {
			if (owner.lifecycle !== 'ready' || owner.incarnation === undefined) continue;
			for (const registration of owner.registrations) {
				if (registration.kind !== 'dataChannel' || registration.channelId !== 'comments.v1') continue;
				const registrationId = registration.registrationId;
				const key = JSON.stringify([owner.id, registrationId]);
				active.add(key);
				const identity = JSON.stringify([owner.packageDigest, owner.incarnation, owner.activationGeneration]);
				const existing = this.bindings.get(key);
				if (existing?.identity === identity) {
					if (existing.ready) pending.push(existing.ready);
					continue;
				}
				this.lifetimes.deleteAndDispose(key);
				const lifetime = new DisposableStore();
				const binding: Binding = {
					source: { extensionId: owner.id, incarnation: owner.incarnation, activationGeneration: owner.activationGeneration },
					identity, registrationId, abort: new AbortController(), revision: -1,
				};
				this.bindings.set(key, binding);
				this.lifetimes.set(key, lifetime);
				lifetime.add(toDisposable(() => {
					binding.abort.abort();
					binding.registration?.dispose();
					if (this.bindings.get(key) === binding) this.bindings.delete(key);
				}));
				binding.ready = this.invoke(binding, { action: 'describe' }).then(value => this.accept(binding, value)).catch(error => {
					if (!binding.abort.signal.aborted) {
						this.lifetimes.deleteAndDispose(key);
						throw error;
					}
				});
				pending.push(binding.ready);
			}
		}
		for (const key of this.bindings.keys()) if (!active.has(key)) this.lifetimes.deleteAndDispose(key);
		await Promise.all(pending);
	}

	handleChange(payload: JsonValue, source: ExtensionClientSource): void {
		const request = record(payload);
		const binding = this.bindings.get(JSON.stringify([source.extensionId, text(request.registrationId)]));
		if (!binding || source.incarnation !== binding.source.incarnation || source.activationGeneration !== binding.source.activationGeneration) throw new CancellationError();
		this.accept(binding, request.snapshot);
	}

	clear(): void { this.lifetimes.clearAndDisposeAll(); }

	private async invoke(binding: Binding, data: JsonValue, signal?: AbortSignal): Promise<JsonValue> {
		const combined = signal ? AbortSignal.any([binding.abort.signal, signal]) : binding.abort.signal;
		if (combined.aborted) throw new CancellationError();
		const result = await this.runtime.invoke({
			...binding.source, registrationId: binding.registrationId, operation: 'receiveData',
			payload: { data }, deadlineUnixMillis: Date.now() + this.timeout,
		}, combined);
		if (combined.aborted) throw new CancellationError();
		return result;
	}

	private accept(binding: Binding, payload: JsonValue): void {
		const data = record(payload);
		const revision = data.revision;
		if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) throw new TypeError('Invalid comment revision');
		if (binding.abort.signal.aborted || revision <= binding.revision) return;
		const threads = array(data.threads, 10000).map(thread);
		if (new Set(threads.map(item => item.id)).size !== threads.length) throw new TypeError('Duplicate comment thread');
		const id = text(data.id, 128);
		if (binding.controllerId && binding.controllerId !== id) throw new TypeError('Comment controller identity changed');
		const controller: CommentController = {
			id, registrationId: binding.registrationId, extensionId: binding.source.extensionId, label: text(data.label),
			prompt: data.prompt ? text(data.prompt, 1024) : undefined,
			placeHolder: data.placeHolder ? text(data.placeHolder, 1024) : undefined,
			ranges: data.ranges === true ? async (resource, signal) => {
				const result = record(await this.invoke(binding, { action: 'ranges', resource: resource.toString() }, signal));
				const ranges = array(result.ranges, 10000).map(range => {
					if (!validRange(range)) throw new TypeError('Invalid commenting range');
					return range;
				});
				return { ranges, fileComments: result.fileComments === true };
			} : undefined,
			submit: data.submit === true ? async (resource, range, body, target) => {
				this.accept(binding, await this.invoke(binding, {
					action: 'submit', resource: resource.toString(), body,
					...(range ? { range: { ...range } } : {}), ...(target ? { thread: target.id } : {}),
				}));
			} : undefined,
			react: data.react === true ? async (target, item, reaction) => {
				this.accept(binding, await this.invoke(binding, { action: 'react', thread: target.id, message: item.id, label: reaction.label }));
			} : undefined,
		};
		if (!binding.controller) {
			binding.registration = this.comments.registerCommentController(JSON.stringify([binding.source.extensionId, id]), controller);
			binding.controllerId = id;
			binding.controller = controller;
		} else Object.assign(binding.controller, controller);
		binding.revision = revision;
		binding.registration!.update(threads);
	}
}
