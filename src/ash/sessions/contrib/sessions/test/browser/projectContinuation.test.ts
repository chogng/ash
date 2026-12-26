import { Event } from '../../../../../base/common/event.js';
import { constObservable } from '../../../../../base/common/observable.js';
import { ISessionDraftsService, SessionDraftsService } from '../../../../../workbench/contrib/sessions/browser/sessionDraftsService.js';
import { createDraftSession, createSession } from '../../../../../workbench/contrib/sessions/common/sessionModel.js';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { test } from 'mocha';
import { setARIAContainer } from '../../../../../base/browser/ui/aria/aria.js';
import { URI } from '../../../../../base/common/uri.js';
import type { ModelUsageSummary, ThreadRead } from '../../../../../platform/agentHost/common/agent.js';
import { ContextKeyService, IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IProjectService, type Project } from '../../../../../platform/projects/common/projectService.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { ISessionsService } from '../../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { readNewChatDraftState, writeNewChatDraftState } from '../../../../../workbench/contrib/sessions/common/newChatDraftState.js';
import { ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { IChatService } from '../../../../../workbench/services/chat/common/chatService.js';
import type { ISession } from '../../../../../workbench/services/sessions/common/session.js';
import { BrowserStorageService } from '../../../../../workbench/services/storage/browser/storageService.js';
import { AgentWindowModeContext } from '../../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { ContinueInPrimaryFolderAction, projectContinuationTarget } from '../../../../../workbench/contrib/sessions/browser/projectContinuation.js';

test('project continuation seeds a separate Code draft and preserves the source workspace and reply', async () => {
	const dom = new JSDOM('<body></body>', { url: 'https://ash.test', pretendToBeVisual: true });
	try {
		using aria = setARIAContainer(dom.window.document.body);
		using services = new InstantiationService();
		using context = new ContextKeyService();
		using storage = new BrowserStorageService({ ownerWindow: dom.window as unknown as Window, workspaceId: 'project-continuation' });
		const mode = AgentWindowModeContext.bindTo(context);
		services.registerInstance(IContextKeyService, context);
		services.registerInstance(IStorageService, storage);
		const first = URI.file('/workspace/first');
		const second = URI.file('/workspace/second');
		const third = URI.file('/workspace/third');
		const session: ISession = createSession({
			sessionId: 'source', title: 'Original task', status: 'active', nextApprovalMode: 'manual',
			workspace: { authorityId: 'local', root: first.fsPath },
			chats: [{ threadId: 'thread', origin: { type: 'root' }, status: 'active', workspace: { authorityId: 'local', root: '/worktrees/original' } }],
		});
		const initial: Project = {
			id: 'project', revision: 1, name: 'Project', archived: false, description: '', sessionCount: 1, sessionIds: ['source'],
			folders: [first, second, third], materials: [], primaryFolder: first,
		};
		const active = { session, threadId: 'thread' };
		assert.equal(projectContinuationTarget(active, [initial]), undefined);
		assert.equal(projectContinuationTarget(active, [{ ...initial, primaryFolder: second }])?.id, initial.id);
		const originalReply = { text: 'Unsent original reply', contexts: [] };
		writeNewChatDraftState(storage, originalReply, 'thread');
		let revision = 0;
		let changeView = false;
		let reads = 0;
		let drafts = 0;
		let opened: string | undefined;
		let unavailable = 0;
		let current = { ...initial, revision: 2, primaryFolder: third };
		services.registerInstance(INotificationService, { info: () => { unavailable++; } } as unknown as INotificationService);
		services.registerInstance(IProjectService, {
			read: async id => {
				assert.equal(id, 'project');
				return current;
			}
		} as IProjectService);
		let parked: ISessionsManagementService['untitledSessions'] = [];
		const management: Pick<ISessionsManagementService, 'sessions' | 'getSession' | 'createNewSession' | 'untitledSessions' | 'onDidChange'> = {
			onDidChange: Event.None,
			get untitledSessions() { return parked; },
			sessions: [session],
			getSession: id => session.sessionId === id ? session : undefined,
			createNewSession(_title, workspace, providerId, activate, forkSource, options) {
				assert.deepEqual(workspace, { type: 'local', root: third.fsPath });
				assert.equal(providerId, LOCAL_AGENT_HOST_PROVIDER_ID);
				assert.equal(activate, false);
				assert.equal(forkSource, undefined);
				assert.deepEqual(options, { mode: 'code', projectId: initial.id });
				const created = createDraftSession({
					untitledSessionId: 'continuation-' + ++drafts, providerId, title: 'New chat', model: undefined,
					agent: undefined, workspace: workspace ?? { type: 'current' }, mode: 'code'
				});
				parked = [created.composer!];
				return created;
			},
		};
		services.registerInstance(ISessionsManagementService, management as ISessionsManagementService);
		services.registerInstance(ISessionsService, {
			editingDraftId: constObservable(undefined),
			get navigationRevision() { return revision; },
			async openUntitledSession(id: string, options: unknown) {
				assert.deepEqual(options, { reveal: 'code' });
				assert.match(readNewChatDraftState(storage, 'untitled:' + id)?.text ?? '', /Continue the task/u);
				opened = id;
			},
		} as ISessionsService);
		services.registerSingleton(ISessionDraftsService, () => services.createInstance(SessionDraftsService, services.get(ISessionsService), constObservable(false)));
		const total = { reported: 0, complete: true };
		const usage: ModelUsageSummary = { modelInvocations: 0, inputTokens: total, outputTokens: total, cachedInputTokens: total, cacheWriteInputTokens: total, reasoningTokens: total };
		const snapshot: ThreadRead = {
			thread: {
				sessionId: 'source', threadId: 'thread', title: 'Original task', advisor: { type: 'default' },
				agentId: 'agent', origin: { type: 'root' }, status: 'active', sequence: 3, usage,
				turns: [{ turnId: 'turn', status: 'completed', execution: 'agent', kind: 'coding', approvalMode: 'manual', usage, items: [] }],
			},
			transcript: {
				sessionId: 'source', threadId: 'thread', durableSequence: 3, revision: 3,
				entries: [
					{ type: 'item', entryId: 'user', turnId: 'turn', transient: false, item: { type: 'userMessage', itemId: 'user', turnId: 'turn', text: 'Implement the change' } },
					{ type: 'item', entryId: 'answer', turnId: 'turn', transient: false, item: { type: 'agentMessage', itemId: 'answer', turnId: 'turn', text: 'Completed the first step', phase: 'final_answer' } },
					{ type: 'item', entryId: 'live', turnId: 'turn', transient: true, item: { type: 'agentMessage', itemId: 'live', turnId: 'turn', text: 'Live draft only', phase: 'commentary' } },
				],
			},
		};
		services.registerInstance(IChatService, {
			async readThread(id, thread, history) {
				reads++;
				assert.deepEqual([id, thread, history], ['source', 'thread', { type: 'latest', turnLimit: 4, previewToolResults: true }]);
				if (changeView) revision++;
				return snapshot;
			}
		} as IChatService);
		const action = new ContinueInPrimaryFolderAction();
		const run = () => services.invokeFunction(accessor => action.run(accessor, { sessionId: 'source', threadId: 'thread', projectId: initial.id }));
		mode.set('chat');
		await run();
		assert.equal(reads, 0);
		mode.set('code');
		await run();
		assert.equal(opened, 'continuation-1');
		assert.deepEqual(readNewChatDraftState(storage, 'thread'), originalReply);
		const draft = readNewChatDraftState(storage, 'untitled:continuation-1');
		assert.match(draft?.text ?? '', /Original task[\s\S]*Implement the change[\s\S]*Completed the first step/u);
		assert.doesNotMatch(draft?.text ?? '', /Live draft only/u);
		assert.deepEqual(draft?.contexts, []);
		assert.equal(session.workspace.get()?.root, first.fsPath);
		assert.equal(session.chats.get()[0]?.workspace.get()?.root, '/worktrees/original');
		current = { ...current, primaryFolder: first };
		await run();
		assert.equal(unavailable, 1);
		changeView = true;
		current = { ...current, primaryFolder: third };
		await run();
		assert.equal(drafts, 1);
	} finally {
		dom.window.close();
	}
});
