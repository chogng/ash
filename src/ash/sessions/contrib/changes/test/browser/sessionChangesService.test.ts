import { testSessionLookup } from '../../../../../workbench/contrib/sessions/test/browser/testSessionLookup.js';
import { createSession } from '../../../../../workbench/contrib/sessions/common/sessionModel.js';
import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { autorun } from '../../../../../base/common/observable.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { createThreadChangeFileResource, IChatService } from '../../../../../workbench/services/chat/common/chatService.js';
import type { TurnChangeDetails } from '../../../../../platform/agentHost/common/agentTurnChanges.js';
import { IDecorationsService, type IDecorationsProvider } from '../../../../../workbench/services/decorations/common/decorations.js';
import { IEditorService, type EditorOpenOptions, type EditorOpenTarget } from '../../../../../workbench/services/editor/common/editorService.js';
import { EditorInputSerializers } from '../../../../../workbench/services/editor/common/editorInputSerializer.js';
import type { IResourceEditorInput } from '../../../../../workbench/common/editor.js';
import { ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { SessionsChatResponseFileChangesProvider } from '../../../../../workbench/contrib/sessions/browser/chat/sessionTurnChanges.js';
import type { IChatResponseFileChangesProvider } from '../../../../../workbench/contrib/chat/browser/chatResponseFileChangesService.js';
import { LocalChatSessionUri } from '../../../../../workbench/contrib/chat/common/model/chatUri.js';
import type { IChatListItem } from '../../../../../workbench/contrib/chat/common/model/chatViewModel.js';
import type { ChatWidgetModel } from '../../../../../workbench/contrib/sessions/browser/chat/chatWidgetModel.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { SessionChangesService } from '../../../../../workbench/contrib/sessionChanges/browser/sessionChangesService.js';
import { ISessionChangesService } from '../../../../../workbench/services/sessions/common/sessionChangesService.js';
import { SessionChangesEditorInput } from '../../../../../workbench/contrib/sessionChanges/browser/sessionChangesEditorInput.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { createSessionFileChange, matchesSessionFileChange, SessionChangesetOperationScope, SessionChangesetOperationStatus } from '../../../../../workbench/services/sessions/common/session.js';
import { IEditorGroupsService, type IEditorGroup } from '../../../../../workbench/services/editor/common/editorGroupsService.js';

suite('Session Changes opening and capture contract', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('commit candidates match the visible checkpoint repository and exact Turn capture revision', async () => {
		using services = new InstantiationService();
		const session = URI.parse('ash-session:/session?thread=thread');
		const entry = (id: string, repositoryId: string, path: string): TurnChangeDetails => ({
			summary: {
				sessionId: 'session', threadId: 'thread', changeSetId: id, turnId: 'turn', repositoryId,
				revision: 3, captureState: 'sealed', messageState: 'unconfigured', commitState: 'idle', committedPaths: [],
				statistics: { files: 1, additions: 1, deletions: 0 }, dependencies: [], externalDependencyPaths: [], warnings: [], conflictPaths: [],
			},
			files: [{ path, kind: 'added', binary: false, additions: 1, deletions: 0 }],
		});
		const repo = entry('visible', 'repo', 'main.ts');
		const otherRepo = entry('other-repo', 'other', 'main.ts');
		const reverted = entry('reverted', 'repo', 'reverted.ts');
		const records = [repo, otherRepo, reverted];
		const change = (record: TurnChangeDetails) => createSessionFileChange(record.summary, record.files[0]!);
		services.registerInstance(IEditorService, {} as IEditorService);
		services.registerInstance(IEditorGroupsService, { groups: [] } as unknown as IEditorGroupsService);
		services.registerInstance(IDecorationsService, { registerDecorationsProvider: () => toDisposable(() => { }) } as unknown as IDecorationsService);
		services.registerInstance(ISessionsManagementService, {
			...testSessionLookup,
			sessions: [createSession({ title: 'Session', status: 'active', nextApprovalMode: 'manual', sessionId: 'session', chats: [{ origin: { type: 'root' }, status: 'active', threadId: 'thread' }] })],
		} as unknown as ISessionsManagementService);
		services.registerInstance(IQuickInputService, { input: async () => assert.fail('Mixed repositories must not open a message prompt') } as unknown as IQuickInputService);
		services.registerInstance(IChatService, {
			listTurnChanges: async () => records.map(item => item.summary),
			readTurnChange: async (_session: string, _thread: string, id: string) => records.find(item => item.summary.changeSetId === id)!,
		} as unknown as IChatService);
		using service = services.createInstance(SessionChangesService);
		const checkpoint = createThreadChangeFileResource('session', 'thread', 'checkpoint', 'repo', 'main.ts');
		assert.deepEqual((await service.resolveCommitCandidates(session, [checkpoint.with({ query: `${checkpoint.query}&side=after` })]))
			.map(candidate => candidate.summary.changeSetId), ['visible']);
		assert.deepEqual((await service.resolveCommitCandidates(session, [change(otherRepo).modifiedUri]))
			.map(candidate => candidate.summary.changeSetId), ['other-repo']);
		assert.deepEqual(await service.resolveCommitCandidates(session, [change({ ...repo, summary: { ...repo.summary, revision: 2 } }).modifiedUri]), []);
		await assert.rejects(service.previewSelectedFiles(session, CancellationToken.None, [change(repo), change(otherRepo)]), /one repository/u);
	});

	test('deleted file identity matches both comparison sides but never another capture or conversation', () => {
		const change = {
			file: { path: 'src/deleted.ts', kind: 'deleted' },
			summary: { sessionId: 'session', threadId: 'thread', changeSetId: 'turn', revision: 7 },
		} as Pick<TurnChangeDetails, 'summary'> & { file: TurnChangeDetails['files'][number]; };
		const normalized = createSessionFileChange(change.summary, change.file);
		const resource = normalized.uri;
		assert.equal(resource.toString(), 'ash-turn-diff:/turn/src/deleted.ts?session=session&thread=thread&revision=7');
		for (const side of ['', '&side=before', '&side=after']) {
			assert.equal(matchesSessionFileChange(normalized, resource.with({ query: resource.query + side })), true);
		}
		for (const query of [
			'session=session&thread=thread&revision=6',
			'session=other&thread=thread&revision=7',
			'session=session&thread=other&revision=7',
			resource.query + '&side=unknown',
		]) {
			assert.equal(matchesSessionFileChange(normalized, resource.with({ query })), false);
		}
		assert.equal(matchesSessionFileChange(normalized, resource.with({ path: '/turn/src/other.ts' })), false);
	});

	test('keeps a selected capture across serialization, preserves reveal options and invalidates count decorations', async () => {
		using services = new InstantiationService();
		let provider: IDecorationsProvider | undefined;
		let providerDisposed = false;
		const opened: { input: IResourceEditorInput; options?: EditorOpenOptions; group?: EditorOpenTarget; }[] = [];
		const editorGroup = { id: 'group', get inputs() { return opened.map(request => request.input); } } as unknown as IEditorGroup;
		services.registerInstance(IEditorGroupsService, { groups: [editorGroup] } as unknown as IEditorGroupsService);
		services.registerInstance(IDecorationsService, {
			registerDecorationsProvider: value => { provider = value; return toDisposable(() => { providerDisposed = true; }); },
		} as IDecorationsService);
		services.registerInstance(IEditorService, {
			onDidActiveEditorChange: Event.None,
			openEditor: async (input, options, group) => { opened.push({ input, options, group }); },
		} as IEditorService);
		services.registerInstance(ISessionsManagementService, {
			...testSessionLookup,
			sessions: [createSession({ title: 'Session', status: 'active', nextApprovalMode: 'manual', sessionId: 'session', chats: [{ origin: { type: 'root' }, status: 'active', threadId: 'thread' }] })],
		} as unknown as ISessionsManagementService);
		const details: TurnChangeDetails = {
			summary: {
				sessionId: 'session', threadId: 'thread', changeSetId: 'capture', turnId: 'turn', repositoryId: 'repo',
				revision: 3, captureState: 'sealed', messageState: 'unconfigured', commitState: 'idle', committedPaths: [],
				statistics: { files: 1, additions: 0, deletions: 2 }, dependencies: [], externalDependencyPaths: [], warnings: [], conflictPaths: []
			},
			files: [{ path: 'deleted.ts', kind: 'deleted', binary: false, additions: 0, deletions: 2 }],
		};
		const prepared: unknown[] = [];
		let currentDetails = details;
		services.registerInstance(IQuickInputService, { input: async () => 'Delete file' } as unknown as IQuickInputService);
		services.registerInstance(IChatService, {
			readTurnChange: async () => currentDetails,
			readTurnChangeFile: async () => ({ path: 'deleted.ts', binary: false, truncated: false, before: 'deleted' }),
			prepareTurnCommit: async (_session: string, _thread: string, selections: unknown, message: string) => {
				prepared.push({ selections, message });
				return { commitId: 'prepared', targetBranch: 'main', message, files: details.files, warnings: [] };
			},
			readTurnCommitFile: async () => ({ binary: false, truncated: false, before: 'deleted', after: undefined }),
		} as unknown as IChatService);
		using service = services.createInstance(SessionChangesService);
		const session = URI.parse('ash-session:/session?thread=thread');
		const editor = service.getChangesEditorResource(session);
		assert.equal(service.getSessionResource(editor)?.toString(), session.toString());
		assert.equal(service.getSessionResource(editor.with({ fragment: 'capture' }))?.toString(), session.toString());
		assert.equal(service.getChangesEditorResource(session.with({ fragment: 'capture' })).toString(), editor.toString());
		assert.equal(service.getSessionResource(URI.parse('file:/session')), undefined);
		const changeset = await service.resolveChangeset(session, 'capture');
		const change = changeset.changes.get()[0]!;
		assert.equal(change.uri.toString(), 'ash-turn-diff:/capture/deleted.ts?session=session&thread=thread&revision=3');
		assert.equal(change.deletions, 2);
		const viewState = { revealData: { resource: { original: change.originalUri, modified: change.modifiedUri } } };
		assert.equal(await service.openChangesEditor(session, { changesetSelection: { kind: 'id', id: 'capture' }, preserveFocus: true, viewState }, 'sideGroup'), editorGroup);
		const request = opened[0]!;
		assert.equal(request.group, 'sideGroup');
		assert.equal(request.options?.preserveFocus, true);
		assert.equal(request.options?.forceReload, true);
		assert.equal(request.options?.viewState, viewState);
		const restored = EditorInputSerializers.deserialize(JSON.parse(JSON.stringify(EditorInputSerializers.serialize(request.input)))) as SessionChangesEditorInput;
		assert.equal(restored.resource.toString(), editor.toString());
		assert.deepEqual(restored.changesetSelection, { kind: 'id', id: 'capture' });
		using modelChanged = new Emitter<void>();
		let detailReads = 0;
		const model = {
			host: { chat: { get: () => ({ changesets: { get: () => [changeset] } }) } },
			sessionId: 'session', threadId: 'thread', composerGeneration: 0, changeSets: [details.summary],
			requestTurnChangeDetails: () => { detailReads++; return currentDetails; },
			turnChangeDetails: () => currentDetails, onDidChange: modelChanged.event,
		};
		services.registerInstance(ISessionChangesService, service);
		services.registerInstance(INotificationService, {
			error: (error: unknown) => assert.fail(String(error)),
		} as unknown as INotificationService);
		const responseChanges = services.createInstance(SessionsChatResponseFileChangesProvider, model as unknown as ChatWidgetModel);
		const responseProvider: IChatResponseFileChangesProvider = responseChanges;
		assert.equal(responseProvider.getChangesForRequest(URI.parse('file:/session'), 'turn'), undefined);
		assert.equal(responseProvider.getChangesForRequest(LocalChatSessionUri.forSession('session', 'other'), 'turn'), undefined);
		assert.equal(responseProvider.getChangesForRequest(LocalChatSessionUri.forSession('session', 'thread'), 'missing'), undefined);
		const diffs = responseProvider.getChangesForRequest(LocalChatSessionUri.forSession('session', 'thread'), 'turn')!;
		let observedFiles = 0;
		using observeDiffs = autorun(reader => { observedFiles = diffs.read(reader).length; });
		assert.equal(observedFiles, 1);
		assert.deepEqual(diffs.get().map(diff => ({
			original: diff.originalURI.toString(), modified: diff.modifiedURI.toString(), snapshot: diff.modifiedSnapshotURI?.toString(),
			added: diff.added, removed: diff.removed, deleted: diff.isDeleted, final: diff.isFinal,
		})), [{ original: change.originalUri.toString(), modified: change.uri.toString(), snapshot: change.modifiedUri.toString(), added: 0, removed: 2, deleted: true, final: true }]);
		const prompt: IChatListItem = {
			id: 'prompt', type: 'userMessage', text: 'Delete file', transient: false,
			requestSource: { sessionId: 'session', threadId: 'thread', turnId: 'turn', itemId: 'prompt' },
		};
		detailReads = 0;
		const turn = responseChanges.getChangesForPrompt(prompt, 'summary');
		assert.ok(turn);
		assert.deepEqual({ files: turn.files, insertions: turn.insertions, deletions: turn.deletions, fileDiffs: turn.fileDiffs }, { files: 1, insertions: 0, deletions: 2, fileDiffs: [] });
		assert.equal(detailReads, 0);
		const file = responseChanges.getChangesForPrompt(prompt, 'files')?.fileDiffs[0];
		assert.equal(detailReads, 1);
		assert.equal(file?.path, 'deleted.ts');
		await file?.review();
		assert.deepEqual((opened[1]?.input as SessionChangesEditorInput).changesetSelection, { kind: 'id', id: 'capture' });
		assert.deepEqual(opened[1]?.options?.viewState, viewState);
		await turn.review();
		const turnInput = EditorInputSerializers.deserialize(JSON.parse(JSON.stringify(EditorInputSerializers.serialize(opened[2]!.input)))) as SessionChangesEditorInput;
		assert.deepEqual(turnInput.changesetSelection, { kind: 'turn', turnId: 'turn' });
		assert.equal(opened[2]?.options?.viewState, undefined);
		const replySource = { sessionId: 'session', threadId: 'thread', turnId: 'turn' };
		const replyFile = responseChanges.getChangesForResponse(replySource)?.fileDiffs[0];
		assert.equal(replyFile?.deletions, 2);
		const signal = new AbortController().signal;
		assert.deepEqual(await replyFile?.preview?.read(signal), { beforeContent: 'deleted', afterContent: '' });
		currentDetails = { ...details, summary: { ...details.summary, revision: 4 } };
		modelChanged.fire();
		assert.equal(observedFiles, 0);
		assert.deepEqual(responseChanges.getChangesForResponse(replySource)?.fileDiffs, []);
		await assert.rejects(replyFile!.preview!.read(signal));
		await replyFile?.review();
		assert.equal(opened.length, 3);
		currentDetails = details;
		modelChanged.fire();
		assert.equal(observedFiles, 1);
		model.changeSets = [{ ...details.summary, statistics: { files: 0, additions: 0, deletions: 0 } }];
		modelChanged.fire();
		assert.equal(observedFiles, 0);
		model.changeSets = [details.summary];
		modelChanged.fire();
		model.composerGeneration++;
		modelChanged.fire();
		assert.equal(observedFiles, 0);
		await file?.review();
		await turn.review();
		assert.equal(opened.length, 3);

		await assert.rejects(service.openChangesEditor(URI.parse('ash-session:/session?thread=missing')));
		assert.equal(opened.length, 3);
		assert.deepEqual(changeset.operations.get().map(operation => ({ id: operation.id, scopes: operation.scopes, status: operation.status })), [{ id: 'preview', scopes: [SessionChangesetOperationScope.Changeset, SessionChangesetOperationScope.Resource], status: SessionChangesetOperationStatus.Idle }]);
		await changeset.invokeOperation('preview', { kind: 'resource', resource: change.modifiedUri });
		assert.deepEqual(prepared, [{ selections: [{ changeSetId: 'capture', expectedRevision: 3, paths: ['deleted.ts'] }], message: 'Delete file' }]);
		assert.equal(opened[3]?.input.resource.scheme, 'ash-multi-diff');
		currentDetails = { ...details, summary: { ...details.summary, captureState: 'open', revision: 4 } };
		const unsealed = await service.resolveChangeset(session, 'capture');
		assert.equal(unsealed.operations.get()[0]?.status, SessionChangesetOperationStatus.Disabled);
		await assert.rejects(unsealed.invokeOperation('preview'), /sealed file changes/u);
		assert.equal(prepared.length, 1);
		for (const [commitState, committedPaths, conflictPaths, expected] of [
			['queued', ['a', 'b'], [], SessionChangesetOperationStatus.Running],
			['queued', ['a', 'deleted.ts'], [], SessionChangesetOperationStatus.Disabled],
			['recoveryUnavailable', [], ['a', 'deleted.ts'], SessionChangesetOperationStatus.Disabled],
			['recoveryUnavailable', [], ['a', 'b'], SessionChangesetOperationStatus.Idle],
			['partiallyCommitted', ['a', 'deleted.ts'], [], SessionChangesetOperationStatus.Disabled],
			['partiallyCommitted', ['a', 'b'], [], SessionChangesetOperationStatus.Idle],
		] as const) {
			currentDetails = { ...details, summary: { ...details.summary, commitState, committedPaths, conflictPaths } };
			assert.equal((await service.resolveChangeset(session, 'capture')).operations.get()[0]?.status, expected);
		}
		const changed: string[][] = [];
		using listener = provider!.onDidChange(resources => changed.push(resources.map(resource => resource.toString())));
		service.setChangesCount(editor, 1);
		assert.deepEqual(await provider!.provideDecorations(editor, CancellationToken.None), { letter: '1', tooltip: '1 changed files' });
		service.setChangesCount(editor, undefined);
		assert.equal(await provider!.provideDecorations(editor, CancellationToken.None), undefined);
		assert.deepEqual(changed, [[editor.toString()], [editor.toString()]]);
		service.dispose();
		assert.equal(providerDisposed, true);
	});
});
