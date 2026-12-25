import { Disposable } from '../../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { localize } from '../../../../../nls.js';
import type { SessionResourceStop } from '../../../../../platform/agentHost/common/agent.js';
import type { IAgentSessionService } from '../../../../../platform/agentHost/common/agentService.js';
import type { IChatListItem } from '../../../chat/common/model/chatViewModel.js';

/** Projects host-confirmed stops into the originating conversation only. */
export class SessionResourceProtection extends Disposable {
	private sessionId?: string;
	private generation = 0;
	private revision = 0;
	private stops: readonly SessionResourceStop[] = [];
	private pending = false;
	private failedAt?: number;

	constructor(
		private readonly sessions: IAgentSessionService,
		private readonly active: () => string | undefined,
		private readonly changed: () => void,
	) {
		super();
		this._register(sessions.onDidChangeSession(({ sessionId, resourceStops }) => {
			if (sessionId !== this.sessionId || !resourceStops) return;
			// An older broadcast must not undo an approval or hide a newer stop.
			const last = this.stops.at(-1);
			const incoming = resourceStops.at(-1);
			if (last && incoming && (last.stoppedAtUnixMs > incoming.stoppedAtUnixMs || (last.lifted && !incoming.lifted))) return;
			this.revision++;
			this.replace(resourceStops);
		}));
		this._register(sessions.onDidDeleteSession(id => {
			if (id !== this.sessionId) return;
			this.generation++;
			this.sessionId = undefined;
			this.replace([]);
		}));
	}

	async bind(sessionId: string): Promise<void> {
		const generation = ++this.generation;
		const revision = this.revision;
		this.sessionId = sessionId;
		this.stops = [];
		this.pending = false;
		this.failedAt = undefined;
		const result = await this.sessions.readCatalog({ sessionId }).catch(() => undefined);
		if (this.isDisposed || generation !== this.generation || revision !== this.revision || result?.session?.sessionId !== sessionId) return;
		if (result.resourceStops?.length) this.replace(result.resourceStops);
	}

	private replace(stops: readonly SessionResourceStop[]): void {
		this.stops = stops;
		this.failedAt = undefined;
		this.changed();
	}

	withStops(items: readonly IChatListItem[], sessionId: string, threadId: string, readOnly: boolean): readonly IChatListItem[] {
		if (sessionId !== this.sessionId || !this.stops.length) return items;
		const result = [...items];
		for (const stop of this.stops) {
			if (stop.threadId !== threadId) continue;
			const at = stop.stoppedAtUnixMs;
			const message = stop.lifted
				? localize('sessions.resourceProtection.allowed', 'Commands in this session can now use more memory. Ask Ash to run the command again.')
				: localize('sessions.resourceProtection.stopped', 'Ash stopped a command to keep the system responsive. It used about {0} GB of memory. The host has {1} GB of RAM.', stop.usedGb, stop.installedGb);
			const next = result.findIndex(item => item.timestamp !== undefined && item.timestamp > at);
			result.splice(next < 0 ? result.length : next, 0, {
				id: JSON.stringify(['resourceStop', sessionId, threadId, at]),
				type: 'resourceStop', timestamp: at, transient: false,
				text: this.failedAt === at ? message + ' ' + localize('sessions.resourceProtection.failed', 'The host could not confirm the change. Try again.') : message,
				memoryAction: !stop.lifted && !readOnly && this.sessions.allowHighMemory ? {
					label: localize('sessions.resourceProtection.allow', 'Allow in this session'),
					enabled: !this.pending,
					run: () => this.allow(sessionId, stop),
				} : undefined,
			});
		}
		return result;
	}

	private async allow(sessionId: string, stop: SessionResourceStop): Promise<void> {
		const matches = (candidate: SessionResourceStop) => candidate.threadId === stop.threadId && candidate.stoppedAtUnixMs === stop.stoppedAtUnixMs;
		if (this.isDisposed || this.pending || this.active() !== sessionId || this.sessionId !== sessionId
			|| !this.stops.some(candidate => matches(candidate) && !candidate.lifted) || !this.sessions.allowHighMemory) return;
		const generation = this.generation;
		this.pending = true;
		this.failedAt = undefined;
		this.changed();
		const result = await this.sessions.allowHighMemory({
			sessionId, commandId: generateUuid(), threadId: stop.threadId, stoppedAtUnixMs: stop.stoppedAtUnixMs,
		}).catch(() => undefined);
		if (this.isDisposed || generation !== this.generation) return;
		this.pending = false;
		if (result?.session.sessionId === sessionId && result.resourceStops?.some(candidate => matches(candidate) && candidate.lifted)) {
			this.replace(result.resourceStops);
			return;
		}
		if (this.stops.some(candidate => matches(candidate) && !candidate.lifted)) this.failedAt = stop.stoppedAtUnixMs;
		this.changed();
	}
}
