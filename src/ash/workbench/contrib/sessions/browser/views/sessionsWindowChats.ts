import type { Event } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { ISessionsManagementService } from '../../common/sessionsManagement.js';

const startedKey = 'sessions.window.startedChats';

/** Editor workspaces retain provider-qualified session IDs, independently of the list's lifetime. */
export class SessionsWindowChats {
	readonly onDidChange: Event<void>;
	private serialized?: string;
	private started = new Set<string>();

	constructor(private readonly storage: IStorageService) {
		this.onDidChange = (listener, thisArgs, disposables) => storage.onDidChangeValue(event => {
			if (event.scope === StorageScope.WORKSPACE && event.key === startedKey) listener.call(thisArgs);
		}, undefined, disposables);
	}

	private read(): ReadonlySet<string> {
		const raw = this.storage.get(startedKey, StorageScope.WORKSPACE, '[]');
		if (raw !== this.serialized) {
			this.serialized = raw;
			try {
				const data: unknown = JSON.parse(raw);
				this.started = new Set(Array.isArray(data) ? data.filter(id => typeof id === 'string') : []);
			} catch {
				this.started.clear();
			}
		}
		return this.started;
	}

	isOwn(id: string): boolean { return this.read().has(id); }

	update(remove: string, add?: string): void {
		const ids = new Set(this.read());
		const removed = ids.delete(remove);
		if (!removed && (!add || ids.has(add))) return;
		if (add) ids.add(add);
		this.storage.store(startedKey, JSON.stringify([...ids]), StorageScope.WORKSPACE, StorageTarget.MACHINE);
	}
}

export class SessionsWindowChatsContribution extends Disposable {
	constructor(@IStorageService storage: IStorageService, @IWorkspaceContextService workspace: IWorkspaceContextService,
		@ISessionsManagementService sessions: ISessionsManagementService) {
		super();
		const chats = new SessionsWindowChats(storage);
		// Promotion is the first durable identity of a locally started conversation.
		this._register(sessions.onDidReplaceSession(({ from, to, sideThread }) => {
			if (!sideThread && workspace.getWorkspace().folders.length && (from.composer || chats.isOwn(from.sessionId))) {
				chats.update(from.sessionId, to.sessionId);
			}
		}));
		this._register(sessions.onDidDeleteSession(id => chats.update(id)));
	}
}
