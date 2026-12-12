import { encodeHex, VSBuffer } from '../../../../../base/common/buffer.js';
import { throwIfCancelled } from '../../../../../base/common/cancellation.js';
import { canceled } from '../../../../../base/common/errors.js';
import { Emitter, type Event } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { equals } from '../../../../../base/common/objects.js';
import { observableValue } from '../../../../../base/common/observable.js';
import type { URI } from '../../../../../base/common/uri.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import type { ChatSessionCatalog, ChatSessionMessage, ChatSessionRequest, IChatSession, IChatSessionContentProvider, IChatSessionItemController } from '../../common/chatSessionsService.js';
import { ContributedChatSessionUri } from '../../common/model/chatUri.js';
import type { ChatSessionData } from './chatSessionData.js';

type Presentation = Pick<IChatSessionItemController, 'id' | 'title' | 'icon'> & (
	| { readonly connection?: IChatSessionItemController['connection']; readonly archive?: never; }
	| { readonly archive: NonNullable<IChatSessionItemController['archive']>; readonly connection?: never; }
);

export class ChatSessionItemController implements IChatSessionItemController {
	readonly chatSessionType: string;
	private revision = 0;
	readonly catalog = observableValue<ChatSessionCatalog>(this, { items: [], projects: [], models: [] });

	constructor(
		private readonly presentation: Presentation,
		readonly onDidChangeChatSessionItems: Event<void>,
		private readonly load: (signal: AbortSignal) => Promise<ChatSessionData>,
		readonly setSync?: IChatSessionItemController['setSync'],
		readonly openProject?: IChatSessionItemController['openProject'],
	) {
		// Extension and plugin IDs can differ by case and contain URI delimiters.
		this.chatSessionType = 'ash-chat-' + encodeHex(VSBuffer.fromString(presentation.id));
	}

	get items() { return this.catalog.get().items; }
	get id() { return this.presentation.id; }
	get title() { return this.presentation.title; }
	get icon() { return this.presentation.icon; }
	get connection() { return this.presentation.connection; }
	get archive() { return this.presentation.archive; }

	clear(): void {
		this.revision++;
		this.catalog.set({ items: [], projects: [], models: [] }, undefined);
	}

	async refresh(signal: AbortSignal): Promise<void> {
		throwIfCancelled(signal);
		const revision = ++this.revision;
		const catalog = await this.load(signal);
		if (this.revision !== revision) throw canceled();
		throwIfCancelled(signal);
		const items = catalog.sessions.map(({ id, title, projectId, updatedAt }) => ({
			resource: ContributedChatSessionUri.forSession(this.chatSessionType, id), label: title, projectId, updatedAt,
		}));
		const next = { items, projects: catalog.projects, models: catalog.models, ...(catalog.sync && { sync: catalog.sync }) };
		if (!catalog.sync || !equals(this.catalog.get(), next)) this.catalog.set(next, undefined);
	}
}

type Respond = (request: ChatSessionRequest, append: (delta: string, replace?: boolean) => void, signal: AbortSignal) => Promise<string>;

export class ChatSessionContentProvider implements IChatSessionContentProvider {
	constructor(
		private readonly read: (id: string, signal: AbortSignal) => Promise<readonly ChatSessionMessage[]>,
		private readonly respond?: Respond,
	) { }

	async provideChatSessionContent(resource: URI, signal: AbortSignal): Promise<IChatSession> {
		const id = ContributedChatSessionUri.sessionId(resource);
		const history = id === undefined ? [] : await this.read(id, signal);
		throwIfCancelled(signal);
		return new ObservableChatSession(resource, history, this.respond);
	}
}

/** A running reply belongs to its resource, even when the composer moves to another chat. */
class ObservableChatSession extends Disposable implements IChatSession {
	private readonly changed = this._register(new Emitter<void>());
	readonly onDidChange = this.changed.event;
	private readonly closing = this._register(new Emitter<void>());
	readonly onWillDispose = this.closing.event;
	private turn?: AbortController;
	readonly requestHandler?: IChatSession['requestHandler'];

	constructor(
		public sessionResource: URI,
		public history: readonly ChatSessionMessage[],
		respond: Respond | undefined,
	) {
		super();
		if (respond) this.requestHandler = (request, signal) => this.send(respond, request, signal);
	}

	get isInProgress(): boolean { return !!this.turn; }

	applySnapshot(messages: readonly ChatSessionMessage[]): void {
		if (this.isDisposed || this.turn || equals(this.history, messages)) return;
		this.history = messages;
		this.changed.fire();
	}

	interrupt(): void { this.turn?.abort(); }

	private async send(respond: Respond, request: Omit<ChatSessionRequest, 'sessionId'>, caller?: AbortSignal): Promise<void> {
		if (this.isDisposed || this.turn || caller?.aborted) throw canceled();
		const turn = this.turn = new AbortController();
		const signal = caller ? AbortSignal.any([turn.signal, caller]) : turn.signal;
		const previous = this.history;
		const question: ChatSessionMessage = { id: generateUuid(), role: 'user', text: request.text };
		const replyId = generateUuid();
		const sessionId = ContributedChatSessionUri.sessionId(this.sessionResource);
		let response = '';
		this.history = [...previous, question];
		this.changed.fire();
		try {
			throwIfCancelled(signal);
			const id = await respond({ ...request, sessionId }, (delta, replace) => {
				if (this.turn !== turn || signal.aborted) return;
				if (replace && delta === response) return;
				response = replace ? delta : response + delta;
				this.history = [...previous, question, { id: replyId, role: 'assistant', text: response }];
				this.changed.fire();
			}, signal);
			throwIfCancelled(signal);
			if (!sessionId) this.sessionResource = ContributedChatSessionUri.forSession(this.sessionResource.scheme, id);
		} catch (error) {
			if (!response) this.history = previous;
			throwIfCancelled(signal);
			throw error;
		} finally {
			this.turn = undefined;
			this.changed.fire();
		}
	}

	override dispose(): void {
		if (this.isDisposed) return;
		this.interrupt();
		this.closing.fire();
		super.dispose();
	}
}
