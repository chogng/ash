import { RunOnceScheduler } from '../../../../base/common/async.js';
import { cancelOnDispose } from '../../../../base/common/cancellation.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { ChatAIDisabledSettingId } from '../../../../platform/chat/common/chatSettings.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import { ISessionsListModelService } from '../../../../workbench/contrib/sessions/browser/sessionsListModelService.js';
import { sendThreadRequest, ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { IChatService } from '../../../../workbench/services/chat/common/chatService.js';
import { IDiscussions, type Discussions } from './discussions.js';

export const IDiscussionTurns = createServiceIdentifier<DiscussionTurns>('discussionTurns');

export interface DiscussionTurn {
	readonly id: string;
	readonly roomId: string;
	readonly name: string;
	readonly resources: DisposableStore;
	target?: { sessionId: string; threadId: string; };
	result?: string;
	error?: string;
	waiting?: boolean;
	publishing?: boolean;
}

/** Runs only locally submitted requests. Received messages and Bot outputs never trigger another turn. */
export class DiscussionTurns extends Disposable {
	declare readonly _serviceBrand: undefined;
	private readonly changed = this._register(new Emitter<void>());
	readonly onDidChange = this.changed.event;
	private readonly jobs = new Set<DiscussionTurn>();
	constructor(
		@IDiscussions private readonly discussions: Discussions,
		@ISessionsManagementService private readonly sessions: ISessionsManagementService,
		@ISessionsListModelService private readonly list: ISessionsListModelService,
		@IChatService private readonly chat: IChatService,
		@IConfigurationService private readonly configuration: IConfigurationService,
	) {
		super();
		this._register(discussions.onDidChange(() => {
			for (const job of this.jobs) if (!discussions.find(job.roomId)?.bots.includes(job.name)) this.dismiss(job);
		}));
	}

	forRoom(id: string): DiscussionTurn[] { return [...this.jobs].filter(job => job.roomId === id); }

	dismiss(job: DiscussionTurn): void {
		job.resources.dispose();
		this.jobs.delete(job);
		this.changed.fire();
	}

	async publish(job: DiscussionTurn): Promise<void> {
		if (job.publishing || !job.result || !this.jobs.has(job)) return;
		job.publishing = true;
		this.changed.fire();
		try {
			await this.discussions.send(job.roomId, job.result, job.name, job.id);
			this.dismiss(job);
		} catch (error) {
			job.publishing = false;
			job.error = toErrorMessage(error);
			this.changed.fire();
		}
	}

	async start(roomId: string, name: string, text: string, task: boolean, context: string): Promise<void> {
		const room = this.discussions.find(roomId);
		if (!room || room.readOnly || !room.bots.includes(name) || this.configuration.getValue<boolean>(ChatAIDisabledSettingId)) return;
		const job: DiscussionTurn = { roomId, name, id: generateUuid(), resources: new DisposableStore() };
		this.jobs.add(job);
		this.changed.fire();
		const token = cancelOnDispose(job.resources);
		const fail = (error: unknown) => {
			if (token.isCancellationRequested) return;
			job.error = toErrorMessage(error);
			this.changed.fire();
		};
		try {
			const role = this.discussions.role(name);
			if (!role?.agent) throw new Error(localize('sessions.discussions.missingBot', 'No unique local Bot matches @{0}.', name));
			const { providerId, workspace, devContainer } = role.target;
			// Never add private one-to-one history to a group prompt or reuse a private thread.
			const { session, threadId } = await this.sessions.startNewSession(room.name + ' · ' + role.title, {
				providerId, workspace, agent: role.agent, creationId: job.id, creation: { devContainer, token },
			});
			const sessionId = session.sessionId;
			if (token.isCancellationRequested) return;
			job.target = { sessionId, threadId };
			if (!task) this.list.recordDiscussionRun(session);
			this.changed.fire();
			const read = () => this.chat.readThread(sessionId, threadId, { type: 'latest', turnLimit: 1 });
			const { thread } = await read();
			if (token.isCancellationRequested || this.configuration.getValue<boolean>(ChatAIDisabledSettingId)) { this.dismiss(job); return; }
			await sendThreadRequest(this.sessions, sessionId, threadId, {
				expectedSequence: thread.sequence, commandId: job.id, isNewSession: true,
				commandInterpretation: 'literal', modelRouting: 'auto', text,
				// Only an explicit task gets the ordinary approval and tool policy. Tasks receive the typed request alone.
				...(task ? {} : { toolScope: { allowed: [] }, contexts: context ? [{ name: 'Discussion history (quoted messages)', content: context }] : [] }),
			});
			if (token.isCancellationRequested) return;
			const check = async () => {
				const { thread, history } = await read();
				if (token.isCancellationRequested) return;
				// A user may have continued the session independently while the discussion was polling.
				const turn = thread.turns[0];
				if (!turn || history?.hasOlderTurns || thread.turns.length > 1) {
					throw new Error(localize('sessions.discussions.stopped', 'The Bot did not finish. Open the session for details.'));
				}
				if (turn.status === 'completed') {
					const message = [...turn.items].reverse().find(item => item.type === 'agentMessage');
					if (!message?.text.trim()) throw new Error(localize('sessions.discussions.noAnswer', 'The Bot finished without a reply.'));
					job.result = message.text;
					job.waiting = false;
					if (!room.channel && !task) await this.publish(job);
					else this.changed.fire();
				} else if (turn.status === 'failed' || turn.status === 'interrupted') {
					throw new Error(localize('sessions.discussions.stopped', 'The Bot did not finish. Open the session for details.'));
				} else {
					const waiting = turn.status.startsWith('waiting');
					if (waiting !== job.waiting) { job.waiting = waiting; this.changed.fire(); }
					poll.schedule();
				}
			};
			const poll = job.resources.add(new RunOnceScheduler(() => { void check().catch(fail); }, 2000));
			await check();
		} catch (error) { fail(error); }
	}

	override dispose(): void {
		for (const job of this.jobs) job.resources.dispose();
		this.jobs.clear();
		super.dispose();
	}
}
