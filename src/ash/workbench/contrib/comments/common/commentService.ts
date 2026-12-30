import { Emitter } from '../../../../base/common/event.js';
import { Disposable, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { Range, type IRange } from '../../../../editor/common/core/range.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { isCommentThread, type ResourceCommentThread } from '../../../../platform/comments/common/comments.js';

export const COMMENTS_VIEW_ID = 'workbench.panel.comments';
export type ICommentService = CommentService;
export const ICommentService = createServiceIdentifier<CommentService>('commentService');

export interface CommentReaction {
	readonly icon?: URI;
	readonly label: string;
	readonly count: number;
	readonly authorHasReacted: boolean;
}

export interface CommentMessage {
	readonly id: string;
	readonly body: string;
	readonly authorName?: string;
	readonly authorIcon?: URI;
	readonly markdown?: boolean;
	readonly editing?: boolean;
	readonly label?: string;
	readonly contextValue?: string;
	readonly createdAt?: number;
	readonly reactions?: readonly CommentReaction[];
}

export interface CommentThread {
	readonly id: string;
	readonly resource: URI;
	readonly range?: IRange;
	readonly label?: string;
	readonly messages: readonly CommentMessage[];
	readonly resolved?: boolean;
	readonly expanded?: boolean;
	readonly canReply?: boolean;
	readonly replyAuthor?: string;
	readonly replyIcon?: URI;
	readonly contextValue?: string;
	/** A custom editor owns navigation and its write protocol. */
	readonly reveal?: (focusReply: boolean) => void | Promise<void>;
}

export interface CommentController {
	readonly id?: string;
	readonly registrationId?: string;
	readonly extensionId?: string;
	readonly label: string;
	readonly prompt?: string;
	readonly placeHolder?: string;
	readonly ranges?: (resource: URI, signal: AbortSignal) => Promise<{ ranges: readonly IRange[]; fileComments: boolean; }>;
	readonly submit?: (resource: URI, range: IRange | undefined, body: string, thread?: CommentThread) => Promise<void> | void;
	readonly edit?: (thread: CommentThread, message: CommentMessage, body: string) => Promise<void> | void;
	readonly remove?: (thread: CommentThread, message: CommentMessage) => Promise<void> | void;
	readonly resolve?: (thread: CommentThread, resolved: boolean) => Promise<void> | void;
	readonly react?: (thread: CommentThread, message: CommentMessage, reaction: CommentReaction) => Promise<void> | void;
	readonly move?: (thread: CommentThread, range: IRange) => void;
}

export interface WorkspaceComment extends CommentThread {
	readonly owner: string;
	readonly controller: CommentController;
}

export interface CommentSource extends IDisposable {
	update(threads: readonly CommentThread[]): void;
}

export function threadKey(thread: Pick<WorkspaceComment, 'owner' | 'id' | 'resource'>): string {
	return JSON.stringify([thread.owner, thread.resource.toString(), thread.id]);
}

interface StoredThread {
	id: string;
	resource: string;
	range?: IRange;
	thread: ResourceCommentThread;
	reactions?: Record<string, string[]>;
}

const localKey = 'comments.localThreads';
const draftKey = 'comments.continueOnComments';
export const localOwner = 'ash.local';

function readArray(storage: IStorageService, key: string): unknown[] {
	try {
		const data = JSON.parse(storage.get(key, StorageScope.WORKSPACE, '[]'));
		if (Array.isArray(data)) return data;
	} catch { /* Ignore a corrupt workspace entry. */ }
	return [];
}

export function validRange(range: unknown): range is IRange {
	return Range.isIRange(range) && [range.startLineNumber, range.startColumn, range.endLineNumber, range.endColumn]
		.every(value => Number.isSafeInteger(value) && value > 0)
		&& (range.startLineNumber < range.endLineNumber || range.startLineNumber === range.endLineNumber && range.startColumn <= range.endColumn);
}

/** A controller publishes immutable snapshots. Only the owner can replace or retire them. */
export class CommentService extends Disposable {
	declare readonly _serviceBrand: undefined;
	private readonly sources = new Map<string, { controller: CommentController; threads: WorkspaceComment[]; }>();
	private readonly changed = this._register(new Emitter<string>());
	readonly onDidChange = this.changed.event;
	private readonly revealRequest = this._register(new Emitter<{ thread: WorkspaceComment; focus: boolean; }>());
	readonly onDidRequestReveal = this.revealRequest.event;
	private readonly drafts = new Map<string, string>();
	private readonly local = new Map<string, StoredThread>();
	private readonly localSource: CommentSource;

	constructor(@IStorageService private readonly storage: IStorageService) {
		super();
		for (const entry of readArray(storage, draftKey)) {
			if (Array.isArray(entry) && typeof entry[0] === 'string' && typeof entry[1] === 'string') this.drafts.set(entry[0], entry[1]);
		}
		for (const entry of readArray(storage, localKey)) {
			if (!entry || typeof entry !== 'object' || !('id' in entry) || typeof entry.id !== 'string'
				|| !('resource' in entry) || typeof entry.resource !== 'string' || !('thread' in entry) || !isCommentThread(entry.thread)
				|| 'range' in entry && !validRange(entry.range)) continue;
			try { URI.parse(entry.resource, true); } catch { continue; }
			this.local.set(entry.id, entry as StoredThread);
		}
		this.localSource = this._register(this.registerCommentController(localOwner, {
			label: 'Ash',
			submit: (resource, range, body, thread) => {
				const message = { id: generateUuid(), body, createdAt: Date.now() };
				if (thread) {
					const item = this.local.get(thread.id);
					if (!item) return;
					item.thread = { ...item.thread, messages: [...item.thread.messages, message] };
				} else {
					const id = generateUuid();
					this.local.set(id, { id, resource: resource.toString(), range, thread: { messages: [message] } });
				}
				this.saveLocal();
			},
			edit: (thread, message, body) => {
				const item = this.local.get(thread.id)!;
				item.thread = { ...item.thread, messages: item.thread.messages.map(m => m.id === message.id ? { ...m, body } : m) };
				this.saveLocal();
			},
			remove: (thread, message) => {
				const item = this.local.get(thread.id)!;
				const messages = item.thread.messages.filter(m => m.id !== message.id);
				if (messages.length) item.thread = { ...item.thread, messages };
				else this.local.delete(thread.id);
				delete item.reactions?.[message.id];
				this.saveLocal();
			},
			resolve: (thread, resolved) => {
				const item = this.local.get(thread.id)!;
				item.thread = { ...item.thread, resolved };
				this.saveLocal();
			},
			react: (thread, message, reaction) => {
				const item = this.local.get(thread.id)!;
				const reactions = item.reactions ??= {};
				const labels = new Set(Array.isArray(reactions[message.id]) ? reactions[message.id] : []);
				if (labels.has(reaction.label)) labels.delete(reaction.label);
				else labels.add(reaction.label);
				reactions[message.id] = [...labels];
				this.saveLocal();
			},
			move: (thread, range) => {
				const item = this.local.get(thread.id);
				if (item && !Range.equalsRange(item.range, range)) {
					item.range = range;
					this.saveLocal();
				}
			},
		}));
		this.publishLocal();
	}

	get threads(): WorkspaceComment[] { return [...this.sources.values()].flatMap(source => source.threads); }
	get controllers(): [string, CommentController][] { return [...this.sources].map(([id, source]) => [id, source.controller]); }
	get unresolved(): number { return this.threads.filter(thread => !thread.resolved).length; }

	getDocumentComments(resource: URI): WorkspaceComment[] {
		return this.threads.filter(thread => thread.resource.toString() === resource.toString());
	}

	registerSource(label: string): CommentSource {
		return this.registerCommentController(generateUuid(), { label });
	}

	registerCommentController(owner: string, controller: CommentController): CommentSource {
		if (this.sources.has(owner)) throw new Error(`Comment controller already registered: ${owner}`);
		const entry: { controller: CommentController; threads: WorkspaceComment[]; } = { controller, threads: [] };
		this.sources.set(owner, entry);
		this.changed.fire(owner);
		return Object.assign(toDisposable(() => {
			if (this.sources.get(owner) === entry) {
				this.sources.delete(owner);
				this.changed.fire(owner);
			}
		}), {
			update: (threads: readonly CommentThread[]) => {
				if (this.sources.get(owner) !== entry) return;
				if (new Set(threads.map(thread => thread.id)).size !== threads.length) throw new Error('Duplicate comment thread identifier');
				entry.threads = threads.map(thread => ({ ...thread, owner, controller }));
				this.changed.fire(owner);
			},
		});
	}

	reveal(thread: WorkspaceComment, focus = false): void {
		const current = this.sources.get(thread.owner)?.threads.find(item => item.id === thread.id);
		if (current) this.revealRequest.fire({ thread: current, focus });
	}

	draft(key: string): string { return this.drafts.get(key) ?? ''; }
	saveDraft(key: string, text: string): void {
		if (text) this.drafts.set(key, text);
		else this.drafts.delete(key);
		this.storage.store(draftKey, JSON.stringify([...this.drafts]), StorageScope.WORKSPACE, StorageTarget.MACHINE);
	}

	private saveLocal(): void {
		this.storage.store(localKey, JSON.stringify([...this.local.values()]), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		this.publishLocal();
	}

	private publishLocal(): void {
		this.localSource.update([...this.local.values()].map(item => ({
			id: item.id, resource: URI.parse(item.resource), range: item.range, resolved: item.thread.resolved,
			messages: item.thread.messages.map(message => ({
				...message,
				reactions: ['👍', '👎', '🎉', '❤️', '🚀', '👀'].map(label => {
					const active = Array.isArray(item.reactions?.[message.id]) && item.reactions[message.id].includes(label);
					return { label, count: Number(active), authorHasReacted: active };
				}),
			})),
		})));
	}
}
