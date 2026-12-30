import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { DeferredPromise } from '../../../../../../base/common/async.js';
import { isCancellationError } from '../../../../../../base/common/errors.js';
import { constObservable } from '../../../../../../base/common/observable.js';
import { URI } from '../../../../../../base/common/uri.js';
import { getSingletonServiceDescriptors } from '../../../../../../platform/instantiation/common/extensions.js';
import { InstantiationService } from '../../../../../../platform/instantiation/common/instantiationService.js';
import { ServiceCollection } from '../../../../../../platform/instantiation/common/serviceCollection.js';
import { IAgentsChatPartFrame } from '../../../../../browser/parts/chat/chatHostPart.js';
import { TestWorkspaceService } from '../../../../../services/configuration/test/common/testServices.js';
import type { IEditorService } from '../../../../../services/editor/common/editorService.js';
import { ISessionHost, SessionBinding } from '../../../../../services/sessions/browser/sessionHost.js';
import { IViewsService } from '../../../../../services/views/common/viewsService.js';
import { IAgentsChatPartService } from '../../../browser/agentsView/agentsChatPart.js';
import { getEditorWindowComposerTarget } from '../../../browser/editorWindow/editorWindowComposerFolders.js';
import '../../../browser/editorWindow/editorWindowSessions.contribution.js';
import { IEditorWindowSessionsPresenterService, type IEditorWindowSessionsPresenter } from '../../../browser/editorWindow/editorWindowSessionsPresenter.js';
import { getEditorWindowSessionsSingletons } from '../../../browser/editorWindow/editorWindowSessionsServices.js';
import { createSession } from '../../../common/sessionModel.js';
import { ISessionsManagementService } from '../../../common/sessionsManagement.js';

function createPresenter(id: string, calls: string[]): IEditorWindowSessionsPresenter {
	const session = createSession({
		sessionId: id, providerId: 'local', title: id, status: 'active', nextApprovalMode: 'manual',
		chats: [{ threadId: id, status: 'active', origin: { type: 'root' } }],
	});
	const binding = new SessionBinding(() => undefined);
	binding.show({ kind: 'session', active: { session, threadId: id } });
	return {
		id, selectedChatBinding: constObservable(binding),
		async captureActiveDraft() { calls.push('capture ' + id); return undefined; },
		appendToDraft(text) { calls.push(text + ' ' + id); },
		addContext() { calls.push('context ' + id); },
		focus() { calls.push('focus ' + id); },
		async startVoiceConversation() { calls.push('voice ' + id); },
	};
}

function createServices(views: Partial<IViewsService>) {
	const registrations = new ServiceCollection(...getEditorWindowSessionsSingletons());
	registrations.set(ISessionsManagementService, {} as ISessionsManagementService);
	registrations.set(IViewsService, views as IViewsService);
	return new InstantiationService(registrations);
}

suite('Editor window sessions', () => {
	test('the window resolves its main host by identity without creating the Chat frame or view', async () => {
		const descriptors = getEditorWindowSessionsSingletons();
		const workbench = new Map(getSingletonServiceDescriptors());
		for (const [id, descriptor] of descriptors) {
			assert.equal(descriptor, workbench.get(id), id.description);
		}
		assert.equal(descriptors.get(IAgentsChatPartFrame)?.supportsDelayedInstantiation, true);
		assert.equal(descriptors.get(ISessionHost)?.supportsDelayedInstantiation, false);
		using services = createServices({});
		const host = services.get(ISessionHost);
		const part = services.get(IAgentsChatPartService);
		assert.equal(part.mainWindowHost, host);
		assert.equal(host.content.get().kind, 'empty');
		assert.equal(await services.get(IEditorWindowSessionsPresenterService).captureActiveDraft(), undefined);
		await part.closeAllChats();
	});

	test('selection, draft and voice follow the last live presenter, including repeated registrations', async () => {
		const calls: string[] = [];
		const first = createPresenter('first', calls);
		const second = createPresenter('second', calls);
		using services = createServices({
			openView: (async (id: string) => id === first.id ? first : second) as IViewsService['openView'],
		});
		const host = services.get(ISessionHost);
		const presenters = services.get(IEditorWindowSessionsPresenterService);
		using original = presenters.registerPresenter(first);
		using temporary = presenters.registerPresenter(second);
		using repeated = presenters.registerPresenter(first);
		original.dispose();
		assert.equal(host.chat.get()?.threadId, 'first');
		await presenters.captureActiveDraft();
		repeated.dispose();
		assert.equal(host.chat.get()?.threadId, 'second');
		await presenters.appendToActiveDraft('append');
		await presenters.startVoiceConversation();
		assert.deepEqual(calls, ['capture first', 'append second', 'focus second', 'voice second']);
		temporary.dispose();
		assert.equal(host.content.get().kind, 'empty');
	});

	test('a replacement under the same view ID cannot receive a pending draft', async () => {
		const calls: string[] = [];
		const opening = new DeferredPromise<IEditorWindowSessionsPresenter>();
		using services = createServices({ openView: (() => opening.p) as IViewsService['openView'] });
		const presenters = services.get(IEditorWindowSessionsPresenterService);
		using previous = presenters.registerPresenter(createPresenter('chat', calls));
		const applying = presenters.appendToActiveDraft('private draft');
		previous.dispose();
		const replacement = createPresenter('chat', calls);
		using next = presenters.registerPresenter(replacement);
		await opening.complete(replacement);
		await assert.rejects(applying, isCancellationError);
		assert.deepEqual(calls, []);
	});

	test('new drafts use the primary editor folder, then the first current workspace folder', () => {
		const folders = ['first', 'second'].map((name, index) => ({ name, index, id: name, uri: URI.file('/' + name) }));
		using workspace = new TestWorkspaceService({ id: 'multi', folders });
		const editor = {
			resource: URI.parse('diff:comparison'),
			original: { resource: URI.file('/first/file.ts') },
			modified: { resource: URI.file('/second/file.ts') },
		};
		const editors = { activeEditor: editor } as unknown as IEditorService;
		assert.deepEqual(getEditorWindowComposerTarget(workspace, editors), { type: 'local', root: folders[1]!.uri.fsPath });
		editor.modified.resource = URI.file('/outside/file.ts');
		assert.deepEqual(getEditorWindowComposerTarget(workspace, editors), { type: 'local', root: folders[0]!.uri.fsPath });
		workspace.updateWorkspace({ id: 'empty' });
		assert.equal(getEditorWindowComposerTarget(workspace, editors), undefined);
	});
});
