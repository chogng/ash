import { RunOnceScheduler } from '../../../../base/common/async.js';
import { Disposable, DisposableMap, toDisposable } from '../../../../base/common/lifecycle.js';
import { extUriBiasedIgnorePathCase } from '../../../../base/common/resources.js';
import type { URI } from '../../../../base/common/uri.js';
import { TextModelChangeReason, type TextModelChange } from '../../../../editor/common/core/textChange.js';
import type { ITextModel } from '../../../../editor/common/model.js';
import type { IModelService } from '../../../../editor/common/services/model.js';
import { isUserEdit } from '../../../../editor/common/textModelEditSource.js';
import { getSessionIsolationKind } from '../../../../workbench/contrib/sessions/common/sessionsTelemetry.js';
import { chatExecutionWorkspace, sessionFileWorkspaces, sessionWorkspaceUri, type IChat, type ISession } from '../../../../workbench/services/sessions/common/session.js';
import type { ISessionHostService } from '../../../../workbench/services/sessions/browser/sessionHost.js';
import type { SessionsLifecycleTracker } from './sessionsLifecycleTracker.js';

export const TYPED_CHARACTERS_REPORT_DELAY = 5000;
export const MAX_TYPED_CHARACTERS_RETRIES = 3;

interface IPendingEntry {
	readonly session: ISession;
	readonly chat: IChat | undefined;
	readonly resource: URI;
	characters: number;
	retries: number;
}

/** Ash commits one edit source per model transaction, including multi-cursor typing. */
export function countTypedCharacters(event: TextModelChange): number {
	if (event.reason !== TextModelChangeReason.Edit || !event.detailedReasons.some(isUserEdit)) return 0;
	return event.changes.reduce((count, change) => count + change.text.length, 0);
}

/** Buffer counts only, bound to the focused Thread at edit time. */
export class SessionsTypedCharactersTracker extends Disposable {
	private readonly pending = new Map<string, IPendingEntry>();
	private readonly listeners = this._register(new DisposableMap<ITextModel>());
	private readonly scheduler = this._register(new RunOnceScheduler(() => this.flush(), TYPED_CHARACTERS_REPORT_DELAY));

	constructor(
		models: IModelService,
		private readonly hosts: ISessionHostService,
		private readonly tracker: SessionsLifecycleTracker,
	) {
		super();
		const track = (model: ITextModel) => this.listeners.set(model, model.onDidChangeContent(event => {
			const characters = countTypedCharacters(event);
			if (!characters) return;
			const host = this.hosts.getFocusedHost();
			const session = host?.session.get();
			if (!session || session.composer || session.isArchived.get() || session.privateWorkspace.get()) return;
			const chat = host?.chat.get() ?? session.mainChat.get();
			if (chat?.privateWorkspace.get()) return;
			const key = JSON.stringify([session.sessionId, chat?.threadId, model.uri.toString()]);
			const existing = this.pending.get(key);
			if (existing) existing.characters += characters;
			else {
				if (!this.tracker.isTracked(session.sessionId)) return;
				this.pending.set(key, { session, chat, resource: model.uri, characters, retries: 0 });
			}
			if (!this.scheduler.isScheduled()) this.scheduler.schedule();
		}));
		for (const model of models.getModels()) track(model);
		this._register(models.onModelAdded(track));
		this._register(models.onModelRemoved(model => this.listeners.deleteAndDispose(model)));
		this._register(toDisposable(() => this.flush()));
	}

	flush(finalSessionId?: string): void {
		if (finalSessionId === undefined) this.scheduler.cancel();
		for (const [key, entry] of this.pending) {
			const { session, chat, resource, characters } = entry;
			if (finalSessionId !== undefined && session.sessionId !== finalSessionId) continue;
			// Before hydration a root chat inherits the shared repository. Only its own
			// checkout can identify files typed in a managed worktree.
			const waitingForCheckout = getSessionIsolationKind(session) === 'worktree'
				&& (!chat || chat === session.mainChat.get()) && chat?.ownWorkspace.get() === undefined;
			const workspace = waitingForCheckout ? undefined : chatExecutionWorkspace(session, chat);
			if (workspace === undefined && session.sessionId !== finalSessionId && !this.isDisposed && entry.retries++ < MAX_TYPED_CHARACTERS_RETRIES) continue;
			this.pending.delete(key);
			if (session.privateWorkspace.get() || chat?.privateWorkspace.get()) continue;
			if (sessionFileWorkspaces(session, workspace).some(folder => extUriBiasedIgnorePathCase.isEqualOrParent(resource, sessionWorkspaceUri(folder)))) {
				this.tracker.addTypedCharacters(session.sessionId, resource, characters);
			}
		}
		if (!this.pending.size) this.scheduler.cancel();
		else if (!this.scheduler.isScheduled()) this.scheduler.schedule();
	}
}
