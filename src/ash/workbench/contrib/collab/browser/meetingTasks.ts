import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import type { MeetingReference } from '../../../../platform/call/common/callService.js';
import { IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import type { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IChatService } from '../../../services/chat/common/chatService.js';
import { selectionFromResource, type SessionWorkspaceSelection } from '../../../services/sessions/common/workspaceSelection.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../../sessions/common/agentHostSessionsProvider.js';
import { ISessionsManagementService, sendThreadRequest } from '../../sessions/common/sessionsManagement.js';

export interface MeetingWorkspace {
	readonly providerId: string;
	readonly workspace: SessionWorkspaceSelection;
	readonly devContainer?: boolean;
}

export function workspaceLabel(target: MeetingWorkspace): string {
	const { workspace } = target;
	const label = workspace.type === 'multiple' ? workspace.folders.map(f => f.target.root).join(', ')
		: workspace.type === 'current' ? '' : workspace.root;
	const host = target.providerId === LOCAL_AGENT_HOST_PROVIDER_ID ? localize('meeting.local', 'Local') : target.providerId;
	return [host, label, target.devContainer ? 'Dev Container' : ''].filter(Boolean).join(' · ');
}

interface PrivateRun {
	readonly operationId: string;
	readonly target: MeetingWorkspace;
	readonly sessionId?: string;
	readonly threadId?: string;
	readonly sent?: boolean;
}

/** Only the claimant's local profile maps a shared claim to a private Session. */
export class MeetingTasks {
	private readonly prefix: string;
	private readonly storage: IStorageService;
	private readonly sessions?: ISessionsManagementService;
	private readonly chat?: IChatService;
	private readonly dialogs?: IFileDialogService;
	private readonly running = new Set<string>();

	constructor(services: IInstantiationService, ref: MeetingReference) {
		this.storage = services.get(IStorageService);
		this.sessions = services.getOptional(ISessionsManagementService);
		this.chat = services.getOptional(IChatService);
		this.dialogs = services.getOptional(IFileDialogService);
		this.prefix = 'meeting.task.' + JSON.stringify([ref.serverUrl, ref.spaceId, ref.memberId, ref.channelId, ref.meetingId]) + '.';
	}

	get available(): boolean { return !!this.sessions && !!this.chat; }
	get canBrowse(): boolean { return !!this.dialogs; }

	async current(): Promise<MeetingWorkspace | undefined> {
		const target = await this.sessions?.resolveNewSessionTarget();
		if (!target || target.workspace.type === 'current') return undefined;
		return { providerId: target.providerId, workspace: target.workspace, devContainer: target.devContainer };
	}

	async browse(): Promise<MeetingWorkspace | undefined> {
		const selected = await this.dialogs?.showOpenDialog({
			title: localize('meeting.folder', 'Choose task workspace'), availableFileSystems: ['file'],
			canSelectFolders: true, canSelectFiles: false, canSelectMany: false,
		});
		if (selected?.[0]?.scheme !== 'file') return undefined;
		return { providerId: LOCAL_AGENT_HOST_PROVIDER_ID, workspace: selectionFromResource(selected[0]) };
	}

	get(claimId: string): PrivateRun | undefined {
		const raw = this.storage.get(this.prefix + claimId, StorageScope.PROFILE);
		if (!raw) return undefined;
		try {
			const run = JSON.parse(raw) as PrivateRun;
			if (run?.operationId && run.target?.providerId && run.target.workspace) return run;
		} catch { /* A damaged local reference cannot grant access to a Thread. */ }
		return undefined;
	}

	private remember(claimId: string, run: PrivateRun): void {
		this.storage.store(this.prefix + claimId, JSON.stringify(run), StorageScope.PROFILE, StorageTarget.MACHINE);
	}

	async start(claimId: string, target: MeetingWorkspace, prompt: string, signal: AbortSignal, authorize: (operationId: string) => Promise<void>): Promise<void> {
		if (!this.sessions || !this.chat || !prompt.trim() || this.running.has(claimId)) return;
		const previous = this.get(claimId);
		if (previous?.sent || target.workspace.type === 'current') return;
		this.running.add(claimId);
		const source = CancellationTokenSource.fromAbortSignal(signal);
		try {
			const operationId = previous?.operationId ?? generateUuid();
			const chosen = previous?.target ?? target;
			if (workspaceLabel(chosen) !== workspaceLabel(target)) throw new Error('Task target changed');
			// Keep the recovery ID before the network call. A lost reply must not strand a reserved task.
			signal.throwIfAborted();
			if (!previous) this.remember(claimId, { operationId, target: chosen });
			await authorize(operationId);
			signal.throwIfAborted();
			let sessionId = previous?.sessionId, threadId = previous?.threadId;
			if (!sessionId || !threadId) {
				const created = await this.sessions.startNewSession(localize('meeting.taskTitle', 'Meeting task'), {
					providerId: chosen.providerId, workspace: chosen.workspace, creationId: operationId,
					creation: { windowMode: 'code', devContainer: chosen.devContainer, token: source.token },
				});
				sessionId = created.session.sessionId;
				threadId = created.threadId;
				this.remember(claimId, { operationId, target: chosen, sessionId, threadId });
			}
			signal.throwIfAborted();
			const { thread, history } = await this.chat.readThread(sessionId, threadId, { type: 'latest', turnLimit: 1 });
			signal.throwIfAborted();
			if (!thread.turns.length && !history?.hasOlderTurns) {
				// Never run an AI proposal implicitly. Only the user's reviewed literal request is submitted.
				await authorize(operationId);
				signal.throwIfAborted();
				await sendThreadRequest(this.sessions, sessionId, threadId, {
					commandId: operationId, expectedSequence: thread.sequence, isNewSession: true,
					commandInterpretation: 'literal', modelRouting: 'auto', text: prompt.trim(),
				});
			} else if (!thread.turns[0]?.items.some(i => i.type === 'userMessage' && i.text === prompt.trim()) || history?.hasOlderTurns) {
				throw new Error('Meeting task thread changed');
			}
			this.remember(claimId, { operationId, target: chosen, sessionId, threadId, sent: true });
		} finally {
			source.dispose();
			this.running.delete(claimId);
		}
	}

	async open(claimId: string): Promise<void> {
		const run = this.get(claimId);
		if (run?.sessionId && run.threadId) await this.sessions?.openThread(run.sessionId, run.threadId);
	}

	async result(claimId: string): Promise<string | undefined> {
		const run = this.get(claimId);
		if (!this.chat || !run?.sent || !run.sessionId || !run.threadId) return undefined;
		const { thread, history } = await this.chat.readThread(run.sessionId, run.threadId, { type: 'latest', turnLimit: 2 });
		// Never treat follow-ups, tool output or commentary as a shareable task result.
		const turn = thread.turns[0];
		if (history?.hasOlderTurns || thread.turns.length !== 1 || turn?.status !== 'completed') return undefined;
		const final = [...turn.items].reverse().find(i => i.type === 'agentMessage' && (!i.phase || i.phase === 'final_answer'));
		return final?.type === 'agentMessage' ? final.text.trim() : undefined;
	}
}
