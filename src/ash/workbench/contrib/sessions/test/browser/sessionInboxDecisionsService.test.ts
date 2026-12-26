import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { suite, test } from 'mocha';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Event } from '../../../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { observableValue } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import type { IAgentDecisionsRequest } from '../../../../../platform/agentHost/common/agentDecisions.js';
import type { IAgentConnection } from '../../../../../platform/agentHost/common/agentService.js';
import type { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { IWorkbenchEnvironmentService } from '../../../../services/environment/common/environmentService.js';
import type { IChatEntitlementService } from '../../../../services/chat/common/chatEntitlementService.js';
import type { IChatService } from '../../../../services/chat/common/chatService.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { BrowserStorageService } from '../../../../services/storage/browser/storageService.js';
import type { IUserDataProfileService } from '../../../../services/userDataProfile/common/userDataProfile.js';
import { SessionInboxDecisionsService, inboxPrioritiesFile } from '../../browser/sessionInboxDecisionsService.js';
import { editInboxPriorities } from '../../browser/sessionInboxPrioritiesActions.js';
import type { ISessionsListModelService } from '../../browser/sessionsListModelService.js';
import { type IInboxNotificationsService, type IInboxSessionRow, InboxNotificationPriority } from '../../common/inboxNotificationsService.js';
import { SESSIONS_LIST_NEEDS_YOU_SETTING } from '../../common/sessionConfig.js';
import { getSessionInboxActivity } from '../../common/sessionInbox.js';
import { ISessionInboxDecisionsService, parseInboxFocusAreas } from '../../common/sessionInboxDecisions.js';
import { createSession } from '../../common/sessionModel.js';
import type { ISessionsManagementService } from '../../common/sessionsManagement.js';

const settle = () => new Promise<void>(resolve => setImmediate(resolve));

class Fixture extends Disposable {
	readonly files = this._register(new FileService());
	readonly environment = { userHome: URI.file('/profile') } as IWorkbenchEnvironmentService;
	readonly file = inboxPrioritiesFile(this.environment)!;
	readonly storage: BrowserStorageService;
	readonly rows = observableValue<readonly IInboxSessionRow[]>(this, []);
	readonly calls: IAgentDecisionsRequest[] = [];
	readonly reads: string[] = [];
	readonly sessions = new Map<string, ReturnType<typeof createSession>>();
	message = 'Which build should ship?';
	ask: NonNullable<IAgentConnection['askDecisions']> = async request => {
		this.calls.push(request);
		return {
			model: 'test', answers: request.questions.map(q => q.kind === 'boolean'
				? { kind: 'boolean', name: q.name, probability: 0.91 }
				: { kind: 'choice', name: q.name, confidence: 0.82, tied: false, value: '0', probabilities: [] })
		};
	};

	constructor() {
		super();
		const dom = new JSDOM('', { url: 'https://ash.test' });
		this._register(toDisposable(() => dom.window.close()));
		this.storage = this._register(new BrowserStorageService({ ownerWindow: dom.window as unknown as Window, workspaceId: 'inbox-decisions' }));
		this._register(this.files.registerProvider('file', this._register(new InMemoryFileSystemProvider())));
	}

	row(id: string, timestamp = 100, active = false): IInboxSessionRow {
		const session = createSession({
			sessionId: id, status: 'active', title: id, nextApprovalMode: 'manual',
			chats: [{
				threadId: id, status: 'active', origin: { type: 'root' }, updatedAt: new Date(timestamp),
				management: { status: 'completed', statusChangedAtUnixMs: timestamp }
			}],
		});
		this.sessions.set(id, session);
		return { sessionId: id, active, activity: getSessionInboxActivity(session), priority: InboxNotificationPriority.Later, timestamp } as IInboxSessionRow;
	}

	start(priorities = false, host: Partial<IAgentConnection> = { askDecisions: this.ask }) {
		return this._register(new SessionInboxDecisionsService(
			host as IAgentConnection,
			{ getValue: (key: string) => key === SESSIONS_LIST_NEEDS_YOU_SETTING || priorities, onDidChangeConfiguration: Event.None } as unknown as IConfigurationService,
			{ sentiment: { hidden: false }, onDidChangeSentiment: Event.None } as IChatEntitlementService,
			{ sessionRows: this.rows, isLoading: observableValue(this, false) } as unknown as IInboxNotificationsService,
			{ getSession: (id: string) => this.sessions.get(id) } as unknown as ISessionsManagementService,
			{ isSessionListed: () => true, onDidChange: Event.None } as unknown as ISessionsListModelService,
			{
				readThread: async (id: string) => {
					this.reads.push(id);
					if (id === 'missing') throw new Error('History unavailable');
					return {
						thread: { turns: [{ turnId: 't', status: 'completed' }] }, transcript: {
							entries: [
								{ type: 'item', turnId: 't', item: { type: 'agentMessage', text: this.message, phase: 'final_answer' } },
								{ type: 'item', turnId: 't', item: { type: 'reasoning', text: 'private' } },
							]
						}
					};
				}
			} as unknown as IChatService,
			this.storage, { currentProfile: { id: 'test' } } as IUserDataProfileService, this.environment, this.files,
		));
	}
}

suite('Session inbox decisions service', () => {
	test('does not publish a late answer after the session is put on hold', async () => {
		using fixture = new Fixture();
		const row = fixture.row('one');
		fixture.rows.set([row], undefined);
		const pending = new DeferredPromise<void>();
		let started = false;
		const service = fixture.start(false, {
			askDecisions: async request => {
				started = true;
				await pending.p;
				return fixture.ask(request, CancellationToken.None);
			}
		});
		await settle();
		assert.ok(started);
		fixture.rows.set([{ ...row, inboxState: { kind: 'hold' } }], undefined);
		await pending.complete();
		await settle();
		assert.equal(service.decisions.get().size, 0);
	});

	test('skips an invalid request but backs off other sessions after a rate limit', async () => {
		using fixture = new Fixture();
		fixture.rows.set([fixture.row('first', 3), fixture.row('second', 2), fixture.row('third', 1)], undefined);
		let calls = 0;
		const service = fixture.start(false, {
			askDecisions: async () => {
				throw { data: { kind: ++calls === 1 ? 'invalidRequest' : 'rateLimited', retryAfterMs: 5000 } };
			}
		});
		await settle();
		assert.deepEqual(fixture.reads, ['first', 'second']);
		assert.deepEqual(service.decisions.get().get('first'), { needsYou: false });
		assert.equal(service.decisions.get().has('second'), false);
	});

	test('a host without the optional capability does not load history', async () => {
		using fixture = new Fixture();
		fixture.rows.set([fixture.row('one')], undefined);
		const service = fixture.start(true, {});
		await settle();
		assert.equal(service.hasPriorities.get(), undefined);
		assert.deepEqual(fixture.reads, []);
	});

	test('serializes windows, skips unavailable history and reuses answers until activity changes', async () => {
		using fixture = new Fixture();
		fixture.rows.set([fixture.row('one'), fixture.row('missing', 200)], undefined);
		const first = fixture.start();
		const other = fixture.start();
		await settle();
		assert.equal(fixture.calls.length, 1);
		assert.deepEqual(fixture.calls[0].context, { kind: 'json', value: { title: 'one', lastMessage: fixture.message } });
		assert.equal(first.decisions.get().get('one')?.needsYou, true);
		assert.equal(other.decisions.get().get('one')?.needsYou, true);
		fixture.message = 'Released.';
		fixture.rows.set([fixture.row('one', 300)], undefined);
		assert.equal(first.decisions.get().get('one')?.needsYou, false);
		await settle();
		assert.equal(fixture.calls.length, 1);
		assert.equal(fixture.reads.filter(id => id === 'one').length, 2);
	});

	test('prioritizes the focused conversation and limits the needs-you pool', async () => {
		using fixture = new Fixture();
		fixture.rows.set(Array.from({ length: 34 }, (_, n) => fixture.row('s' + n, n + 1, n === 0)), undefined);
		fixture.start();
		await settle();
		assert.equal(fixture.reads[0], 's0');
		assert.equal(fixture.calls.length, 30);
	});

	test('creates an empty template once and reasks only the priority question on file edits', async () => {
		using fixture = new Fixture();
		const service = fixture.start(true);
		using services = new InstantiationService();
		services.registerInstance(IFileService, fixture.files);
		services.registerInstance(IWorkbenchEnvironmentService, fixture.environment);
		services.registerInstance(ISessionInboxDecisionsService, service);
		services.registerInstance(IEditorService, { openEditor: async () => { } } as unknown as IEditorService);
		await editInboxPriorities(services);
		assert.deepEqual(parseInboxFocusAreas((await fixture.files.readFile(fixture.file)).content), []);
		assert.ok(service.prioritiesHintDismissed.get());
		await fixture.files.writeFile({ resource: fixture.file, content: '# Ship' });
		await editInboxPriorities(services);
		fixture.rows.set([fixture.row('one')], undefined);
		await settle();
		assert.deepEqual(service.decisions.get().get('one'), { needsYou: true, focusArea: 'Ship' });
		await fixture.files.writeFile({ resource: fixture.file, content: '# Docs' });
		await settle();
		assert.deepEqual(fixture.calls.at(-1)?.questions.map(q => q.name), ['focusArea']);
		assert.deepEqual(service.decisions.get().get('one'), { needsYou: true, focusArea: 'Docs' });
	});
});
