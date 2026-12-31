import { ISessionsTasksService, type ISessionTaskContext } from './sessionsTasksService.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { Disposable, DisposableMap, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { autorun } from '../../../../base/common/observable.js';
import { extUriBiasedIgnorePathCase } from '../../../../base/common/resources.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { isAgentHostProviderId } from '../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import type { ITaskService } from '../../../../workbench/contrib/tasks/common/taskService.js';
import { ALLOW_AUTOMATIC_TASKS_SETTING, type ITaskRun, type IWorkspaceTask } from '../../../../workbench/contrib/tasks/common/tasks.js';
import { IChatService } from '../../../../workbench/services/chat/common/chatService.js';
import { SessionsConfiguration } from '../../../../workbench/services/sessions/common/configuration.js';
import { SessionStatus, sessionWorkspaceUri, type IActiveSessionThread, type ISession, type ISessionWorkspace } from '../../../../workbench/services/sessions/common/session.js';

/** Dispatch setup once for a new root, never for a restored catalog entry or another checkout. */
export class WorktreeCreatedTaskDispatcher extends Disposable {
	static readonly ID = 'workbench.contrib.sessions.worktreeCreatedTaskDispatcher';
	private readonly sessions = this._register(new DisposableMap<string, DisposableStore>());

	constructor(
		@ISessionsManagementService management: ISessionsManagementService,
		@ISessionsTasksService private readonly sessionsTasks: ISessionsTasksService,
		@IChatService private readonly chatService: IChatService,
		@IConfigurationService private readonly configuration: IConfigurationService,
		@ILogService private readonly log: ILogService,
	) {
		super();
		this._register(management.onDidStartSession(session => this.track(session)));
		this._register(management.onDidChangeSessions(({ removed }) => {
			for (const session of removed) this.sessions.deleteAndDispose(session.sessionId);
		}));
	}

	private enabled(session: ISession): boolean {
		return this.configuration.getValue(ALLOW_AUTOMATIC_TASKS_SETTING) === 'on'
			&& (!isAgentHostProviderId(session.providerId) || this.configuration.getValue(SessionsConfiguration.runWorktreeCreatedTasks) === true);
	}

	private track(session: ISession): void {
		const id = session.sessionId;
		const agentHost = isAgentHostProviderId(session.providerId);
		if (this.sessions.has(id) || session.composer || session.isArchived.get() || session.privateWorkspace.get()
			|| session.isWorktree === false || (!agentHost && !session.isWorktree)
			|| session.capabilities.get().runsWorktreeCreatedTasks || !this.enabled(session)) return;

		const store = new DisposableStore();
		this.sessions.set(id, store);
		let dispatched = false;
		store.add(autorun(reader => {
			if (session.isArchived.read(reader) || session.capabilities.read(reader).runsWorktreeCreatedTasks) {
				this.sessions.deleteAndDispose(id);
				return;
			}
			if (dispatched || session.status.read(reader) === SessionStatus.Untitled || session.privateWorkspace.read(reader)) return;
			const chat = session.mainChat.read(reader);
			if (!chat || chat.privateWorkspace.read(reader) || chat.isArchived.read(reader)) return;
			// Before hydration a Thread inherits the source repository. Only its own
			// directory identifies the checkout provisioned by the agent host.
			const directory = agentHost ? chat.ownWorkspace.read(reader) : chat.workspace.read(reader);
			if (!directory) return;
			dispatched = true;
			const context = store.add(new DisposableStore());
			void this.dispatch({ session, threadId: chat.threadId }, directory, context).catch(error => {
				context.dispose();
				if (!store.isDisposed && !isCancellationError(error)) this.log.warn('Could not load worktree setup tasks', error);
			});
		}));
	}

	private async dispatch(owner: IActiveSessionThread, directory: ISessionWorkspace, store: DisposableStore): Promise<void> {
		const context = this.sessionsTasks.createTaskContext(owner, directory, store);
		await this.launch(owner, directory, context, store);
		if (context.background && !store.isDisposed) {
			// A completed aggregate task can still own a live watch dependency.
			await Promise.allSettled(context.tasks.activeRuns.map(run => run.completion));
			store.dispose();
		}
	}

	private async launch({ session, threadId }: IActiveSessionThread, directory: ISessionWorkspace, { workspace, trust, tasks }: ISessionTaskContext, store: DisposableStore): Promise<void> {
		const checkout = workspace.getWorkspace();
		const controller = new AbortController();
		store.add(toDisposable(() => controller.abort()));
		const current = () => {
			const chat = session.mainChat.get();
			const root = isAgentHostProviderId(session.providerId) ? chat?.ownWorkspace.get() : chat?.workspace.get();
			return !controller.signal.aborted && workspace.getWorkspace() === checkout && this.enabled(session)
				&& chat?.threadId === threadId && !chat.isArchived.get() && !chat.privateWorkspace.get() && !session.privateWorkspace.get()
				&& !!root && extUriBiasedIgnorePathCase.isEqual(sessionWorkspaceUri(root), sessionWorkspaceUri(directory));
		};
		await trust.workspaceTrustInitialized;
		if (!current()) return;
		await trust.resolveWorkspaceTrust();
		const allowed = () => current() && trust.isWorkspaceTrusted();
		if (!allowed()) return;

		const folder = checkout.folders[0]!;
		if (isAgentHostProviderId(session.providerId)) {
			// Default checkouts can be provisioned without a branch name. The host only
			// exposes this root for an authorized, managed Git worktree.
			const { worktreePath } = await this.chatService.readThreadChanges(session.sessionId, threadId);
			if (!allowed() || !worktreePath || !extUriBiasedIgnorePathCase.isEqualOrParent(
				folder.uri, sessionWorkspaceUri({ ...directory, root: worktreePath }))) return;
		}

		// Cancel pending input, dependency and terminal preparation when permission changes.
		using preparing = store.add(new DisposableStore());
		const check = () => { if (!allowed()) controller.abort(); };
		preparing.add(this.configuration.onDidChangeConfiguration(check));
		preparing.add(trust.onDidChangeTrust(check));
		preparing.add(trust.onDidChangeTrustedFolders(check));
		preparing.add(workspace.onDidChangeWorkspace(check));

		const eligible = (task: IWorkspaceTask) => task.dirId === folder.id && (task.source === 'vscode' || task.source === 'user')
			&& task.configuration?.task.inAgents === true && task.runOptions?.runOn === 'worktreeCreated';
		for (const task of await tasks.getWorkspaceTasks()) {
			if (!allowed()) return;
			if (!eligible(task)) continue;
			try {
				const run = await tasks.run(task, controller.signal, refreshed => allowed() && eligible(refreshed));
				if (store.isDisposed) this.stop(tasks, run);
				else store.add(toDisposable(() => this.stop(tasks, run)));
			} catch (error) {
				if (!controller.signal.aborted && !isCancellationError(error)) this.log.warn('Could not start worktree setup task', error);
			}
		}
	}

	private stop(tasks: ITaskService, run: ITaskRun): void {
		void tasks.terminate(run).catch(error => this.log.warn('Could not stop worktree setup task', error));
	}
}
