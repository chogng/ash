import { testSessionLookup } from '../../../../../workbench/contrib/sessions/test/browser/testSessionLookup.js';
import { openAutomationToolResult } from '../../browser/openAutomationToolResult.js';
import '../../browser/automations.contribution.js';
import { migrateSettings } from '../../../../../workbench/services/configuration/browser/configuration.js';
import '../../../titlebarBreadcrumbs/browser/titlebarBreadcrumbs.contribution.js';
import { IProjectsViewService } from '../../../../../workbench/contrib/sessions/browser/projects/projectsView.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { IMenuService, isMenuItem, MenusRegistry } from '../../../../../platform/actions/common/actions.js';
import { URI } from '../../../../../base/common/uri.js';
import { codeConversationWorkspaceKey } from '../../../../../workbench/contrib/sessions/common/codeConversationDefaults.js';
import { ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { SHOW_ASH_CHAT_COMMAND } from '../../../../../workbench/services/sessions/common/chatWorkspace.js';
import { ISessionsService } from '../../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { readNewChatDraftState } from '../../../../../workbench/contrib/sessions/common/newChatDraftState.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { Event } from '../../../../../base/common/event.js';
import { ISessionsListModelService, SessionsListModelService } from '../../../../../workbench/contrib/sessions/browser/sessionsListModelService.js';
import { IAgentConnection } from '../../../../../platform/agentHost/common/agentService.js';
import { expect } from '@playwright/test';
import { useBrowserTests } from '../../../../../../../test/unit/browser/context.js';
import { JSDOM } from 'jsdom';
import { browserEnvironment } from '../../../../../editor/test/browser/testEditorDom.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { Emitter } from '../../../../../base/common/event.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { observableValue } from '../../../../../base/common/observable.js';
import type { Automation, AutomationDefinition, AutomationRun, IAutomationBackendService } from '../../../../../platform/automations/common/automation.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { INotificationService, Severity } from '../../../../../platform/notification/common/notification.js';
import { TestNotificationService } from '../../../../../workbench/services/notification/test/common/testNotificationService.js';
import { IAutomationService } from '../../../../../workbench/services/automation/common/automationService.js';
import { SessionsProvidersService, ISessionsProvidersService } from '../../../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import type { ISessionsProvider } from '../../../../../workbench/contrib/sessions/common/sessionsProvider.js';
import { AgentHostAutomationStore } from '../../../../../workbench/contrib/sessions/providers/agentHost/browser/agentHostAutomationStore.js';
import { ProviderAutomationService } from '../../../../../workbench/contrib/sessions/browser/automations/providerAutomationService.js';
import { AutomationRunner } from '../../../../../workbench/contrib/sessions/browser/automations/automationRunner.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { ContextKeyService, IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { CustomViewService } from '../../../../services/customView/browser/customViewService.js';
import { ICustomViewService } from '../../../../../workbench/contrib/sessions/browser/customView.js';
import { NullLoggerService } from '../../../../../platform/log/common/log.js';
import { BrowserStorageService } from '../../../../../workbench/services/storage/browser/storageService.js';
import { WorkbenchContributionsRegistry, WorkbenchPhase } from '../../../../../workbench/common/contributions.js';
import { ViewsRegistry } from '../../../../../workbench/common/views.js';
import { SessionsViewRegistry } from '../../../../common/views.js';
import { CommandService } from '../../../../../workbench/services/commands/common/commandService.js';
import { MenuService } from '../../../../../platform/actions/common/menuService.js';
import { Menus } from '../../../../../workbench/contrib/sessions/browser/menus.js';
import { StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { SCHEDULED_CUSTOM_VIEW_ID } from '../../../../../workbench/contrib/sessions/browser/automationsConstants.js';
import '../../../sessions/browser/sessions.contribution.js';
import { AutomationSessionsListingContribution } from '../../../sessions/browser/automationSessionsListing.js';
import { IChatService } from '../../../../../workbench/services/chat/common/chatService.js';
import { scheduledTaskState } from '../../../sessions/browser/views/scheduledTask.js';
import { AutomationsCardsWidget, AutomationsCustomViewContribution } from '../../../sessions/browser/views/automationsView.js';
import { registerAutomationsAccessibility } from '../../../sessions/browser/views/automationsAccessibility.js';
import { automationPlanStatus } from '../../../sessions/browser/views/automationCataloguePresentation.js';
import { AccessibleViewType } from '../../../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { ILayoutService } from '../../../../../platform/layout/browser/layoutService.js';
import { IChatWidgetService, type IChatWidget } from '../../../../../workbench/contrib/chat/browser/chat.js';
import { ISessionPrimaryProviderServices, ISessionProviderScopeService, type ISessionProviderServices } from '../../../../../workbench/contrib/sessions/browser/sessionProviderScope.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { InMemoryConfigurationService } from '../../../../../platform/configuration/common/inMemoryConfigurationService.js';
import { IAutomationDialogService } from '../../../../../workbench/contrib/chat/common/automations/automationDialogService.js';
import { IAutomationRunner } from '../../../../../workbench/contrib/chat/common/automations/automationRunner.js';
import { IChatSessionNavigationService } from '../../../../../workbench/services/chat/common/chatSessionNavigationService.js';
import { IAgentWindowService } from '../../../../../workbench/services/sessions/common/agentWindowService.js';

function fixture() {
	const resources = new DisposableStore();
	const services = resources.add(new InstantiationService());
	services.registerInstance(ISessionPrimaryProviderServices, {
		models: { onDidChangeModels: Event.None, listModelCatalog: async () => [] },
	} as unknown as ISessionProviderServices);
	services.registerInstance(IAgentWindowService, {} as IAgentWindowService);
	services.registerInstance(IContextMenuService, {} as IContextMenuService);
	services.registerInstance(IMenuService, { getMenuActions: () => [] } as unknown as IMenuService);
	services.registerInstance(IProjectsViewService, {
		state: observableValue('projects', { projects: [{ id: 'brief', name: 'Briefings' }], hasLoaded: true }),
	} as unknown as IProjectsViewService);
	const registry = resources.add(new SessionsProvidersService());
	services.registerInstance(IConfigurationService, resources.add(new InMemoryConfigurationService()));
	services.registerInstance(ISessionsProvidersService, registry);
	const facade = resources.add(services.createInstance(ProviderAutomationService));
	services.registerInstance(IAutomationService, facade);
	const errors: string[] = [];
	const notifications = resources.add(new TestNotificationService());
	resources.add(notifications.model.onDidAdd(item => {
		if (item.severity === Severity.Error) errors.push(String(item.message));
	}));
	services.registerInstance(INotificationService, notifications);
	function host(id: string) {
		const changed = resources.add(new Emitter<void>());
		const connection = observableValue<'connecting' | 'connected' | 'disconnected'>(id, 'connected');
		let plans: Automation[] = [{
			id: 'same-id',
			revision: 1,
			status: 'enabled',
			createdAt: 1,
			updatedAt: 1,
			nextRunAt: null,
			definition: {
				title: id,
				prompt: 'Review changes',
				directory: '/saved',
				session: { type: 'new' },
				schedule: { type: 'interval', anchor: 1, minutes: 60 }
			}
		}];
		let history: AutomationRun[] = [];
		const records = new Map<string, AutomationRun>();
		const saves: AutomationDefinition[] = [];
		const requests: string[] = [];
		const stops: string[] = [];
		const reads: string[] = [];
		const backend: IAutomationBackendService = {
			supportsChatSchedules: id === LOCAL_AGENT_HOST_PROVIDER_ID,
			onDidChange: changed.event,
			preview: async () => [],
			readResult: async () => ({ output: '', files: [] }),
			list: async () => plans,
			save: async (id, revision, definition, status) => {
				saves.push(definition);
				const plan = { ...plans[0]!, id, revision: revision + 1, definition, status };
				plans = [plan];
				changed.fire();
				return plan;
			},
			delete: async () => {
				plans = [];
				changed.fire();
			},
			run: async id => {
				requests.push(id);
				const value = {
					id: 'run',
					automationId: id,
					revision: plans[0]!.revision,
					definition: plans[0]!.definition,
					turnId: null,
					status: 'pending' as const,
					scheduledAt: 1,
					startedAt: null,
					finishedAt: null,
					sessionId: null,
					threadId: null,
					message: null
				};
				history = [value];
				records.set(value.id, value);
				changed.fire();
				return value;
			},
			runs: async () => history,
			getRun: async id => {
				reads.push(id);
				const run = records.get(id);
				if (!run) throw new Error('Run unavailable');
				return run;
			},
			stop: async id => {
				stops.push(id);
				const value = { ...history[0]!, status: 'stopped' as const };
				history = [value];
				records.set(value.id, value);
				changed.fire();
				return value;
			},
		};
		const scope = resources.add(new InstantiationService());
		scope.registerInstance(IAgentConnection, { automation: backend } as IAgentConnection);
		const store = resources.add(scope.createInstance(AgentHostAutomationStore, id, connection));
		const registration = resources.add(registry.registerProvider({ id, label: id, order: 0, automations: store } as unknown as ISessionsProvider));
		return {
			backend,
			store,
			changed,
			connection,
			registration,
			saves,
			requests,
			stops,
			reads,
			setPlans(value: Automation[]) { plans = value; },
			setHistory(value: AutomationRun[]) {
				history = value;
				for (const run of value) records.set(run.id, run);
			},
			setRun(value: AutomationRun) { records.set(value.id, value); },
		};
	}
	return { resources, services, registry, facade, host, errors };
}

test('scheduled task notifications migrate explicit result preferences and preserve an existing mode', async () => {
	const success = 'sessions.automations.notifyOnSuccess';
	const failure = 'sessions.automations.notifyOnFailure';
	const notifications = 'sessions.automations.notifications';
	const onError = (error: unknown): never => { throw error; };
	for (const [previous, mode] of [
		[{ [failure]: false }, 'needsInput'],
		[{ [success]: false }, 'needsInput'],
		[{ [success]: true, [failure]: false }, 'always'],
		[{ [success]: false, [failure]: true }, 'always'],
		[{ [success]: false, [failure]: false }, 'needsInput'],
		[{ [success]: true, [failure]: true, [notifications]: 'off' }, 'off'],
	] as const) {
		const migrated = await migrateSettings(JSON.stringify(previous), onError);
		assert.deepEqual(JSON.parse(migrated), { [notifications]: mode });
		assert.equal(await migrateSettings(migrated, onError), migrated);
	}
});

test('Tool results open on the originating provider and ignore stale navigation after refresh', async () => {
	const value = fixture();
	try {
		value.host('one');
		const second = value.host('two');
		const opened: string[] = [];
		value.services.registerInstance(IAutomationDialogService, {
			_serviceBrand: undefined,
			async showAutomationDialog({ existing }) {
				assert.ok(existing);
				opened.push(existing.target.providerId);
				return undefined;
			},
		});
		await openAutomationToolResult(value.services, 'two', 'same-id', () => { });
		await assert.rejects(openAutomationToolResult(value.services, 'one', 'same-id', () => { throw new Error('Navigation changed'); }), /Navigation changed/);
		second.registration.dispose();
		await assert.rejects(openAutomationToolResult(value.services, 'two', 'same-id', () => { }));
		assert.deepEqual(opened, ['two']);
	} finally { value.resources.dispose(); }
});

test('Automations routes provider-scoped identities and never falls back after disconnect or removal', async () => {
	const value = fixture();
	try {
		const first = value.host('one');
		const second = value.host('two');
		await value.facade.refresh();
		const [a, b] = value.facade.automations.get();
		assert.notEqual(a!.id, b!.id);
		assert.equal(value.facade.automations.get().length, 2);
		first.connection.set('disconnected', undefined);
		assert.equal(value.facade.canCreateAutomation('one'), false);
		assert.equal(value.facade.canRunAutomation(a!.id), false);
		await assert.rejects(value.facade.runAutomation(a!.id), /owning execution host/);
		assert.deepEqual(second.requests, []);
		first.registration.dispose();
		await assert.rejects(async () => value.facade.runAutomation(a!.id), /owning provider/);
		assert.deepEqual(second.requests, []);
	} finally { value.resources.dispose(); }
});

test('Stale host reads cannot replace the catalogue after disconnect; reconnect reads it again', async () => {
	const value = fixture();
	try {
		const host = value.host('one');
		await host.store.refresh();
		const original = host.backend.list;
		const pending = new DeferredPromise<readonly Automation[]>();
		host.backend.list = () => pending.p;
		const reading = host.store.refresh();
		host.connection.set('disconnected', undefined);
		await pending.complete([]);
		await reading;
		assert.equal(host.store.catalogueState.get(), 'unavailable');
		assert.equal(host.store.automations.get().length, 1);
		host.backend.list = original;
		host.connection.set('connected', undefined);
		await host.store.refresh();
		assert.equal(host.store.catalogueState.get(), 'ready');
		assert.equal(host.store.automations.get()[0]?.name, 'one');
		const obsolete = new DeferredPromise<readonly Automation[]>();
		host.backend.list = () => obsolete.p;
		const reconnecting = host.store.refresh();
		host.connection.set('disconnected', undefined);
		host.backend.list = original;
		host.connection.set('connected', undefined);
		await obsolete.complete(await original());
		await reconnecting;
		assert.equal(host.store.catalogueState.get(), 'ready');
		assert.equal(host.store.automations.get()[0]?.name, 'one');
	} finally { value.resources.dispose(); }
});

test('Reviewed edits reject changed revisions and changes cannot transfer an automation to another provider', async () => {
	const value = fixture();
	try {
		const host = value.host('one');
		await host.store.refresh();
		const captured = host.store.automations.get()[0]!;
		await assert.rejects(value.facade.updateAutomation(captured.id, { target: { ...captured.target, providerId: 'two' } }), /another provider/);
		host.setPlans([{
			id: 'same-id',
			revision: 2,
			status: 'enabled',
			createdAt: 1,
			updatedAt: 2,
			nextRunAt: null,
			definition: {
				title: 'Changed remotely',
				prompt: captured.prompt,
				directory: captured.target.directory,
				session: captured.target.session,
				schedule: captured.schedule
			}
		}]);
		await host.store.refresh();
		const result = await value.facade.updateAutomationIfUnchanged(captured.id, { name: 'Overwrite' }, captured);
		assert.equal(result.kind, 'conflict');
		assert.deepEqual(host.saves, []);
	} finally { value.resources.dispose(); }
});

test('A confirmed save completes while history is pending, and history failure cannot repeat the write', async () => {
	const value = fixture();
	const history = new DeferredPromise<readonly AutomationRun[]>();
	try {
		const host = value.host('one');
		await host.store.refresh();
		const existing = host.store.automations.get()[0]!;
		host.backend.runs = () => history.p;
		let settled = false;
		const creating = value.facade.createAutomation({ ...existing, name: 'Created once' }).then(result => { settled = true; return result; });
		await new Promise<void>(resolve => setImmediate(resolve));
		assert.equal(settled, true, 'Saving must not wait for run history');
		const created = await creating;
		assert.equal(value.facade.getAutomation(created.id)?.name, 'Created once');
		await history.error(new Error('History unavailable'));
		await assert.rejects(host.store.refresh(), /History unavailable/);
		assert.equal(value.facade.catalogueState.get(), 'ready');
		assert.equal(value.facade.historyState.get(), 'error');
		assert.equal(value.facade.canCreateAutomation('one'), true);
		assert.equal(host.store.canUpdateAutomation(created.id), true);
		assert.equal(host.saves.length, 1);
		const updated = await value.facade.updateAutomation(created.id, { name: 'Edited once' });
		assert.equal(value.facade.getAutomation(updated.id)?.name, 'Edited once');
		assert.equal(host.saves.length, 2);
	} finally {
		await history.complete([]);
		value.resources.dispose();
	}
});

test('A failed history read retains cached rows without hiding successfully read definitions', async () => {
	const value = fixture();
	try {
		const host = value.host('one');
		const original = (await host.backend.list())[0]!;
		const previous: AutomationRun = { id: 'previous', automationId: original.id, revision: original.revision, definition: original.definition, turnId: 'turn', status: 'completed', scheduledAt: 1, startedAt: 1, finishedAt: 2, sessionId: 'session', threadId: 'thread', message: null };
		host.setHistory([previous]);
		await host.store.refresh();
		host.setPlans([{ ...original, revision: 2, definition: { ...original.definition, title: 'Fresh definition' } }]);
		host.backend.runs = async () => { throw new Error('History unavailable'); };
		await assert.rejects(host.store.refresh(), /History unavailable/);
		assert.equal(host.store.automations.get()[0]?.name, 'Fresh definition');
		assert.equal(host.store.runs.get()[0]?.status, 'completed');
		assert.equal(host.store.catalogueState.get(), 'ready');
		assert.equal(host.store.historyState.get(), 'error');
	} finally { value.resources.dispose(); }
});

test('Manual dispatch observes terminal failure without duplicating catalogue notifications', async () => {
	const value = fixture();
	try {
		const host = value.host('one');
		await host.store.refresh();
		const runner = value.services.createInstance(AutomationRunner);
		const operation = runner.runOnce(host.store.automations.get()[0]!);
		assert.deepEqual(await operation.whenDispatched, { kind: 'accepted' });
		const pending = host.store.runs.get()[0]!;
		host.setHistory([{ ...(await host.backend.runs('same-id'))[0]!, status: 'failed', scheduledAt: pending.scheduledAt, startedAt: null, finishedAt: 2, sessionId: null, threadId: null, message: 'Could not create session' }]);
		await host.store.refresh();
		await operation.whenCompleted;
		assert.deepEqual(value.errors, []);
		await host.store.refresh();
		assert.equal(value.errors.length, 0);
	} finally { value.resources.dispose(); }
});

suite('Automation run observation', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	for (const status of ['completed', 'failed', 'stopped', 'skipped'] as const) {
		test(`Manual run observation finishes as ${status} after overflowing the history page`, async () => {
			const value = fixture();
			try {
				const host = value.host('one');
				await host.store.refresh();
				const operation = await host.store.runAutomation(host.store.automations.get()[0]!.id);
				const pending = (await host.backend.runs('same-id'))[0]!;
				const skipped: AutomationRun[] = Array.from({ length: 51 }, (_, index) => ({
					...pending, id: `skipped-${index}`, status: 'skipped', scheduledAt: index + 2, finishedAt: index + 2,
				}));
				host.setHistory([...skipped.slice(1), pending]);
				await host.store.refresh();
				assert.equal(host.store.runs.get().length, 51);
				host.setRun({ ...pending, status, finishedAt: 54 });
				host.setHistory(skipped.slice(1));
				host.changed.fire();
				await host.store.refresh();
				assert.equal(host.store.runs.get().some(run => run.id === operation.run.id), false);
				await operation.whenCompleted;
				assert.ok(host.reads.length > 0);
				assert.ok(host.reads.every(id => id === pending.id));
				const reads = host.reads.length;
				host.changed.fire();
				await host.store.refresh();
				assert.equal(host.reads.length, reads, 'Completion releases the run observer');
				assert.deepEqual(host.stops, []);
			} finally { value.resources.dispose(); }
		});
	}

	test('A change during an in-flight read is queried again without waiting for history', async () => {
		const value = fixture();
		const first = new DeferredPromise<AutomationRun>();
		const refreshing = new DeferredPromise<readonly AutomationRun[]>();
		void first.p.catch(() => { });
		try {
			const host = value.host('one');
			await host.store.refresh();
			let reads = 0;
			const getRun = host.backend.getRun;
			host.backend.getRun = id => ++reads === 1 ? first.p : getRun(id);
			const operation = await host.store.runAutomation(host.store.automations.get()[0]!.id);
			const pending = (await host.backend.runs('same-id'))[0]!;
			host.backend.runs = () => refreshing.p;
			host.setRun({ ...pending, status: 'completed', finishedAt: 2 });
			host.changed.fire();
			host.changed.fire();
			assert.equal(reads, 1, 'Notifications do not start concurrent reads');
			await first.complete(pending);
			await operation.whenCompleted;
			assert.equal(reads, 2, 'A notification cannot be lost behind an older response');
			await refreshing.complete([]);
			await host.store.refresh();
			assert.equal(reads, 2);
		} finally {
			value.resources.dispose();
			await first.error(new Error('Test disposed'));
			await refreshing.complete([]);
		}
	});

	test('A run can finish while catalogue and history reads fail', async () => {
		const value = fixture();
		try {
			const host = value.host('one');
			await host.store.refresh();
			const operation = await host.store.runAutomation(host.store.automations.get()[0]!.id);
			await host.store.refresh();
			const pending = (await host.backend.runs('same-id'))[0]!;
			host.backend.runs = async () => { throw new Error('History unavailable'); };
			await assert.rejects(host.store.refresh(), /History unavailable/);
			host.backend.list = async () => { throw new Error('Catalogue unavailable'); };
			await assert.rejects(host.store.refresh(), /Catalogue unavailable/);
			host.setRun({ ...pending, status: 'completed', finishedAt: 2 });
			host.changed.fire();
			await operation.whenCompleted;
			assert.deepEqual(host.stops, []);
		} finally { value.resources.dispose(); }
	});

	test('A failed run read rejects observation and releases its listeners', async () => {
		const value = fixture();
		try {
			const host = value.host('one');
			await host.store.refresh();
			const operation = await host.store.runAutomation(host.store.automations.get()[0]!.id);
			await host.store.refresh();
			let reads = 0;
			host.backend.getRun = async () => {
				reads++;
				throw new Error('Run unavailable');
			};
			const observing = assert.rejects(operation.whenCompleted, /Run unavailable/);
			host.changed.fire();
			await observing;
			host.changed.fire();
			await host.store.refresh();
			assert.equal(reads, 1);
			assert.deepEqual(host.stops, []);
		} finally { value.resources.dispose(); }
	});

	for (const ending of ['disconnect', 'dispose'] as const) {
		test(`A ${ending} ends observation during a pending read and ignores its late result`, async () => {
			const value = fixture();
			const read = new DeferredPromise<AutomationRun>();
			void read.p.catch(() => { });
			try {
				const host = value.host('one');
				await host.store.refresh();
				let reads = 0;
				host.backend.getRun = () => { reads++; return read.p; };
				const operation = await host.store.runAutomation(host.store.automations.get()[0]!.id);
				const pending = (await host.backend.runs('same-id'))[0]!;
				const observing = assert.rejects(operation.whenCompleted, /may still be active/);
				if (ending === 'disconnect') host.connection.set('disconnected', undefined);
				else host.store.dispose();
				await observing;
				await read.complete({ ...pending, status: 'completed', finishedAt: 2 });
				host.changed.fire();
				await host.store.refresh();
				assert.equal(reads, 1);
				assert.deepEqual(host.stops, []);
			} finally {
				value.resources.dispose();
				await read.error(new Error('Test disposed'));
			}
		});
	}
});

test('Catalogue and history ordering changes retain card identity and keyboard focus', async () => {
	const value = fixture();
	try {
		const host = value.host('one');
		await host.store.refresh();
		const contexts = value.resources.add(new ContextKeyService());
		value.services.registerInstance(IContextKeyService, contexts);
		const configuration = value.services.get(IConfigurationService);
		await configuration.updateValue('accessibility.verbosity.automations', false);
		value.services.registerInstance(IAutomationDialogService, { _serviceBrand: undefined, showAutomationDialog: async () => undefined });
		value.services.registerInstance(IAutomationRunner, value.services.createInstance(AutomationRunner));
		value.services.registerInstance(IChatSessionNavigationService, {} as IChatSessionNavigationService);
		const storage = value.resources.add(new BrowserStorageService({ ownerWindow: browserEnvironment.window as unknown as Window, workspaceId: 'automation-card-order', flushInterval: 0 }));
		value.services.registerInstance(ICustomViewService, value.resources.add(new CustomViewService(undefined, new NullLoggerService(), storage)));
		value.services.registerInstance(IStorageService, storage);
		value.services.registerInstance(ISessionsListModelService, value.services.createInstance(SessionsListModelService));
		value.services.registerInstance(ISessionsManagementService, { ...testSessionLookup, sessions: [], onDidChange: Event.None } as unknown as ISessionsManagementService);
		const chatChanged = value.resources.add(new Emitter<void>());
		const widgetsChanged = value.resources.add(new Emitter<void>());
		const identity = (id: string) => `one/${id}`;
		let turns = [{ turnId: 'other-turn', status: 'waitingForUserInput' }];
		const chat = {
			sessionId: identity('session'), threadId: identity('thread'),
			model: {
				onDidChange: chatChanged.event,
				get thread() { return { sessionId: identity('session'), threadId: identity('thread'), turns }; },
			},
		} as unknown as IChatWidget;
		value.services.registerInstance(IChatWidgetService, {
			onDidChangeWidgets: widgetsChanged.event, getAllWidgets: () => [chat],
		} as unknown as IChatWidgetService);
		value.services.registerInstance(ISessionProviderScopeService, {
			onDidChangeScopes: Event.None, getScopes: () => [{ providerId: 'one', identity }],
		} as unknown as ISessionProviderScopeService);
		value.services.registerInstance(IOpenerService, { open: async () => true } as unknown as IOpenerService);
		const widget = value.resources.add(value.services.createInstance(AutomationsCardsWidget, browserEnvironment.window.document.body));
		browserEnvironment.window.document.body.append(widget.element);
		const oldTitle = widget.element.querySelector<HTMLButtonElement>('h3 button')!;
		oldTitle.focus();
		const old = (await host.backend.list())[0]!;
		const readHistory = host.backend.runs;
		host.backend.runs = id => id === old.id ? readHistory(id) : Promise.resolve([]);
		host.setPlans([{ ...old, id: 'new', createdAt: 2, definition: { ...old.definition, title: 'Newest' } }, old]);
		await host.store.refresh();
		assert.deepEqual([...widget.element.querySelectorAll('h3 button')].map(element => element.textContent), ['Newest', 'one']);
		assert.equal(browserEnvironment.window.document.activeElement, oldTitle);
		const row = (id: string, scheduledAt: number): AutomationRun => ({ id, automationId: old.id, revision: old.revision, definition: old.definition, turnId: null, status: 'completed', scheduledAt, startedAt: 1, finishedAt: 2, sessionId: null, threadId: null, message: id });
		host.setHistory([row('older-run', 1)]);
		await host.store.refresh();
		widget.showDestination(scheduledTaskState(oldTitle.closest('article')!.getAttribute('data-automation-id')!));
		const oldRow = widget.element.querySelector('[data-run-id]');
		host.setHistory([row('newer-run', 2), row('older-run', 1)]);
		await host.store.refresh();
		assert.deepEqual([...widget.element.querySelectorAll('[data-run-id]')].map(element => JSON.parse(element.getAttribute('data-run-id')!)[1]), ['newer-run', 'older-run']);
		assert.equal(widget.element.querySelectorAll('[data-run-id]')[1], oldRow);
		const history = widget.element.querySelector<HTMLElement>('.ash-automation-detail-history')!;
		const previous = history.querySelector<HTMLElement>('[role="listbox"]')!;
		previous.focus();
		const now = new Date();
		const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 12).getTime();
		const shared = { sessionId: 'session', threadId: 'thread' };
		host.setHistory([
			{ ...row('today', now.getTime()), ...shared, status: 'pending', startedAt: null },
			{ ...row('yesterday', 3), ...shared, startedAt: yesterday },
			row('older-run', 1), row('newer-run', 2),
		]);
		await host.store.refresh();
		assert.deepEqual([...history.querySelectorAll('h4')].slice(0, 2).map(item => item.textContent), ['Today', 'Yesterday']);
		assert.equal(history.querySelectorAll('[data-run-id]').length, 4);
		assert.equal(browserEnvironment.window.document.activeElement, previous);
		const press = (element: HTMLElement, key: string) => element.dispatchEvent(new browserEnvironment.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
		press(previous, 'Home');
		press(previous, 'ArrowUp');
		const yesterdayList = history.querySelector<HTMLElement>('[aria-label="Yesterday"]')!;
		assert.equal(browserEnvironment.window.document.activeElement, yesterdayList);
		press(yesterdayList, 'ArrowUp');
		assert.equal(browserEnvironment.window.document.activeElement, history.querySelector('[aria-label="Today"]'));
		const completed = Array.from({ length: 32 }, (_, index) => row('history-' + index, 64 - 2 * index));
		const live = { ...row('live', 0), status: 'running' as const, finishedAt: null };
		host.setHistory([...completed, live]);
		await host.store.refresh();
		const list = history.querySelector<HTMLElement>('[role="listbox"]')!;
		assert.equal(history.querySelectorAll('[data-run-id]').length, 11);
		assert.ok(list.querySelector('[data-status="running"]'));
		press(list, 'End');
		const last = list.querySelector('.focused [data-run-id]')!;
		assert.equal(last.getAttribute('data-status'), 'running');
		host.setHistory([...completed, row('live', 0)]);
		await host.store.refresh();
		assert.equal(list.querySelector('.focused [data-run-id]'), last);
		assert.equal(last.getAttribute('data-status'), 'completed');
		assert.equal(history.querySelectorAll('[data-run-id]').length, 11);
		press(list, 'Home');
		host.setHistory([{ ...live, id: 'waiting', scheduledAt: 45, status: 'needsInput' }, ...completed]);
		await host.store.refresh();
		assert.equal(history.querySelectorAll('[data-run-id]').length, 11);
		assert.equal(history.querySelectorAll('[data-run-id]')[10]?.getAttribute('data-status'), 'needsInput');
		const more = widget.element.querySelector<HTMLButtonElement>('[aria-label="Show more run history, 22 remaining"]')!;
		more.click();
		assert.equal(history.querySelectorAll('[data-run-id]').length, 31);
		assert.equal(more.ariaLabel, 'Show more run history, 2 remaining');
		assert.equal(history.querySelector('.focused [data-run-id]'), history.querySelectorAll('[data-run-id]')[11]);
		more.click();
		assert.equal(history.querySelectorAll('[data-run-id]').length, 33);
		assert.ok(more.hidden);
		value.services.registerInstance(ILayoutService, { activeContainer: widget.element } as ILayoutService);
		using accessible = registerAutomationsAccessibility();
		const view = AccessibleViewRegistry.getImplementations().find(item => item.name === `sessionsAutomations${AccessibleViewType.View}`)!;
		using content = value.services.invokeFunction(accessor => view.getProvider(accessor))!;
		const activeRun: AutomationRun = {
			...row('active-run', 3), status: 'running', finishedAt: null,
			sessionId: 'session', threadId: 'thread', turnId: 'current-turn', message: null,
		};
		host.setHistory([activeRun]);
		await host.store.refresh();
		assert.ok(widget.element.querySelector('[data-run-id][data-status="running"] .ash-automation-run-status'));
		turns = [{ turnId: 'current-turn', status: 'waitingForUserInput' }];
		chatChanged.fire();
		assert.ok(widget.element.querySelector('[data-run-id][data-status="needsInput"]'));
		assert.match(content.provideContent(), /Needs input/);
		assert.equal(host.store.runs.get()[0]?.status, 'running');
		host.setHistory([{ ...activeRun, status: 'completed', finishedAt: 4 }]);
		await host.store.refresh();
		assert.ok(widget.element.querySelector('[data-run-id][data-status="completed"]'));
		host.connection.set('disconnected', undefined);
		const message = widget.element.querySelector('[role="status"]')?.textContent;
		assert.match(message ?? '', /execution host is unavailable/);
		assert.ok(content.provideContent().startsWith(message!));
	} finally { value.resources.dispose(); }
});

test('Only a successful run at the current one-time deadline completes the task', async () => {
	const value = fixture();
	try {
		const host = value.host(LOCAL_AGENT_HOST_PROVIDER_ID);
		const initial = (await host.backend.list())[0]!;
		host.setPlans([{ ...initial, definition: { ...initial.definition, schedule: { type: 'once', at: 1 } } }]);
		const pending = await host.backend.run(initial.id);
		host.setHistory([{ ...pending, status: 'completed', startedAt: 1, finishedAt: 2 }]);
		await host.store.refresh();
		const plan = value.facade.automations.get()[0]!;
		const run = value.facade.runs.get()[0]!;
		assert.equal(automationPlanStatus(plan, [run]), 'completed');
		assert.equal(automationPlanStatus(plan, []), 'enabled');
		assert.equal(automationPlanStatus({ ...plan, enabled: false }, [run]), 'disabled');
		assert.equal(automationPlanStatus({ ...plan, revision: 2 }, [run]), 'enabled');
		assert.equal(automationPlanStatus({ ...plan, nextRunAt: 1 }, [run]), 'enabled');
		assert.equal(automationPlanStatus({ ...plan, schedule: initial.definition.schedule }, [run]), 'enabled');
		assert.equal(automationPlanStatus(plan, [{ ...run, scheduledAt: 0 }]), 'enabled');
		assert.equal(automationPlanStatus(plan, [{ ...run, automationId: 'another' }]), 'enabled');
		const failure = { ...run, status: 'failed' as const };
		assert.equal(automationPlanStatus(plan, [failure]), 'failed');
		assert.equal(automationPlanStatus(plan, [{ ...run, scheduledAt: 3, status: 'running' }, failure]), 'running');
		assert.equal(automationPlanStatus(plan, [{ ...run, scheduledAt: 3 }, failure]), 'completed');
		for (const status of ['pending', 'needsInput', 'stopped', 'skipped'] as const) {
			assert.equal(automationPlanStatus(plan, [{ ...run, status }]), 'enabled');
		}
	} finally { value.resources.dispose(); }
});

test('Scheduled scopes tasks, history and retained details to the current mode', async () => {
	const value = fixture();
	try {
		const host = value.host(LOCAL_AGENT_HOST_PROVIDER_ID);
		const plan = (await host.backend.list())[0]!;
		await value.services.get(IConfigurationService).updateValue('accessibility.verbosity.automations', false);
		const chatPlan: Automation = { ...plan, id: 'chat-plan', definition: { ...plan.definition, title: 'Digest', session: { type: 'newChat' }, directory: '', projectId: 'brief' } };
		host.setPlans([plan, chatPlan]);
		host.backend.runs = async id => [{
			id: id + '-run', automationId: id, revision: 1, definition: id === plan.id ? plan.definition : chatPlan.definition,
			turnId: 'turn', status: 'completed', scheduledAt: 1, startedAt: 1, finishedAt: 2, sessionId: id, threadId: 'thread', message: null,
		}];
		await host.store.refresh();
		const contexts = value.resources.add(new ContextKeyService());
		contexts.setContext('sessions.agentWindowMode', 'code');
		value.services.registerInstance(IContextKeyService, contexts);
		const opened: string[] = [];
		value.services.registerInstance(IOpenerService, {
			open: async (uri: { query: string; }) => {
				opened.push('chat/' + new URLSearchParams(uri.query).get('sessionId'));
				return true;
			}
		} as unknown as IOpenerService);
		value.services.registerInstance(IAutomationDialogService, { _serviceBrand: undefined, showAutomationDialog: async () => undefined });
		value.services.registerInstance(IAutomationRunner, value.services.createInstance(AutomationRunner));
		value.services.registerInstance(IChatSessionNavigationService, {
			openConversation: async (id: string, thread: string, provider: string) => {
				opened.push([provider, id, thread].join('/'));
			}
		} as unknown as IChatSessionNavigationService);
		value.services.registerInstance(ISessionsManagementService, { ...testSessionLookup, sessions: [], onDidChange: Event.None } as unknown as ISessionsManagementService);
		value.services.registerInstance(IStorageService, value.resources.add(new BrowserStorageService({ ownerWindow: browserEnvironment.window as unknown as Window, workspaceId: 'scheduled-scopes', flushInterval: 0 })));
		value.services.registerInstance(ICustomViewService, value.resources.add(new CustomViewService(undefined, new NullLoggerService(), value.services.get(IStorageService))));
		value.services.registerInstance(ISessionsListModelService, value.services.createInstance(SessionsListModelService));
		value.services.registerInstance(IChatWidgetService, { onDidChangeWidgets: Event.None, getAllWidgets: () => [] } as unknown as IChatWidgetService);
		value.services.registerInstance(ISessionProviderScopeService, { onDidChangeScopes: Event.None, getScopes: () => [] } as unknown as ISessionProviderScopeService);
		const widget = value.resources.add(value.services.createInstance(AutomationsCardsWidget, browserEnvironment.window.document.body));
		browserEnvironment.window.document.body.append(widget.element);
		const click = (label: string) => {
			const button = [...widget.element.querySelectorAll<HTMLElement>('[role="button"], button')].find(node => node.textContent === label && !node.closest('[hidden]'));
			assert.ok(button, label);
			button.click();
		};
		const counts = () => ['[data-automation-id]', '[data-run-id]'].map(selector => widget.element.querySelectorAll(selector).length);
		assert.deepEqual(counts(), [1, 0]);
		assert.equal(widget.element.querySelectorAll('.ash-automation-directory, .ash-automation-plan-status, .ash-automation-card .ash-automation-prompt').length, 0);
		assert.equal(widget.element.querySelectorAll('.ash-automation-metadata > .ash-automation-schedule + .ash-automation-model').length, 1);
		const openRun = (sessionId: string) => {
			const run = value.facade.runs.get().find(item => item.sessionId === sessionId)!;
			widget.showDestination(scheduledTaskState(run.automationId));
			assert.deepEqual(counts(), [1, 1]);
			widget.element.querySelector<HTMLButtonElement>('[data-run-id]')!.click();
		};
		contexts.setContext('sessions.agentWindowMode', 'chat');
		openRun(chatPlan.id);
		click('Open chat');
		contexts.setContext('sessions.agentWindowMode', 'code');
		assert.equal(widget.breadcrumbs.get(), undefined);
		openRun(plan.id);
		click('Open session');
		assert.deepEqual(opened, ['chat/chat-plan', [LOCAL_AGENT_HOST_PROVIDER_ID, plan.id, 'thread'].join('/')]);
		assert.deepEqual(counts(), [1, 0]);
	} finally { value.resources.dispose(); }
});

test('Run cancellation after admission stops the host run once; disposing the frontend does not stop runs', async () => {
	const value = fixture();
	try {
		const host = value.host('one');
		await host.store.refresh();
		const admission = new DeferredPromise<AutomationRun>();
		const dispatch = host.backend.run;
		host.backend.run = async id => {
			host.requests.push(id);
			return admission.p;
		};
		using token = new CancellationTokenSource();
		const runner = value.services.createInstance(AutomationRunner);
		const operation = runner.runOnce(host.store.automations.get()[0]!, token.token);
		token.cancel();
		const run: AutomationRun = {
			id: 'run',
			automationId: 'same-id',
			revision: 1,
			definition: (await host.backend.list())[0]!.definition,
			turnId: null,
			status: 'pending',
			scheduledAt: 1,
			startedAt: null,
			finishedAt: null,
			sessionId: null,
			threadId: null,
			message: null
		};
		host.setHistory([run]);
		await admission.complete(run);
		await operation.whenCompleted;
		assert.deepEqual(host.stops, ['run']);
		assert.deepEqual(value.errors, []);
		host.backend.run = dispatch;
		const second = await host.store.runAutomation(host.store.automations.get()[0]!.id);
		const observing = assert.rejects(second.whenCompleted, /may still be active/);
		host.store.dispose();
		await observing;
		assert.deepEqual(host.stops, ['run']);
	} finally { value.resources.dispose(); }
});

test('Reloading the Scheduled view module keeps a single breadcrumb action', async () => {
	const actions = () => MenusRegistry.getMenuItems(Menus.TitleBarCenterLeft).filter(isMenuItem).map(item => item.command.id);
	assert.deepEqual(actions(), ['sessions.titlebar.breadcrumbs']);
	await import(new URL('../../../sessions/browser/views/automationsView.js?reload', import.meta.url).href);
	assert.deepEqual(actions(), ['sessions.titlebar.breadcrumbs']);
});

test('Recents tracks each enabled plan by provider before any run and preserves its identity across edits', async () => {
	const value = fixture();
	try {
		const contexts = value.resources.add(new ContextKeyService());
		contexts.setContext('sessions.agentWindowMode', 'chat');
		value.services.registerInstance(IContextKeyService, contexts);
		const dom = new JSDOM('', { url: 'https://scheduled-recents.test' });
		value.resources.add(toDisposable(() => dom.window.close()));
		const storage = value.resources.add(new BrowserStorageService({ ownerWindow: dom.window as unknown as Window, workspaceId: 'scheduled-recents', flushInterval: 0 }));
		const views = value.resources.add(new CustomViewService(undefined, new NullLoggerService(), storage));
		const list = new SessionsListModelService(storage);
		value.services.registerInstance(ICustomViewService, views);
		value.services.registerInstance(ISessionsListModelService, list);
		value.services.registerInstance(IAutomationDialogService, { _serviceBrand: undefined, showAutomationDialog: async () => undefined });
		value.services.registerInstance(IChatService, { onDidSubmitRequest: Event.None } as unknown as IChatService);
		value.services.registerInstance(ISessionsManagementService, { ...testSessionLookup, sessions: [] } as unknown as ISessionsManagementService);
		const first = value.host('one');
		const second = value.host('two');
		value.resources.add(value.services.createInstance(AutomationsCustomViewContribution));
		const listing = value.resources.add(value.services.createInstance(AutomationSessionsListingContribution));
		await value.facade.refresh();

		const entries = () => list.recentItems.get();
		assert.deepEqual(entries(), []);
		const local = value.host(LOCAL_AGENT_HOST_PROVIDER_ID);
		await local.store.refresh();
		const initial = local.store.automations.get()[0]!;
		await value.facade.createAutomation({
			...initial, name: 'Digest',
			target: { ...initial.target, session: { type: 'newChat' }, directory: '' },
		});
		assert.deepEqual(entries().map(row => row.title), ['Digest']);
		entries()[0]!.open();
		assert.equal(contexts.getValue('sessions.scheduledTaskSelected'), true);
		contexts.setContext('sessions.agentWindowMode', 'code');
		assert.equal(contexts.getValue('sessions.scheduledTaskSelected'), false);
		const task = await value.facade.createAutomation({ ...second.store.automations.get()[0]!, name: 'two' });
		const entry = entries().find(row => row.title === 'two')!;
		assert.equal(new Set(entries().map(row => row.id)).size, 2);
		entry.open();
		assert.equal(views.activeCustomView.get()?.id, SCHEDULED_CUSTOM_VIEW_ID);
		assert.equal(contexts.getValue('sessions.scheduledTaskSelected'), true);
		await value.facade.updateAutomation(task.id, { name: 'one' });
		assert.deepEqual(entries().map(row => row.title), ['one', 'one']);
		assert.deepEqual(entries().filter(row => row.selected).map(row => row.id), [entry.id]);
		await value.facade.updateAutomation(task.id, { enabled: false });
		assert.equal(contexts.getValue('sessions.scheduledTaskSelected'), false);
		assert.equal(entries().length, 1);
		assert.notEqual(entries()[0]!.id, entry.id);
		await value.facade.updateAutomation(task.id, { enabled: true });
		first.registration.dispose();
		assert.deepEqual(entries().map(row => row.id), [entry.id]);
		assert.deepEqual(first.requests, []);
		assert.deepEqual(second.requests, []);
		assert.deepEqual(value.facade.runs.get(), []);
		listing.dispose();
		assert.deepEqual(entries(), []);
	} finally { value.resources.dispose(); }
});

test('Automations entry opens a Custom View and never registers a Panel in either window catalog', async () => {
	const value = fixture();
	try {
		const contexts = value.resources.add(new ContextKeyService());
		value.services.registerInstance(IContextKeyService, contexts);
		const storageWindow = new JSDOM('', { url: 'https://automations.test' });
		value.resources.add(toDisposable(() => storageWindow.window.close()));
		const storage = value.resources.add(new BrowserStorageService({ ownerWindow: storageWindow.window as unknown as Window, workspaceId: 'automation-test', flushInterval: 0 }));
		storage.store('sessions.activeCustomView', SCHEDULED_CUSTOM_VIEW_ID, StorageScope.WORKSPACE, StorageTarget.MACHINE);
		const custom = value.resources.add(new CustomViewService(undefined, new NullLoggerService(), storage));
		value.services.registerInstance(ICustomViewService, custom);
		using commands = new CommandService(value.services);
		value.services.registerInstance(ICommandService, commands);
		const menus = new MenuService(commands, contexts);
		const navigation = () => menus.getMenuActions(Menus.ActivityBar).find(([group]) => group === 'navigation')?.[1].filter(action => action.id === 'sessionsView.manageScheduledTasks') ?? [];
		const host = value.resources.add(WorkbenchContributionsRegistry.createHost(value.services, error => { throw error; }, ['sessions.contrib.automationsCustomView']));
		host.advance(WorkbenchPhase.BlockStartup);
		assert.equal(custom.activeCustomView.get(), undefined);
		assert.deepEqual(navigation(), []);
		host.advance(WorkbenchPhase.BlockRestore);
		assert.equal(CommandsRegistry.getCommand('ash.automation.open'), undefined);
		const provider = value.host(LOCAL_AGENT_HOST_PROVIDER_ID);
		const created: string[] = [];
		value.services.registerInstance(IAutomationDialogService, {
			_serviceBrand: undefined,
			showAutomationDialog: async options => {
				created.push(options.sessionMode ?? 'code');
				return undefined;
			}
		});
		await value.facade.refresh();
		assert.equal(custom.activeCustomViewOpen.get()?.source, 'restore');
		assert.equal(custom.activeCustomView.get()?.sidebarContainerId, undefined);
		assert.equal(custom.activeCustomView.get()?.layout, 'catalog');
		assert.deepEqual(navigation(), []);
		contexts.setContext('sessions.agentWindowMode', 'chat');
		assert.equal(navigation().length, 1);
		assert.equal(navigation()[0]?.icon?.id, 'hourglass');
		custom.hideCustomView();
		await commands.executeCommand('sessionsView.manageScheduledTasks');
		assert.equal(custom.activeCustomView.get()?.id, SCHEDULED_CUSTOM_VIEW_ID);
		await commands.executeCommand('sessionsView.newScheduledTask');
		contexts.setContext('sessions.agentWindowMode', 'code');
		await commands.executeCommand('sessionsView.newScheduledTask');
		assert.deepEqual(created, ['chat', 'code']);
		assert.deepEqual(navigation().map(action => ({ id: action.id, checked: action.checked, enabled: action.enabled })), [{ id: 'sessionsView.manageScheduledTasks', checked: true, enabled: true }]);
		assert.equal(navigation()[0]?.icon?.id, 'hourglass');
		assert.equal(menus.getMenuActions(Menus.SessionsViewFilter).flatMap(([, actions]) => actions).some(action => action.id === 'sessionsView.manageScheduledTasks'), false);
		custom.hideCustomView();
		assert.equal(navigation()[0]?.icon?.id, 'hourglass');
		provider.connection.set('disconnected', undefined);
		assert.equal(navigation().length, 1, 'A disconnected provider retains its management entry');
		await commands.executeCommand('sessionsView.manageScheduledTasks');
		assert.equal(custom.activeCustomView.get()?.id, SCHEDULED_CUSTOM_VIEW_ID);
		assert.equal(ViewsRegistry.getViewContainer('ash.automation'), undefined);
		assert.equal(SessionsViewRegistry.getViewContainer('ash.automation'), undefined);
		host.dispose();
		assert.equal(custom.activeCustomView.get(), undefined);
		assert.deepEqual(navigation(), []);
		assert.equal(CommandsRegistry.getCommand('ash.automation.open'), undefined);
	} finally { value.resources.dispose(); }
});

test('Create with Ash in Chat prepares the native Chat draft and stays in Chat', async () => {
	const value = fixture();
	try {
		const contexts = value.resources.add(new ContextKeyService());
		contexts.setContext('sessions.agentWindowMode', 'chat');
		value.services.registerInstance(IContextKeyService, contexts);
		const dom = new JSDOM('', { url: 'https://scheduled-chat.test' });
		value.resources.add(toDisposable(() => dom.window.close()));
		const storage = value.resources.add(new BrowserStorageService({ ownerWindow: dom.window as unknown as Window, workspaceId: 'scheduled-chat', flushInterval: 0 }));
		value.services.registerInstance(IStorageService, storage);
		const custom = value.resources.add(new CustomViewService(undefined, new NullLoggerService(), storage));
		value.services.registerInstance(ICustomViewService, custom);
		const commands = value.resources.add(new CommandService(value.services));
		value.services.registerInstance(ICommandService, commands);
		const calls: string[] = [];
		value.services.registerInstance(ILayoutService, { hidePart: (id: string) => calls.push(id) } as unknown as ILayoutService);
		const draft = { kind: 'draft', id: 'task-chat' };
		value.services.registerInstance(ISessionsService, {
			openChatDraft(_model: unknown, prepare: (id: string) => void) { prepare(draft.id); },
			chatSelection: { get: () => draft },
		} as unknown as ISessionsService);
		using show = CommandsRegistry.register(SHOW_ASH_CHAT_COMMAND, () => {
			calls.push('chat');
			assert.equal(readNewChatDraftState(storage, 'ash-chat:untitled:task-chat')?.text, 'Help me create a scheduled task. Ask what it should do and when it should run.');
			custom.hideCustomView();
		});
		value.host(LOCAL_AGENT_HOST_PROVIDER_ID);
		await value.facade.refresh();
		value.resources.add(value.services.createInstance(AutomationsCustomViewContribution));
		await commands.executeCommand('sessionsView.manageScheduledTasks');
		await commands.executeCommand('sessionsView.createScheduledTaskWithAsh');
		assert.deepEqual(calls, ['chat', 'editor']);
		assert.equal(custom.activeCustomView.get(), undefined);
		assert.equal(contexts.getValue('sessions.agentWindowMode'), 'chat');
	} finally { value.resources.dispose(); }
});

test('An offline automation host does not suppress another host failure or duplicate it on refresh', async () => {
	const value = fixture();
	try {
		value.services.registerInstance(IContextKeyService, value.resources.add(new ContextKeyService()));
		const storageWindow = new JSDOM('', { url: 'https://automation-notifications.test' });
		value.resources.add(toDisposable(() => storageWindow.window.close()));
		const storage = value.resources.add(new BrowserStorageService({ ownerWindow: storageWindow.window as unknown as Window, workspaceId: 'automation-notifications', flushInterval: 0 }));
		value.services.registerInstance(ICustomViewService, value.resources.add(new CustomViewService(undefined, new NullLoggerService(), storage)));
		value.services.registerInstance(ICommandService, value.resources.add(new CommandService(value.services)));
		const offline = value.host('offline');
		const online = value.host('online');
		await value.services.get(IConfigurationService).updateValue('sessions.automations.notifications', 'always');
		await value.facade.refresh();
		value.resources.add(value.services.createInstance(AutomationsCustomViewContribution));
		offline.connection.set('disconnected', undefined);
		const run = await online.backend.run('same-id');
		online.setHistory([{ ...run, status: 'failed', message: 'Failed on online host' }]);
		await online.store.refresh();
		assert.deepEqual(value.errors, ['Scheduled task online: Failed on online host']);
		await online.store.refresh();
		assert.equal(value.errors.length, 1);
	} finally { value.resources.dispose(); }
});

function placeholderSlack(node: HTMLInputElement): number {
	const style = getComputedStyle(node);
	const placeholder = getComputedStyle(node, '::placeholder');
	const context = document.createElement('canvas').getContext('2d')!;
	// Chromium returns an empty font shorthand for tabular-nums.
	context.font = `${placeholder.fontStyle} ${placeholder.fontWeight} ${placeholder.fontSize} ${placeholder.fontFamily}`;
	return node.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - context.measureText(node.placeholder).width;
}

suite('automations browser component', () => {
	const browserTests = useBrowserTests();

	async function expectStaticDot(color: 'blue' | 'red' | 'orange') {
		const dot = browserTests.page.locator('.ash-automation-run-status');
		await expect(dot).toBeVisible();
		await expect(dot).toHaveCSS('animation-name', 'none');
		const expected = await dot.evaluate((element, name) => {
			const probe = document.createElement('span');
			probe.style.backgroundColor = 'var(--ash-charts-' + name + ')';
			element.append(probe);
			const value = getComputedStyle(probe).backgroundColor;
			probe.remove();
			return value;
		}, color);
		expect(expected).not.toBe('rgba(0, 0, 0, 0)');
		await expect(dot).toHaveCSS('background-color', expected);
	}

	test('Run history expands each date group to its content and scrolls the page with the wheel and keyboard', async () => {
		const { page } = browserTests;
		await page.setViewportSize({ width: 800, height: 420 });
		await page.goto('/automations.html?longHistory');
		await page.getByRole('button', { name: 'Scheduled review', exact: true }).click();
		const history = page.locator('.ash-automation-detail-history');
		const outer = page.locator('.ash-catalog-scroll > .ash-scrollbar-viewport');
		const today = history.getByRole('listbox', { name: 'Today' });
		const groups = history.locator('.ash-list-scrollable > .ash-scrollbar-viewport');
		await expect(today.getByRole('option')).toHaveCount(10);
		const run = today.locator('.ash-automation-run').first();
		await expect(run).toHaveCSS('height', '36px');
		await expect(run).toHaveCSS('border-radius', '8px');
		await expect(groups).toHaveCount(1);
		await expect(today.getByRole('option').last()).toHaveAttribute('aria-posinset', '10');
		await today.getByRole('option').first().hover();
		const before = await outer.evaluate(element => element.scrollTop);
		await page.mouse.wheel(0, 160);
		await expect.poll(() => outer.evaluate(element => element.scrollTop)).toBeGreaterThan(before);
		expect(await groups.first().evaluate(element => element.scrollTop)).toBe(0);
		await page.mouse.move(0, 0);

		const more = page.getByRole('button', { name: 'Show more run history, 22 remaining' });
		await more.click();
		const yesterday = history.getByRole('listbox', { name: 'Yesterday' });
		const rows = yesterday.getByRole('option');
		await expect(groups).toHaveCount(2);
		await expect(rows).toHaveCount(20);
		await expect(yesterday).toBeFocused();
		await expect(rows.first()).toBeInViewport({ ratio: 1 });
		await expect(yesterday).toHaveAttribute('aria-activedescendant', (await rows.first().getAttribute('id'))!);
		await page.keyboard.press('ArrowUp');
		await expect(today).toBeFocused();
		await expect(today.getByRole('option').last()).toBeInViewport({ ratio: 1 });
		await page.keyboard.press('ArrowDown');
		await expect(yesterday).toBeFocused();
		await expect(rows.last()).not.toBeInViewport();
		await page.keyboard.press('End');
		await expect(rows.last()).toBeInViewport({ ratio: 1 });
		await page.keyboard.press('Home');
		await expect(rows.first()).toBeInViewport({ ratio: 1 });
		expect(await groups.evaluateAll(elements => elements.every(element => element.clientHeight === element.scrollHeight && !element.scrollTop))).toBe(true);
	});

	test('Run card can show and hide its automation session in the Sessions list', async () => {
		const { page } = browserTests;
		await page.goto('/automations.html?locale=zh-CN');
		await page.getByRole('button', { name: 'Scheduled review', exact: true }).click();
		const history = page.locator('.ash-automation-detail-history');
		await expect(history.locator('.ash-automation-run-title')).toHaveText('Background session');
		await history.getByRole('listbox').press('Enter');
		const show = page.getByRole('button', { name: '在会话列表中显示', exact: true });
		await show.click();
		const hide = page.getByRole('button', { name: '从会话列表隐藏', exact: true });
		await expect(hide).toBeFocused();
		await hide.click();
		await expect(show).toBeFocused();
	});

	for (const [locale, theme] of [['en', 'light'], ['zh-CN', 'dark'], ['zh-CN', 'hcDark'], ['en', 'hcLight']] as const) {
		test(`Automations uses cards, a commit-aware dialog and host dispatch (${locale}, ${theme})`, async function () {
			const { page } = browserTests;

			const errors: string[] = [];
			page.on('pageerror', error => errors.push(error.message));
			await page.goto(`/automations.html?locale=${locale}&theme=${theme}`);
			await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
			expect(await page.evaluate(() => ({ sessions: window.ashAutomations.registered, workbench: window.ashAutomations.workbenchRegistered }))).toEqual({ sessions: true, workbench: false });
			const zh = locale === 'zh-CN';
			await expect(page.locator('[data-part="customview"]')).toBeVisible();
			const title = page.getByRole('heading', { name: zh ? '定时任务' : 'Scheduled tasks', exact: true });
			await expect(title).toBeVisible();
			await expect(title).toHaveCSS('font-family', '"Ash Serif", "Ash Serif SC", serif');
			const host = (await page.locator('.ash-custom-view-page').boundingBox())!;
			const header = (await page.locator('.ash-catalog-header').boundingBox())!;
			expect(header.width).toBe(Math.min(960, host.width - 40));
			expect(header.y - host.y).toBe(20);
			expect((await page.locator('.ash-automations').boundingBox())!.x).toBe(header.x);
			const existing = page.getByRole('article', { name: 'Scheduled review' });
			await expect(existing).not.toContainText('Review changes');
			const overview = page.locator('.ash-automation-overview');
			await expect(overview.getByRole('heading', { name: zh ? '运行历史' : 'Run history' })).toHaveCount(0);
			await expect(existing).toContainText(zh ? '按小时' : 'Hourly');
			await expect(existing.locator('.ash-automation-model')).toHaveText(zh ? '默认模型' : 'Default model');
			await expect(existing).not.toContainText('/saved');
			await expect(page.getByRole('tab')).toHaveText(zh ? ['我的', '模板'] : ['Yours', 'Templates']);
			await expect(page.locator('.ash-automation-summary, .ash-automation-filters, .ash-automation-next')).toHaveCount(0);
			await expect(page.locator('.ash-catalog-header > p')).toBeHidden();
			await expect(page.locator('.ash-catalog-header').getByRole('searchbox')).toBeVisible();
			await expect(page.locator('.ash-automation-attention')).toContainText(zh ? '需要输入' : 'Needs input');
			await page.locator('[data-part="customview"]').screenshot({ path: browserTests.info.outputPath('automations-overview.png') });
			const create = page.getByRole('button', { name: zh ? '新建任务' : 'New task', exact: true });
			const indicator = create.locator('.ash-dropdown-menu-indicator [data-ash-icon-id="chevron-down-compact"]');
			await expect(indicator).toBeVisible();
			await expect(indicator).toHaveCSS('font-size', '12px');
			await expect(indicator).toHaveCSS('width', '12px');
			await expect(indicator).toHaveCSS('height', '12px');
			await expect(create.locator('.ash-icon-add-large')).toHaveCount(0);
			await create.press('ArrowDown');
			const menu = page.getByRole('menu');
			await expect(menu.getByRole('menuitem')).toHaveText(zh ? ['用 Ash 创建', '手动设置'] : ['Create with Ash', 'Set up manually']);
			await expect(menu).toHaveCSS('padding', '6px');
			await expect(page.locator('.ash-context-view').filter({ has: menu })).toHaveCSS('padding', '0px');
			for (const [index, icon] of ['chat', 'edit'].entries()) {
				const item = menu.getByRole('menuitem').nth(index);
				await expect(item).toHaveCSS('height', '28px');
				await expect(item).toHaveCSS('column-gap', '8px');
				await expect(item.locator('.ash-menu-leading-slot .ash-icon')).toHaveAttribute('data-ash-icon-id', icon);
				await expect(item.locator('.ash-menu-leading-slot .ash-icon')).toHaveCSS('font-size', '20px');
				await expect(item.locator('.ash-menu-trailing-slot')).toBeHidden();
			}
			await expect(create).toHaveAttribute('aria-expanded', 'true');
			await page.keyboard.press('Escape');
			await expect(create).toBeFocused();
			await expect(create).toHaveAttribute('aria-expanded', 'false');
			await create.press('Enter');
			await page.keyboard.press('ArrowDown');
			await page.keyboard.press('Enter');
			const dialog = page.getByRole('dialog', { name: zh ? '新建任务' : 'New task', exact: true });
			const name = dialog.getByLabel(zh ? '标题' : 'Title', { exact: true });
			await page.addStyleTag({ path: 'src/ash/base/browser/ui/dialog/dialog.css' });
			await expect(dialog).toHaveCSS('width', '560px');
			await expect(dialog).toHaveCSS('padding', '20px 24px 24px');
			await expect(dialog).toHaveCSS('border-radius', '16px');
			await expect(dialog.locator('.ash-dialog-body')).toHaveCSS('display', 'flex');
			await expect(dialog.locator('.ash-dialog-body')).toHaveCSS('padding', '0px');
			const actions = dialog.locator('.ash-dialog-actions');
			await expect(actions.getByRole('button')).toHaveText(zh ? ['取消', '创建'] : ['Cancel', 'Create']);
			const [cancelBounds, createBounds] = await actions.getByRole('button').evaluateAll(buttons => buttons.map(button => button.getBoundingClientRect()));
			expect(createBounds!.left - cancelBounds!.right).toBeCloseTo(8);
			expect(createBounds!.top).toBeCloseTo(cancelBounds!.top);
			await expect(name).toBeFocused();
			const description = dialog.getByLabel(zh ? '描述' : 'Description', { exact: true });
			const instructions = dialog.getByLabel(zh ? '指令' : 'Instructions', { exact: true });
			const promptField = dialog.locator('.ash-input-box-instructions');
			const fill = await promptField.evaluate(element => getComputedStyle(element).backgroundColor);
			await expect(promptField).toHaveCSS('border-radius', '8px');
			await expect(instructions).toHaveCSS('resize', 'none');
			await expect(instructions).toHaveCSS('height', '136px');
			await page.keyboard.press('Tab');
			await expect(description).toBeFocused();
			await description.fill('  Weekly change summary  ');
			await page.keyboard.press('Tab');
			await expect(instructions).toBeFocused();
			await expect(promptField).toHaveCSS('outline-style', 'solid');
			if (theme === 'light' || theme === 'dark') await expect(promptField).toHaveCSS('box-shadow', /0px 0px 6px 1px/u);
			await expect(name).toHaveCSS('background-color', fill);
			if (theme === 'light' || theme === 'dark') await expect(name).toHaveCSS('border-color', 'rgba(0, 0, 0, 0)');
			await name.fill('Keyboard review');
			await dialog.getByLabel(zh ? '指令' : 'Instructions', { exact: true }).fill('Review changes');
			await page.evaluate(() => window.ashAutomations.selectDirectory('/other'));
			await expect(dialog.getByLabel(zh ? '执行目录' : 'Directory', { exact: true })).toHaveValue('/captured');
			await name.focus();
			const style = await name.evaluate(element => {
				const style = getComputedStyle(element);
				return { outline: style.outlineStyle, color: style.color, width: element.getBoundingClientRect().width };
			});
			expect(style.outline).toBe('solid');
			await expect(name).toHaveCSS('height', '28px');
			await expect(name).toHaveCSS('outline-width', '1px');
			await expect(name).toHaveCSS('outline-offset', '0px');
			expect(style.color).not.toBe('rgba(0, 0, 0, 0)');
			expect(style.width).toBeGreaterThan(0);
			await dialog.screenshot({ path: browserTests.info.outputPath('automation-dialog.png') });
			await dialog.getByRole('button', { name: zh ? '创建' : 'Create', exact: true }).press('Enter');
			await expect(dialog).toHaveCount(0);
			expect(await page.evaluate(() => window.ashAutomations.saved[0])).toMatchObject({
				directory: '/captured', description: 'Weekly change summary', prompt: 'Review changes',
			});
			await expect(page.getByRole('button', { name: 'Keyboard review', exact: true })).toBeVisible();
			await expect(page.getByRole('article').first()).toHaveAttribute('aria-label', 'Keyboard review');
			const content = await page.evaluate(() => window.ashAutomations.help());
			expect(content.help).toContain('Tab');
			expect(content.help).toContain(zh ? '重命名' : 'Rename');
			expect(content.view).toContain('Weekly change summary\nReview changes');
			expect(content.view).toContain(zh ? '需要输入' : 'Needs input');
			await existing.getByRole('button', { name: zh ? '停止运行' : 'Stop run', exact: true }).press('Enter');
			const card = page.getByRole('article', { name: 'Scheduled review' });
			const runNow = card.getByRole('button', { name: zh ? '立即运行' : 'Run now', exact: true });
			await expect(runNow).toBeEnabled();
			await runNow.press('Enter');
			await expect(card.getByRole('button', { name: zh ? '停止运行' : 'Stop run', exact: true })).toBeEnabled();
			await expect(card).toHaveAttribute('aria-description', zh ? '运行中' : 'Running');
			await page.setViewportSize({ width: 360, height: 640 });
			await create.click();
			await menu.getByRole('menuitem', { name: zh ? '手动设置' : 'Set up manually' }).click();
			await expect(dialog).toHaveCSS('padding', '16px');
			await dialog.getByRole('combobox', { name: zh ? '计划' : 'Schedule', exact: true }).click();
			await expect(page.locator('.ash-context-view:has(> .ash-select-box-list)')).toHaveCSS('padding', '0px');
			await page.locator('.ash-select-box-list').getByText(zh ? '每周' : 'Weekly').click();
			const cancel = dialog.getByRole('button', { name: zh ? '取消' : 'Cancel', exact: true });
			await page.setViewportSize({ width: 360, height: 360 });
			const form = dialog.locator('form');
			expect(await form.evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true);
			const before = await cancel.boundingBox();
			await form.evaluate(element => { element.scrollTop = element.scrollHeight; });
			expect(await cancel.boundingBox()).toEqual(before);
			await expect(cancel).toBeInViewport();
			await page.setViewportSize({ width: 360, height: 640 });
			const geometry = await dialog.evaluate(element => {
				const bounds = element.getBoundingClientRect();
				return { top: bounds.top, bottom: bounds.bottom, fits: element.scrollWidth <= element.clientWidth };
			});
			expect(geometry.top).toBeGreaterThanOrEqual(0);
			expect(geometry.bottom).toBeLessThanOrEqual(640);
			expect(geometry.fits).toBe(true);
			await expect(cancel).toBeInViewport();
			await dialog.screenshot({ path: browserTests.info.outputPath('automation-dialog-narrow.png') });
			await cancel.click();
			await page.getByRole('button', { name: zh ? '放弃更改' : 'Discard', exact: true }).click();
			await expect(dialog).toHaveCount(0);
			await expect(create).toBeFocused();
			expect(await page.locator('.ash-custom-view-page').evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
			await page.locator('[data-part="customview"]').screenshot({ path: browserTests.info.outputPath('automations-cards.png') });
			await card.getByRole('button', { name: 'Scheduled review' }).click();
			const dot = page.locator('.ash-automation-run-status');
			await expect(dot).toBeVisible();
			await expect(dot).toHaveCSS('animation-name', 'ash-automation-breathe');
			await page.emulateMedia({ reducedMotion: 'reduce' });
			await expect(dot).toHaveCSS('animation-name', 'none');
			await page.locator('.ash-automation-run').first().click();
			await page.getByRole('button', { name: zh ? '打开会话' : 'Open session', exact: true }).press('Enter');
			await expect.poll(() => page.evaluate(() => window.ashAutomations.opened)).toEqual([['background-session', 'background-thread']]);
			await expect(page.locator('[data-part="customview"]')).toBeHidden();
			expect(await page.evaluate(() => window.ashAutomations.stops())).toBe(1);
			await page.evaluate(() => window.ashAutomations.reopen());
			await expect(card).toHaveAttribute('aria-description', zh ? '运行中' : 'Running');
			await page.evaluate(() => window.ashAutomations.finish());
			expect(await page.evaluate(() => window.ashAutomations.errors)).toEqual([]);
			expect(errors).toEqual([]);
		});
	}

	test('Clicking Open session survives a history refresh between pointer down and up', async function () {
		const { page } = browserTests;
		await page.goto('/automations.html?locale=en');
		await page.getByRole('button', { name: 'Scheduled review', exact: true }).click();
		await page.locator('.ash-automation-run').click();
		const open = page.getByRole('button', { name: 'Open session', exact: true });
		await open.hover();
		await page.mouse.down();
		await page.evaluate(() => window.ashAutomations.refresh());
		await page.mouse.up();
		await expect.poll(() => page.evaluate(() => window.ashAutomations.opened)).toEqual([['background-session', 'background-thread']]);
	});

	test('Automation edit preserves the draft on commit failure and a remote revision conflict', async function () {
		const { page } = browserTests;

		await page.goto('/automations.html?locale=zh-CN&theme=dark');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const more = page.getByRole('article', { name: 'Scheduled review' }).getByRole('button', { name: '更多操作' });
		await more.press('Enter');
		await page.getByRole('menuitem', { name: '编辑', exact: true }).press('Enter');
		const dialog = page.getByRole('dialog');
		await dialog.getByLabel('标题', { exact: true }).fill('Unsaved edit');
		await page.evaluate(() => window.ashAutomations.rejectSave());
		await dialog.getByRole('button', { name: '保存', exact: true }).press('Enter');
		await expect(dialog.getByRole('status', { name: '保存状态' })).toContainText('Rejected test write');
		await expect(dialog.getByLabel('标题', { exact: true })).toHaveValue('Unsaved edit');
		await page.evaluate(() => window.ashAutomations.remoteEdit());
		await dialog.getByRole('button', { name: '保存', exact: true }).press('Enter');
		await expect(dialog.getByRole('status', { name: '保存状态' })).toContainText('已发生更改');
		await page.keyboard.press('Escape');
		await page.getByRole('button', { name: '放弃更改', exact: true }).click();
		await expect(dialog).toHaveCount(0);
		await expect(more).toBeFocused();
		expect(await page.evaluate(() => window.ashAutomations.saved)).toEqual([]);
	});

	test('A task description survives rename and can be cleared without changing the instructions', async () => {
		const { page } = browserTests;
		await page.goto('/automations.html?catalogue=1&chat=1');
		const card = page.getByRole('article', { name: 'Daily briefing', exact: true });
		await card.getByRole('button', { name: 'Daily briefing', exact: true }).click();
		const trail = page.getByRole('navigation', { name: 'Scheduled', exact: true });
		await trail.getByRole('button', { name: 'More Actions' }).click();
		await page.getByRole('menuitem', { name: 'Rename' }).click();
		const input = trail.getByRole('textbox', { name: 'Title' });
		await input.fill('Team briefing');
		await input.press('Enter');
		const details = page.getByRole('region', { name: 'Scheduled task details' });
		await expect(details.getByRole('heading', { name: 'Team briefing' })).toBeVisible();
		await expect(details.getByText('A morning overview of the team’s priorities.')).toBeVisible();
		await trail.getByRole('button', { name: 'Scheduled', exact: true }).click();
		const renamed = page.getByRole('article', { name: 'Team briefing' });
		await renamed.getByRole('button', { name: 'More Actions' }).click();
		await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();
		const dialog = page.getByRole('dialog');
		const description = dialog.getByLabel('Description', { exact: true });
		await expect(description).toHaveValue('A morning overview of the team’s priorities.');
		await dialog.screenshot({ path: browserTests.info.outputPath('scheduled-edit-description.png') });
		await description.fill('   ');
		await dialog.getByRole('button', { name: 'Save', exact: true }).click();
		await expect(dialog).toHaveCount(0);
		await renamed.getByRole('button', { name: 'Team briefing', exact: true }).click();
		await expect(details.locator('.ash-automation-description')).toBeHidden();
		await expect(details.getByText('Summarize project activity, flag blockers, and suggest the next priorities.')).toBeVisible();
		expect(await page.evaluate(() => window.ashAutomations.saved[1])).not.toHaveProperty('description');
	});

	test('Automations retains saved cards but disables mutations when its host disconnects', async function () {
		const { page } = browserTests;

		await page.goto('/automations.html');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.evaluate(() => window.ashAutomations.disconnect());
		await expect(page.getByRole('button', { name: 'Scheduled review', exact: true })).toBeEnabled();
		await expect(page.getByRole('button', { name: 'New task', exact: true })).toBeDisabled();
		await expect(page.locator('.ash-automations').getByRole('status')).toContainText('unavailable');
	});

	test('Sessions hides the automation entry without a provider capability', async function () {
		const { page } = browserTests;

		await page.goto('/automations.html?available=0');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		expect(await page.evaluate(() => window.ashAutomations.registered)).toBe(false);
		await expect(page.locator('[data-part="customview"]')).toBeHidden();
		await expect(page.getByRole('button', { name: 'New task', exact: true })).toHaveCount(0);
	});

	test('A committed automation closes its dialog even when history refresh fails', async function () {
		const { page } = browserTests;

		await page.goto('/automations.html?locale=zh-CN');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.getByRole('button', { name: '新建任务', exact: true }).click();
		await page.getByRole('menuitem', { name: '手动设置' }).click();
		const dialog = page.getByRole('dialog');
		await dialog.getByLabel('标题', { exact: true }).fill('Saved once');
		await dialog.getByLabel('指令', { exact: true }).fill('Review changes');
		await page.evaluate(() => window.ashAutomations.failHistory());
		await dialog.getByRole('button', { name: '创建', exact: true }).click();
		await expect(dialog).toHaveCount(0);
		await expect(page.getByRole('button', { name: 'Saved once', exact: true })).toBeEnabled();
		await page.getByRole('button', { name: 'Saved once', exact: true }).click();
		const history = page.getByRole('region', { name: '运行历史', exact: true });
		const failure = history.getByText('无法加载运行历史。当前显示上次可用的历史。', { exact: true });
		await expect(failure).toBeVisible();
		await expect(page.getByRole('button', { name: '刷新', exact: true })).toHaveCount(0);
		expect(await page.evaluate(() => window.ashAutomations.saved.length)).toBe(1);
		await page.evaluate(() => window.ashAutomations.recoverHistory());
		await history.getByRole('button', { name: '重试', exact: true }).press('Enter');
		await expect(failure).toBeHidden();
		await expect(page.getByRole('button', { name: '重试', exact: true })).toHaveCount(0);
		await expect(page.locator('.ash-automations')).toBeFocused();
		expect(await page.evaluate(() => window.ashAutomations.saved.length)).toBe(1);
	});

	test('Sessions navigation hides Automations and Back/Forward restores each destination', async function () {
		const { page } = browserTests;

		await page.goto('/automations.html');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.evaluate(() => window.ashAutomations.openDraft());
		await expect(page.locator('[data-part="customview"]')).toBeHidden();
		expect(await page.evaluate(() => window.ashAutomations.selectedTitle())).toBe('New draft');
		await page.evaluate(() => window.ashAutomations.back());
		await expect(page.locator('[data-part="customview"]')).toBeVisible();
		await page.evaluate(() => window.ashAutomations.back());
		await expect(page.locator('[data-part="customview"]')).toBeHidden();
		expect(await page.evaluate(() => window.ashAutomations.selectedTitle())).toBe('Draft');
		await page.evaluate(() => window.ashAutomations.forward());
		await expect(page.locator('[data-part="customview"]')).toBeVisible();
		await page.evaluate(() => window.ashAutomations.forward());
		await expect(page.locator('[data-part="customview"]')).toBeHidden();
		expect(await page.evaluate(() => window.ashAutomations.selectedTitle())).toBe('New draft');
		expect(await page.evaluate(() => window.ashAutomations.stops())).toBe(0);
	});

	test('Always reports the host failure even when a run fails before creating a conversation', async function () {
		const { page } = browserTests;

		await page.goto('/automations.html');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.evaluate(() => window.ashAutomations.setRunNotifications('always'));
		await page.getByRole('article').getByRole('button', { name: 'Stop run', exact: true }).click();
		await page.evaluate(() => window.ashAutomations.deferRun());
		await page.getByRole('button', { name: 'Run now', exact: true }).click();
		await expect(page.getByRole('article').getByRole('button', { name: 'Stop run' })).toBeEnabled();
		await page.getByRole('button', { name: 'Scheduled review', exact: true }).click();
		await expect(page.locator('.ash-automation-run').first()).toHaveAccessibleName(/Pending/);
		await page.evaluate(() => window.ashAutomations.failRun());
		await expect.poll(() => page.evaluate(() => window.ashAutomations.errors)).toEqual(['Scheduled task Scheduled review: Could not create session']);
		await expect(page.locator('.ash-automation-run').first()).toHaveAccessibleName(/Failed/);
		await expectStaticDot('red');
	});

	test('A completed one-time task updates the localized card, status filter and accessible view', async function () {
		const { page } = browserTests;
		await page.goto('/automations.html?locale=zh-CN&once');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const card = page.getByRole('article', { name: 'Scheduled review' });
		await expect(card.getByRole('img')).toHaveCount(0);
		await expect(card).toHaveAttribute('aria-description', '已启用');
		await page.evaluate(() => window.ashAutomations.failRun());
		await expect(card).toHaveAttribute('aria-description', '失败');
		const filters = page.getByRole('button', { name: '筛选定时任务' });
		await filters.click();
		await expect(page.getByRole('menuitemradio', { name: '失败', exact: true })).toHaveCount(0);
		await page.getByRole('menuitemradio', { name: '已完成', exact: true }).click();
		await expect(card).toBeHidden();
		await filters.click();
		await page.getByRole('menuitemradio', { name: '全部', exact: true }).click();
		await page.locator('[data-part="customview"]').screenshot({ path: browserTests.info.outputPath('scheduled-failed.png') });
		await card.getByRole('button', { name: '重试', exact: true }).click();
		await expect(card).toHaveAttribute('aria-description', '运行中');
		await page.evaluate(() => window.ashAutomations.finish());
		await expect(card).toHaveAttribute('aria-description', '已完成');
		expect((await page.evaluate(() => window.ashAutomations.help())).view).toContain('Scheduled review · Local host · 已完成');
		await page.evaluate(() => window.ashAutomations.remoteEdit());
		await expect(card).toHaveAttribute('aria-description', '已启用');
	});

	test('The same task control runs and stops only its current execution, independently of the schedule', async function () {
		const { page } = browserTests;
		await page.goto('/automations.html?locale=en&catalogue=1');
		const card = page.getByRole('article', { name: 'Scheduled review' });
		const toolbar = card.getByRole('toolbar', { name: 'Scheduled review' });
		const control = toolbar.getByRole('button').first();
		await expect(control).toHaveAccessibleName('Stop run');
		await expect(page.getByRole('article', { name: 'Daily briefing' }).getByRole('button', { name: 'Run now' })).toBeVisible();
		await control.click();
		await expect(control).toHaveAccessibleName('Run now');
		await expect(control.locator('.ash-icon-play')).toBeVisible();
		await control.press('Enter');
		await expect(control).toHaveAccessibleName('Stop run');
		await expect(control.locator('.ash-icon-stop')).toBeVisible();
		await expect(control).toBeFocused();
		await expect(card).toHaveAttribute('aria-description', 'Running');
		await page.screenshot({ path: browserTests.info.outputPath('scheduled-running.png') });
		await control.press('Enter');
		await expect(control).toHaveAccessibleName('Run now');
		await expect(card).toHaveAttribute('aria-description', 'Enabled');
		await card.getByRole('button', { name: 'Scheduled review' }).click();
		await expect(page.locator('.ash-automation-run').first()).toHaveAccessibleName(/Stopped/);
		await expect(page.locator('.ash-automation-run-status')).toBeHidden();
		expect(await page.evaluate(() => window.ashAutomations.stops())).toBe(2);
		expect(await page.evaluate(() => window.ashAutomations.saved)).toEqual([]);
	});

	test('Stopping a run blocks another stop or start on the card and task details', async function () {
		const { page } = browserTests;
		await page.goto('/automations.html?locale=en&stopping');
		const card = page.getByRole('article', { name: 'Scheduled review' });
		await expect(card.getByRole('button', { name: 'Stopping' })).toBeDisabled();
		await expect(page.getByRole('button', { name: 'Stop run' })).toHaveCount(0);
		await card.getByRole('button', { name: 'Scheduled review' }).click();
		const details = page.locator('.ash-automation-details');
		await expect(details.getByRole('button', { name: 'Stopping', exact: true })).toBeDisabled();
		await page.evaluate(() => window.ashAutomations.finish());
		await expect(details.getByRole('button', { name: 'Run now' })).toBeEnabled();
		await expectStaticDot('blue');
	});

	test('The task menu supports disable, enable, edit, duplicate and removal with keyboard focus', async function () {
		const { page } = browserTests;

		await page.goto('/automations.html?locale=zh-CN');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const card = page.getByRole('article', { name: 'Scheduled review' });
		const more = card.getByRole('button', { name: '更多操作', exact: true });
		await more.press('Enter');
		const items = page.getByRole('menuitem');
		await expect(items).toHaveText(['禁用', '编辑', '创建副本', '删除']);
		await expect(items.first().locator('.ash-icon-clock-pause')).toBeVisible();
		const remove = page.getByRole('menuitem', { name: '删除', exact: true });
		await expect(remove).toBeDisabled();
		await page.screenshot({ path: browserTests.info.outputPath('scheduled-menu.png') });
		await page.getByRole('menuitem', { name: '禁用', exact: true }).press('Enter');
		await expect(card).toHaveAttribute('aria-description', '已禁用');
		await expect(more).toBeFocused();
		await more.press('ArrowDown');
		await expect(items.first().locator('.ash-icon-clockface')).toBeVisible();
		await page.getByRole('menuitem', { name: '启用', exact: true }).press('Enter');
		await expect(card).toHaveAttribute('aria-description', '已启用');
		await card.getByRole('button', { name: '停止运行', exact: true }).press('Enter');
		for (const [action, title] of [['编辑', 'Scheduled review'], ['创建副本', 'Scheduled review 副本']] as const) {
			await more.press('Enter');
			await page.getByRole('menuitem', { name: action }).press('Enter');
			await expect(page.getByRole('dialog').getByLabel('标题', { exact: true })).toHaveValue(title);
			await page.keyboard.press('Escape');
			await expect(more).toBeFocused();
		}
		await more.press('Enter');
		await expect(remove).toBeEnabled();
		await remove.press('Enter');
		await expect(card).toHaveCount(0);
		await expect(page.getByRole('heading', { name: '创建第一个定时任务' })).toBeVisible();
		await expect(page.getByRole('button', { name: '新建任务', exact: true })).toBeEnabled();
	});

	test('Automations searches and filters retained cards, with a keyboard path out of empty results', async function () {
		const { page } = browserTests;

		await page.goto('/automations.html?locale=zh-CN&catalogue=1');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const cards = page.locator('.ash-automation-card:visible');
		await expect(cards).toHaveCount(2);
		const wide = await cards.evaluateAll(elements => elements.map(element => element.getBoundingClientRect()));
		expect(wide[0]!.y).toBe(wide[1]!.y);
		expect(wide[1]!.x - wide[0]!.right).toBe(12);
		const filters = page.getByRole('button', { name: '筛选定时任务' });
		await expect(filters.locator('.ash-icon-list-filter')).toBeVisible();
		const toolbar = page.locator('.ash-catalog-header').getByRole('toolbar');
		await expect(toolbar.getByRole('button')).toHaveCount(2);
		await filters.press('Enter');
		const items = page.getByRole('menuitemradio');
		await expect(items).toHaveText(['全部', '运行中', '已禁用', '已完成']);
		await expect(items.first()).toHaveAttribute('aria-checked', 'true');
		await expect(items.locator('.ash-menu-action-icon')).toHaveCount(0);
		const disabled = page.getByRole('menuitemradio', { name: '已禁用', exact: true });
		await page.screenshot({ path: browserTests.info.outputPath('scheduled-filters.png') });
		await disabled.press('Enter');
		await expect(cards).toHaveCount(1);
		await expect(cards).toHaveAttribute('aria-label', 'Daily briefing');
		await expect(filters).toHaveAttribute('aria-pressed', 'true');
		await filters.press('Enter');
		await expect(disabled).toHaveAttribute('aria-checked', 'true');
		await page.keyboard.press('Escape');
		await expect(filters).toBeFocused();
		const search = page.getByRole('searchbox', { name: '搜索定时任务' });
		await search.fill('missing');
		await expect(cards).toHaveCount(0);
		await expect(page.getByText('没有符合筛选条件的定时任务。')).toBeVisible();
		await page.getByRole('button', { name: '清除筛选' }).press('Enter');
		await expect(search).toBeFocused();
		await expect(search).toHaveValue('');
		await expect(cards).toHaveCount(2);
		await search.fill('/saved');
		await expect(cards).toHaveCount(1);
		await expect(cards).toHaveAttribute('aria-label', 'Scheduled review');
		await search.fill('');
		await expect(cards).toHaveCount(2);
		const field = page.locator('.ash-automation-search > .ash-input-box-search');
		await expect(search).toHaveCSS('outline-style', 'none');
		await expect(field).toHaveCSS('height', '28px');
		await expect(field).toHaveCSS('box-shadow', /rgb\(0, 120, 212\) 0px 0px 0px 1px/);
		await page.locator('[data-part="customview"]').screenshot({ path: browserTests.info.outputPath('automations-designed-page.png') });
		await page.setViewportSize({ width: 360, height: 740 });
		await expect.poll(() => page.locator('.ash-custom-view-page').evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
		const bounds = await cards.evaluateAll(elements => elements.map(element => element.getBoundingClientRect().x));
		expect(bounds[0]).toBe(bounds[1]);
		await page.locator('[data-part="customview"]').screenshot({ path: browserTests.info.outputPath('automations-designed-narrow.png') });
		await filters.press('Enter');
		await disabled.press('Enter');
		await cards.getByRole('button', { name: '更多操作', exact: true }).press('Enter');
		await page.getByRole('menuitem', { name: '启用', exact: true }).press('Enter');
		await expect(cards).toHaveCount(0);
		await expect(search).toBeFocused();
		await expect(page.getByText('没有符合筛选条件的定时任务。')).toBeVisible();
	});

	test('Scheduled task catalogue refresh keeps keyboard focus when a card stops matching the search', async function () {
		const { page } = browserTests;

		await page.goto('/automations.html');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const search = page.getByRole('searchbox', { name: 'Search scheduled tasks' });
		await search.fill('Scheduled review');
		const title = page.getByRole('article', { name: 'Scheduled review' }).getByRole('button', { name: 'Scheduled review' });
		await title.focus();
		await expect(title).toBeFocused();
		await page.evaluate(() => window.ashAutomations.rename());
		await expect(page.getByText('No scheduled tasks match your filters.')).toBeVisible();
		await expect(search).toBeFocused();
		await search.fill('');
		await expect(page.getByRole('article', { name: 'Updated review' })).toBeVisible();
	});

	test('Automation templates open editable localized drafts and only save on explicit submission', async function () {
		const { page } = browserTests;

		await page.goto('/automations.html?locale=zh-CN&empty=1');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await expect(page.getByRole('heading', { name: '创建第一个定时任务' })).toBeVisible();
		const template = page.getByRole('button', { name: '每日简报', exact: true });
		await expect(page.getByRole('tab', { name: '我的' })).toBeFocused();
		await page.keyboard.press('ArrowRight');
		await page.keyboard.press('Enter');
		await expect(page.getByRole('tab', { name: '模板' })).toHaveAttribute('aria-selected', 'true');
		await expect(template.locator('.ash-automation-schedule')).toHaveText('每天 · 09:00');
		await expect(page.locator('.ash-automation-detail-history')).toHaveCount(0);
		await page.locator('[data-part="customview"]').screenshot({ path: browserTests.info.outputPath('automations-designed-empty.png') });
		await template.press('Enter');
		const dialog = page.getByRole('dialog');
		await expect(dialog.getByLabel('标题', { exact: true })).toHaveValue('每日简报');
		await expect(dialog.getByLabel('指令', { exact: true })).toHaveValue('查看此项目的近期活动，总结进展、指出阻碍，并建议接下来的优先事项。');
		await expect(dialog.getByLabel('计划', { exact: true })).toHaveText('每天');
		await expect(dialog.getByLabel('时间', { exact: true })).toHaveValue('09:00');
		expect(await page.evaluate(() => window.ashAutomations.saved)).toEqual([]);
		await page.keyboard.press('Escape');
		await expect(template).toBeFocused();
		await page.getByRole('button', { name: '每周回顾', exact: true }).press('Enter');
		await dialog.getByRole('button', { name: '创建', exact: true }).press('Enter');
		await expect(dialog).toHaveCount(0);
		await expect(page.getByRole('article', { name: '每周回顾' })).toBeVisible();
		const saved = await page.evaluate(() => window.ashAutomations.saved);
		expect(saved).toHaveLength(1);
		expect(saved[0]?.schedule).toMatchObject({ type: 'weekly', weekdays: [5], hour: 17, minute: 0 });
	});

	test('Cancelling a template retains the previous task search', async () => {
		const { page } = browserTests;
		await page.goto('/automations.html?catalogue');
		const search = page.getByRole('searchbox');
		await search.fill('review');
		await page.getByRole('tab', { name: 'Templates' }).click();
		await expect(search).toBeHidden();
		await expect(page.getByRole('article')).toHaveCount(0);
		await page.getByRole('button', { name: 'Daily briefing', exact: true }).click();
		const dialog = page.getByRole('dialog');
		await expect(dialog.locator('form')).toHaveAttribute('data-automation-kind', 'code');
		await page.keyboard.press('Escape');
		await page.getByRole('tab', { name: 'Yours' }).click();
		await expect(search).toHaveValue('review');
		await expect(page.getByRole('article')).toHaveCount(1);
	});

	test('Scheduled breadcrumbs keep a short title separate from the toolbar menu', async () => {
		const { page, info } = browserTests;
		await page.goto('/automations.html?title=1');
		const card = page.getByRole('article');
		const cardMore = card.getByRole('button', { name: 'More Actions' });
		await cardMore.hover();
		const hover = await cardMore.evaluate(button => getComputedStyle(button).backgroundColor);
		await card.getByRole('button', { name: '1', exact: true }).hover();
		await page.mouse.down();
		await page.evaluate(() => window.ashAutomations.refresh());
		await page.mouse.up();
		const trail = page.locator('.ash-sessions-titlebar-center-left').getByRole('navigation', { name: 'Scheduled', exact: true });
		const separator = trail.locator('[data-ash-icon-id="chevron-right-compact"]');
		await expect(separator).toHaveCSS('font-size', '12px');
		await expect(separator).toHaveCSS('width', '28px');
		await expect(separator).toHaveCSS('height', '28px');
		const current = trail.locator('[aria-current="page"]');
		const more = trail.getByRole('button', { name: 'More Actions', exact: true });
		await more.hover();
		await expect(page.getByRole('tooltip')).toHaveText('More Actions');
		await page.screenshot({ path: info.outputPath('scheduled-title-more.png'), clip: { x: 0, y: 0, width: 510, height: 120 } });
		const title = (await current.boundingBox())!;
		const button = (await more.boundingBox())!;
		expect(button.width).toBe(28);
		expect(button.height).toBe(28);
		expect(title.width).toBeGreaterThanOrEqual(24);
		expect(title.y).toBeCloseTo(button.y);
		expect(title.height).toBe(button.height);
		expect(title.x + title.width).toBeCloseTo(button.x);
		await expect(more).toHaveCSS('background-color', hover);
		await expect(more.locator('[data-ash-icon-id="ellipsis-large"]')).toBeVisible();
		await more.click();
		await page.mouse.move(0, 0);
		await expect(more).toHaveAttribute('aria-expanded', 'true');
		await expect(more).toHaveCSS('background-color', hover);
		await page.keyboard.press('Escape');
		await expect(more).toBeFocused();
	});

	test('Scheduled breadcrumbs truncate a long title without moving the root or hiding More', async () => {
		const { page } = browserTests;
		const title = '每周项目进度汇总'.repeat(8);
		await page.goto(`/automations.html?locale=zh-CN&theme=hcDark&title=${encodeURIComponent(title)}`);
		await page.getByRole('article').getByRole('button', { name: title, exact: true }).press('Enter');
		const trail = page.getByRole('navigation', { name: '定时任务', exact: true });
		const root = trail.getByRole('button', { name: '定时任务', exact: true });
		const current = trail.locator('[aria-current="page"]');
		const more = trail.getByRole('button', { name: '更多操作' });
		await expect(current).toHaveText(title);
		const left = (await root.boundingBox())!.x;
		await page.setViewportSize({ width: 360, height: 720 });
		await expect(more).toBeInViewport({ ratio: 1 });
		expect((await root.boundingBox())!.x).toBe(left);
		expect(await current.evaluate(node => node.scrollWidth > node.clientWidth)).toBe(true);
		await current.hover();
		await expect(page.getByRole('tooltip')).toHaveText(title + '\n双击重命名');
		await root.press('End');
		await expect(more).toBeFocused();
		await more.press('Home');
		await expect(root).toBeFocused();
	});

	test('Scheduled breadcrumb menu follows the selected task and returns to the list after deletion', async function () {
		const { page } = browserTests;
		await page.goto('/automations.html?locale=zh-CN');
		await page.getByRole('button', { name: 'Scheduled review', exact: true }).click();
		const trail = page.getByRole('navigation', { name: '定时任务', exact: true });
		const root = trail.getByRole('button', { name: '定时任务', exact: true });
		const more = trail.getByRole('button', { name: '更多操作', exact: true });
		await expect(more).toHaveCSS('width', '28px');
		await expect(more).toHaveCSS('height', '28px');
		await root.press('ArrowRight');
		await expect(more).toBeFocused();
		await more.press('ArrowLeft');
		await expect(root).toBeFocused();
		await more.press('Enter');
		await expect(page.getByRole('menuitem')).toHaveText(['重命名', '删除']);
		await expect(page.getByRole('menuitem').locator('.ash-icon')).toHaveCount(0);
		const remove = page.getByRole('menuitem', { name: '删除' });
		await expect(remove).toBeDisabled();
		await page.getByRole('menuitem', { name: '重命名' }).press('Enter');
		const input = trail.getByRole('textbox', { name: '标题' });
		await expect(input).toBeFocused();
		await expect(input).toHaveValue('Scheduled review');
		for (const invalid of ['   ', '报'.repeat(67)]) {
			await input.fill(invalid);
			await input.press('Enter');
			await expect(input).toHaveAttribute('aria-invalid', 'true');
			await expect(input).toHaveJSProperty('validationMessage', '请输入标题，长度不能超过 200 字节。');
		}
		await input.press('Escape');
		await expect(more).toBeFocused();
		const current = trail.locator('[aria-current="page"]');
		await expect(current).toHaveText('Scheduled review');
		await current.dblclick();
		await input.fill('  Weekly review  ');
		await input.press('Enter');
		await expect(current).toHaveText('Weekly review');
		await expect(page.getByRole('heading', { name: 'Weekly review' })).toBeVisible();
		expect(await page.evaluate(() => window.ashAutomations.saved[0])).toMatchObject({ title: 'Weekly review', prompt: 'Review changes' });
		await expect(more).toBeFocused();
		await page.evaluate(() => window.ashAutomations.finish());
		await more.click();
		await expect(remove).toBeEnabled();
		await remove.click();
		await expect(trail).toHaveCount(0);
		await expect(page.getByRole('heading', { name: '创建第一个定时任务' })).toBeVisible();
	});

	test('Scheduled task details place history beside instructions and keep Run now next to the switch', async function () {
		const { page } = browserTests;
		await page.setViewportSize({ width: 800, height: 720 });
		await page.goto('/automations.html?catalogue=1&chat=1');
		await page.getByRole('button', { name: 'Daily briefing', exact: true }).click();
		const details = page.getByRole('region', { name: 'Scheduled task details' });
		const title = (await details.getByRole('heading', { name: 'Daily briefing' }).boundingBox())!;
		const description = (await details.getByText('A morning overview of the team’s priorities.').boundingBox())!;
		expect(description.x).toBeCloseTo(title.x);
		expect(description.y).toBeGreaterThan(title.y + title.height);
		const run = details.getByRole('button', { name: 'Run now' });
		await expect(run).toHaveClass(/ash-button-primary/);
		await expect(run.locator('.ash-icon-play')).toBeVisible();
		const button = (await run.boundingBox())!;
		const toggle = (await details.locator('.ash-switch').boundingBox())!;
		expect(button.x + button.width).toBeLessThan(toggle.x);
		expect(button.y + button.height / 2).toBeCloseTo(toggle.y + toggle.height / 2, 0);
		const history = details.getByRole('heading', { name: 'Run history' });
		const instructions = details.getByRole('heading', { name: 'Instructions' });
		const left = (await history.boundingBox())!;
		expect(left.y).toBeGreaterThan(description.y + description.height);
		const right = (await instructions.boundingBox())!;
		expect(left.x + left.width).toBeLessThan(right.x);
		expect(left.y).toBeCloseTo(right.y);
		await expect(details.getByText('Repeats', { exact: true })).toBeVisible();
		await expect(details.getByText('Task type', { exact: true })).toHaveCount(0);
		await expect(details.getByText('Next run', { exact: true })).toHaveCount(0);
		await expect(details.getByText('Run on', { exact: true })).toHaveCount(0);
		await page.screenshot({ path: browserTests.info.outputPath('scheduled-task-columns.png') });
		await page.setViewportSize({ width: 360, height: 740 });
		expect((await instructions.boundingBox())!.y).toBeGreaterThan((await history.boundingBox())!.y);
		expect(await details.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
	});

	test('Scheduled task details preserve the executed version and keep results inside the independent page', async function () {
		const { page } = browserTests;

		await page.setViewportSize({ width: 1280, height: 900 });
		await page.goto('/automations.html?locale=zh-CN&theme=dark');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.evaluate(() => window.ashAutomations.rename());
		const title = page.getByRole('button', { name: 'Updated review', exact: true });
		await title.press('Enter');
		const details = page.getByRole('region', { name: '定时任务详情' });
		await expect(details).toContainText('Updated instructions');
		await expect(details.locator('.ash-automation-card-actions button')).toHaveCount(1);
		await expect(details).not.toContainText('任务版本');
		await expect(details).not.toContainText('关闭窗口后');
		const trail = page.getByRole('navigation', { name: '定时任务', exact: true });
		await expect(trail.locator('[aria-current]')).toHaveText('Updated review');
		await expect(page.locator('.ash-catalog-header')).toBeHidden();
		const schedule = details.getByRole('switch', { name: '按计划运行' });
		await expect(schedule).toBeChecked();
		await schedule.press('Space');
		await expect(schedule).not.toBeChecked();
		await expect(schedule).toBeEnabled();
		await schedule.press('Space');
		await expect(schedule).toBeChecked();
		await expect(schedule).toBeEnabled();
		await page.locator('[data-part="customview"]').screenshot({ path: browserTests.info.outputPath('automation-task-details.png') });
		const row = details.locator('.ash-automation-detail-history button');
		await expect(row).toHaveAccessibleName(/需要输入$/);
		await expect(row).not.toContainText('版本');
		await expectStaticDot('orange');
		await row.press('Enter');
		await expect(trail.getByRole('button', { name: '更多操作' })).toHaveCount(0);
		await expect(details.getByRole('heading', { name: 'Scheduled review', exact: true })).toBeFocused();
		await expect(details).toContainText('Review changes');
		await expect(details).not.toContainText('Updated instructions');
		await expect(details).not.toContainText('版本');
		await expect(details.locator('.ash-automation-result')).toContainText('Added regression coverage');
		await expect(details.getByRole('list')).toContainText('src/scheduler.test.ts · +24 −0');
		expect(await page.evaluate(() => window.ashAutomations.opened)).toEqual([]);
		expect((await page.evaluate(() => window.ashAutomations.help())).view).toContain('Added regression coverage');
		await page.locator('[data-part="customview"]').screenshot({ path: browserTests.info.outputPath('automation-run-result.png') });
		await page.setViewportSize({ width: 360, height: 740 });
		expect(await page.locator('.ash-custom-view-page').evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
		await details.locator('.ash-automation-result').scrollIntoViewIfNeeded();
		await page.locator('[data-part="customview"]').screenshot({ path: browserTests.info.outputPath('automation-run-narrow.png') });
		await trail.getByRole('button', { name: 'Updated review' }).press('Enter');
		await expect(trail.getByRole('button', { name: '更多操作' })).toBeVisible();
		await expect(schedule).toBeVisible();
		await trail.getByRole('button', { name: '定时任务', exact: true }).press('Enter');
		await expect(page.locator('.ash-catalog-header')).toBeVisible();
		await expect(trail).toHaveCount(0);
		await expect(title).toBeFocused();
		await title.press('Enter');
		await page.evaluate(() => window.ashAutomations.refresh());
		await expect(trail).toHaveCount(1);
		await expect(trail.locator('[aria-current]')).toHaveText('Updated review');
	});

	test('Create with Ash hides the side pane and opens a separate unsent task draft', async function () {
		const { page } = browserTests;
		await page.goto('/automations.html');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.getByRole('button', { name: 'New task', exact: true }).click();
		await page.getByRole('menuitem', { name: 'Create with Ash' }).click();
		await expect(page.locator('[data-part="customview"]')).toBeHidden();
		await expect(page.getByRole('dialog')).toHaveCount(0);
		expect(await page.evaluate(() => ({
			hiddenParts: window.ashAutomations.hiddenParts,
			title: window.ashAutomations.selectedTitle(), prompts: window.ashAutomations.prompts, saved: window.ashAutomations.saved,
		}))).toEqual({ hiddenParts: ['editor'], title: 'New task', prompts: ['Help me create a scheduled task. Ask what it should do and when it should run.'], saved: [] });
	});

	test('Schedule icons open themed pickers and Escape restores the input', async function () {
		const { page } = browserTests;
		await page.goto('/automations.html?chat=1');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.evaluate(() => window.ashAutomations.newChatTask());
		const dialog = page.getByRole('dialog');
		const checkPicker = async (input: typeof dialog, iconId: string) => {
			const trigger = input.locator('+ .ash-action-bar .ash-button-secondary');
			const icon = trigger.locator('.ash-icon');
			await expect(icon).toHaveAttribute('data-ash-icon-id', iconId);
			await expect(icon).toHaveAttribute('aria-hidden', 'true');
			await trigger.focus();
			const field = (await input.locator('..').boundingBox())!;
			const button = (await trigger.boundingBox())!;
			expect(field.height).toBe(28);
			expect({
				top: button.y - field.y,
				bottom: field.y + field.height - button.y - button.height,
				right: field.x + field.width - button.x - button.width,
			}).toEqual({ top: 2, bottom: 2, right: 2 });
			if (await input.getAttribute('aria-label') === 'Start') {
				await input.locator('..').screenshot({ path: browserTests.info.outputPath('schedule-date-focus.png') });
			}
			const glyph = (await icon.boundingBox())!;
			expect(glyph).toEqual({ x: button.x + 4, y: button.y + 4, width: 16, height: 16 });
			await page.mouse.click(glyph.x + glyph.width / 2, glyph.y + glyph.height / 2);
			const panel = page.locator('.ash-schedule-picker');
			await expect(panel).toBeVisible();
			await expect(page.locator('.ash-automation-date-time input:open')).toHaveCount(0);
			await expect(panel.locator(':focus')).toHaveCount(1);
			await page.keyboard.press('Escape');
			await expect(panel).toHaveCount(0);
			await expect(input).toBeFocused();
		};
		await checkPicker(dialog.getByLabel('Time', { exact: true }), 'clockface');
		for (const date of await dialog.locator('.ash-automation-range input').all()) {
			await checkPicker(date, 'calendar-large');
		}
		await dialog.getByRole('combobox', { name: 'Schedule' }).click();
		await page.locator('.ash-select-box-list').getByText('Once', { exact: true }).click();
		await checkPicker(dialog.getByLabel('Date and time', { exact: true }), 'calendar-large');
		const once = dialog.getByLabel('Date and time', { exact: true });
		await expect(once).toHaveAttribute('placeholder', 'MM/DD/YYYY HH:mm');
		await once.locator('..').screenshot({ path: browserTests.info.outputPath('schedule-once.png') });
		const onceSlack = await once.evaluate(placeholderSlack);
		expect(onceSlack).toBeGreaterThanOrEqual(0);
		expect(onceSlack).toBeLessThanOrEqual(20);
		await once.fill('12/31/2032 23:59');
		await once.press('Space');
		await page.keyboard.press('ArrowRight');
		await page.keyboard.press('Enter');
		await page.locator('.ash-schedule-picker').getByText('Done').click();
		await expect(once).toHaveValue('01/01/2033 23:59');
	});

	test('Date hints follow the window language and invalid typed dates cannot be submitted', async function () {
		const { page } = browserTests;
		for (const [locale, hint] of [['en', 'MM/DD/YYYY'], ['zh-CN', '年/月/日']]) {
			await page.goto('/automations.html?chat=1&locale=' + locale);
			await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
			await page.evaluate(() => window.ashAutomations.newChatTask());
			const dates = page.locator('.ash-automation-range input');
			await expect(dates).toHaveCount(2);
			const help = page.getByRole('button', { name: locale === 'en' ? 'About the date range' : '日期范围说明' });
			const idleColor = await help.evaluate(node => getComputedStyle(node).color);
			await help.hover();
			await expect(help).not.toHaveCSS('color', idleColor);
			await expect(help).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
			const tooltip = page.getByText(locale === 'en' ? 'The schedule above runs only' : '上方计划仅在指定的日期范围内执行').filter({ visible: true });
			await expect(tooltip).toHaveCSS('text-align', 'center');
			await dates.first().hover();
			for (const input of await dates.all()) {
				await expect(input).toHaveAttribute('placeholder', hint);
				const slack = await input.evaluate(placeholderSlack);
				expect(slack).toBeGreaterThanOrEqual(0);
				if (locale === 'en') expect(slack).toBeLessThanOrEqual(20);
			}
			await dates.first().focus();
			await page.locator('.ash-automation-range').screenshot({ path: browserTests.info.outputPath('schedule-dates-' + locale + '.png') });
			await dates.first().fill(locale === 'en' ? '02/29/2027' : '2027/02/29');
			await expect(dates.first()).toHaveJSProperty('validationMessage', locale === 'en' ? 'Use the format MM/DD/YYYY.' : '请使用年/月/日格式。');
			await dates.last().fill(locale === 'en' ? '02/28/2028' : '2028/02/28');
			await dates.first().fill(locale === 'en' ? '02/29/2028' : '2028/02/29');
			expect(await dates.last().evaluate(element => (element as HTMLInputElement).checkValidity())).toBe(false);
			await dates.first().press('Space');
			await page.locator('.ash-schedule-picker [value="2028-03-02"]').click();
			await expect(dates.first()).toHaveValue(locale === 'en' ? '03/02/2028' : '2028/03/02');
			await dates.first().clear();
			expect(await dates.last().evaluate(element => (element as HTMLInputElement).checkValidity())).toBe(true);
		}
	});

	test('Schedule pickers commit time, respect the start date and clear the range', async function () {
		const { page } = browserTests;
		await page.setViewportSize({ width: 400, height: 610 });
		await page.goto('/automations.html?chat=1');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.evaluate(() => window.ashAutomations.newChatTask());
		const picker = page.locator('.ash-schedule-picker');
		const time = page.locator('input[type=time]');
		await time.press('Alt+ArrowDown');
		await page.keyboard.press('ArrowDown');
		await page.keyboard.press('Escape');
		await expect(time).toHaveValue('09:00');
		await page.getByRole('button', { name: 'Choose Time' }).click();
		await picker.getByRole('group', { name: 'Hour' }).getByText('11').click();
		await picker.getByRole('group', { name: 'Minute' }).getByText('37').click();
		const selectedTime = picker.getByRole('button', { pressed: true });
		await expect(selectedTime).toHaveText(['11', '37']);
		const selectionColor = await selectedTime.first().evaluate(button => getComputedStyle(button).backgroundColor);
		expect(selectionColor).not.toBe('rgba(0, 0, 0, 0)');
		await expect(selectedTime.last()).toHaveCSS('background-color', selectionColor);
		await picker.screenshot({ path: browserTests.info.outputPath('schedule-time.png') });
		await picker.getByText('Done').click();
		await expect(time).toHaveValue('11:37');
		const start = page.getByLabel('Start', { exact: true });
		const end = page.getByLabel('End', { exact: true });
		await start.fill('02/28/2028');
		await end.fill('02/29/2028');
		await end.press('Space');
		await expect(picker.locator('[value="2028-02-27"]')).toBeDisabled();
		const selectedDate = picker.getByRole('button', { pressed: true });
		await expect(selectedDate).toHaveAttribute('value', '2028-02-29');
		await expect(selectedDate).toHaveCSS('background-color', selectionColor);
		await picker.screenshot({ path: browserTests.info.outputPath('schedule-calendar.png') });
		const bounds = (await picker.boundingBox())!;
		expect(bounds.x + bounds.width).toBeLessThanOrEqual(400);
		expect(bounds.y + bounds.height).toBeLessThanOrEqual(610);
		await page.keyboard.press('ArrowRight');
		await expect(selectedDate).toHaveCSS('background-color', selectionColor);
		await page.keyboard.press('Enter');
		await expect(end).toHaveValue('03/01/2028');
		await start.press('Space');
		await picker.getByText('Clear').click();
		await expect(start).toHaveValue('');
		await expect(end).toHaveAttribute('min', '');
		for (const theme of ['dark', 'hcDark']) {
			await page.goto('/automations.html?chat=1&theme=' + theme);
			await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
			await page.evaluate(() => window.ashAutomations.newChatTask());
			await start.press('Space');
			await picker.getByRole('button', { name: 'Next month' }).click();
			await page.screenshot({ path: browserTests.info.outputPath('schedule-' + theme + '.png') });
			await page.keyboard.press('Escape');
			await expect(start).toBeFocused();
		}
	});

	test('Only the text label and its control focus a task field', async function () {
		const { page } = browserTests;
		await page.goto('/automations.html?chat=1');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.evaluate(() => window.ashAutomations.newChatTask());
		const dialog = page.getByRole('dialog');
		for (const title of ['Title', 'Description', 'Instructions']) {
			const label = dialog.getByText(title, { exact: true });
			const field = dialog.getByRole('textbox', { name: title, exact: true });
			const row = (await label.boundingBox())!;
			const box = (await field.boundingBox())!;
			await dialog.getByRole('button', { name: 'Cancel' }).focus();
			await page.mouse.click(box.x + box.width / 2, row.y + row.height / 2);
			await expect(field).not.toBeFocused();
			await label.click();
			await expect(field).toBeFocused();
		}
	});

	test('Empty task fields receive focus without native required tooltips', async function () {
		const { page } = browserTests;
		await page.goto('/automations.html?chat=1');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.evaluate(() => window.ashAutomations.newChatTask());
		const dialog = page.getByRole('dialog');
		const create = dialog.getByRole('button', { name: 'Create', exact: true });
		for (const label of ['Title', 'Instructions']) {
			const field = dialog.getByLabel(label, { exact: true });
			await create.click();
			await expect(field).toBeFocused();
			await expect(field).toHaveAttribute('aria-required', 'true');
			await expect(field).toHaveJSProperty('validationMessage', '');
			await field.fill('Daily check');
		}
		expect(await page.evaluate(() => window.ashAutomations.saved)).toHaveLength(0);
	});

	test('Recurring schedules show empty dates by default and preserve either date on its own', async function () {
		const { page } = browserTests;
		await page.goto('/automations.html?chat=1');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.evaluate(() => window.ashAutomations.newChatTask());
		const dialog = page.getByRole('dialog');
		const start = dialog.getByLabel('Start', { exact: true });
		const end = dialog.getByLabel('End', { exact: true });
		await expect(start).toBeVisible();
		await expect(end).toBeVisible();
		await expect(start).toHaveValue('');
		await expect(end).toHaveValue('');
		await expect(dialog.getByRole('button', { name: 'About the date range' })).toBeVisible();
		for (const field of [
			dialog.getByLabel('Title', { exact: true }), dialog.getByLabel('Time', { exact: true }).locator('..'), start.locator('..'), end.locator('..'),
			dialog.getByRole('combobox', { name: 'Schedule' }), dialog.getByRole('combobox', { name: 'Project' }),
			dialog.getByRole('button', { name: 'Create' }), dialog.getByRole('button', { name: 'Cancel' }),
		]) {
			await expect(field).toHaveCSS('height', '28px');
		}
		await dialog.screenshot({ path: browserTests.info.outputPath('scheduled-dates.png') });
		await dialog.getByLabel('Title', { exact: true }).fill('Daily check');
		await dialog.getByLabel('Instructions').fill('Review changes');
		await end.fill('03/31/2030');
		await dialog.getByRole('button', { name: 'Create', exact: true }).click();
		await expect(dialog).toHaveCount(0);
		const endOnly = await page.evaluate(() => window.ashAutomations.saved[0]?.schedule);
		expect(endOnly).toMatchObject({ range: { endsOn: '2030-03-31' } });
		expect(endOnly).not.toHaveProperty('range.startsOn');
		await page.evaluate(() => window.ashAutomations.editChatTask());
		await expect(start).toHaveValue('');
		await expect(end).toHaveValue('03/31/2030');
		await end.clear();
		await start.fill('01/01/2030');
		await dialog.getByRole('button', { name: 'Save', exact: true }).click();
		await expect(dialog).toHaveCount(0);
		const startOnly = await page.evaluate(() => window.ashAutomations.saved[1]?.schedule);
		expect(startOnly).toMatchObject({ range: { startsOn: '2030-01-01' } });
		expect(startOnly).not.toHaveProperty('range.endsOn');
		await page.evaluate(() => window.ashAutomations.editChatTask());
		await expect(start).toHaveValue('01/01/2030');
		await expect(end).toHaveValue('');
	});

	test('Schedule applies one inclusive range across recurring modes and excludes Once and Manual', async function () {
		const { page } = browserTests;
		await page.goto('/automations.html?chat=1');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.evaluate(() => window.ashAutomations.newChatTask());
		const dialog = page.getByRole('dialog');
		await dialog.getByLabel('Title', { exact: true }).fill('Month end');
		await dialog.getByLabel('Instructions').fill('Review changes');
		const frequency = dialog.getByRole('combobox', { name: 'Schedule' });
		const options = page.locator('.ash-select-box-list').getByRole('option');
		const choose = async (name: string) => {
			await frequency.click();
			await options.getByText(name, { exact: true }).click();
		};
		await expect(frequency).toContainText('Daily');
		await frequency.click();
		await expect(options).toHaveText(['Minutely', 'Hourly', 'Daily', 'Weekdays', 'Weekly', 'Monthly', 'Once', 'Manual']);
		await options.getByText('Minutely').click();
		await expect(dialog.getByLabel('Interval in minutes')).toHaveValue('15');
		await expect(dialog.getByLabel('Interval in minutes').locator('..')).toHaveCSS('height', '28px');
		const minutes = dialog.getByLabel('Interval in minutes');
		const decrease = dialog.getByRole('button', { name: 'Decrease', exact: true });
		const increase = dialog.getByRole('button', { name: 'Increase', exact: true });
		const stepper = (await minutes.locator('..').boundingBox())!;
		const minus = (await decrease.boundingBox())!;
		const plus = (await increase.boundingBox())!;
		expect(minus.x - stepper.x).toBe(2);
		expect(stepper.x + stepper.width - plus.x - plus.width).toBe(2);
		await decrease.click();
		await expect(minutes).toHaveValue('14');
		await minutes.press('ArrowUp');
		await expect(minutes).toHaveValue('15');
		await dialog.screenshot({ path: browserTests.info.outputPath('scheduled-minutes.png') });
		await minutes.fill('525600');
		await expect(increase).toBeDisabled();
		expect(await minutes.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
		const start = dialog.getByLabel('Start', { exact: true });
		const end = dialog.getByLabel('End', { exact: true });
		await start.fill('01/01/2030');
		await end.fill('12/31/2029');
		expect(await end.evaluate(node => (node as HTMLInputElement).checkValidity())).toBe(false);
		await end.fill('03/31/2030');
		await choose('Hourly');
		await expect(dialog.getByLabel('Interval in hours')).toHaveValue('1');
		await expect(decrease).toBeDisabled();
		await increase.click();
		await expect(dialog.locator('.ash-automation-number:visible')).toContainText('hours');
		await expect(start).toHaveValue('01/01/2030');
		await choose('Manual');
		await expect(start).toBeHidden();
		await expect(end).toBeHidden();
		await expect(dialog.getByLabel('Time', { exact: true })).toBeHidden();
		await choose('Once');
		await expect(start).toBeHidden();
		await expect(end).toBeHidden();
		await expect(dialog.getByLabel('Date and time', { exact: true }).locator('..')).toHaveCSS('height', '28px');
		await choose('Monthly');
		await dialog.getByLabel('Day', { exact: true }).fill('31');
		await expect(end).toHaveValue('03/31/2030');
		await dialog.screenshot({ path: browserTests.info.outputPath('scheduled-range.png') });
		await dialog.getByRole('button', { name: 'Create' }).click();
		await expect(dialog).toHaveCount(0);
		expect(await page.evaluate(() => window.ashAutomations.saved[0]?.schedule)).toMatchObject({
			type: 'monthly', day: 31, hour: 9, minute: 0, range: { startsOn: '2030-01-01', endsOn: '2030-03-31' },
		});
		await page.evaluate(() => window.ashAutomations.editChatTask());
		await expect(dialog.getByLabel('Day', { exact: true })).toHaveValue('31');
		await expect(start).toHaveValue('01/01/2030');
		await expect(end).toHaveValue('03/31/2030');
		await start.clear();
		await end.clear();
		await choose('Hourly');
		await dialog.getByLabel('Interval in hours').fill('2');
		await dialog.getByRole('button', { name: 'Save', exact: true }).click();
		await expect(dialog).toHaveCount(0);
		const interval = await page.evaluate(() => window.ashAutomations.saved[1]?.schedule);
		expect(interval).toMatchObject({ type: 'interval', minutes: 120 });
		expect(interval).not.toHaveProperty('range');
		await page.evaluate(() => window.ashAutomations.editChatTask());
		await expect(dialog.getByLabel('Interval in hours')).toHaveValue('2');
		await end.fill('03/31/2030');
		await choose('Manual');
		await dialog.getByRole('button', { name: 'Save', exact: true }).click();
		await expect(dialog).toHaveCount(0);
		expect(await page.evaluate(() => window.ashAutomations.saved[2]?.schedule)).toEqual({ type: 'manual' });
	});

	test('New Chat tasks prefer the configured model over the last choice and save independently', async () => {
		const { page } = browserTests;
		await page.goto('/automations.html?chat=1');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const first = { model: { provider: 'fixture', model: 'one' }, displayName: 'First model', longContext: null };
		const second = { model: { provider: 'fixture', model: 'two' }, displayName: 'Second model', longContext: null };
		await page.evaluate(async ({ first, second }) => {
			window.ashAutomations.setLocalModels([first, second]);
			window.ashAutomations.rememberChatModel(first.model);
			await window.ashAutomations.setChatDefault('fixture/two');
			window.ashAutomations.newChatTask();
		}, { first, second });
		const dialog = page.getByRole('dialog');
		const model = dialog.locator('.ash-chat-input-model-action');
		await expect(model).toHaveText(second.displayName);
		await model.click();
		await expect(page.getByRole('menuitemradio', { name: second.displayName })).toBeChecked();
		await page.keyboard.press('Escape');
		await page.evaluate(async ({ first, second }) => {
			await window.ashAutomations.setChatDefault('');
			window.ashAutomations.setLocalModels([second, first]);
		}, { first, second });
		await expect(model).toHaveText(second.displayName);
		await dialog.getByLabel('Title', { exact: true }).fill('Report');
		await dialog.getByLabel('Instructions').fill('Prepare report');
		await dialog.getByRole('button', { name: 'Create' }).click();
		await expect(dialog).toHaveCount(0);
		expect(await page.evaluate(() => window.ashAutomations.saved.at(-1)?.model)).toEqual(second.model);

		await page.evaluate(() => window.ashAutomations.editChatTask());
		await expect(model).toHaveText(second.displayName);
		await model.click();
		await expect(page.getByRole('menuitemradio', { name: 'None' })).toHaveCount(0);
		const search = page.getByRole('searchbox', { name: 'Search models' });
		await search.fill('first');
		await search.press('Enter');
		await expect(model).toHaveText(first.displayName);
		await dialog.getByRole('button', { name: 'Save', exact: true }).click();
		await expect(dialog).toHaveCount(0);
		await page.evaluate(() => window.ashAutomations.editChatTask());
		await expect(model).toHaveText(first.displayName);
		await dialog.getByRole('button', { name: 'Cancel' }).click();
		await expect(dialog).toHaveCount(0);

		await page.evaluate(() => window.ashAutomations.newChatTask());
		await expect(model).toHaveText(first.displayName);
		await dialog.getByRole('button', { name: 'Cancel' }).click();
		await expect(dialog).toHaveCount(0);

		await page.evaluate(async () => {
			await window.ashAutomations.setChatDefault('auto');
			window.ashAutomations.newChatTask();
		});
		await expect(model).toHaveText(second.displayName);
		await dialog.getByRole('button', { name: 'Cancel' }).click();
		await expect(dialog).toHaveCount(0);

		await page.evaluate(() => {
			window.ashAutomations.setLocalModels([]);
			window.ashAutomations.newChatTask();
		});
		await expect(model).toHaveText('Select model');
		await expect(model).toBeDisabled();
		await dialog.getByLabel('Title', { exact: true }).fill('Empty catalog');
		await dialog.getByLabel('Instructions').fill('Needs a model');
		await dialog.getByRole('button', { name: 'Create' }).click();
		await expect(dialog).toBeVisible();
		await expect(dialog.getByRole('status', { name: 'Save status' })).toHaveText('Select a model.');
		await dialog.getByRole('button', { name: 'Cancel' }).click();
		await page.getByRole('button', { name: 'Discard', exact: true }).click();
		await expect(dialog).toHaveCount(0);
	});

	test('Scheduled Chat places project and model below the prompt and keeps the schedule on one line', async function () {
		const { page } = browserTests;
		await page.goto('/automations.html?chat=1');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.evaluate(() => window.ashAutomations.newChatTask());
		const dialog = page.getByRole('dialog');
		await expect(dialog.getByText(/Where to run|Time zone|Enabled|Upcoming runs/)).toHaveCount(0);
		await expect(dialog.getByLabel('Directory')).toHaveCount(0);
		const frequency = dialog.getByRole('combobox', { name: 'Schedule' });
		const time = dialog.getByLabel('Time', { exact: true });
		const center = async (element: typeof time) => element.evaluate(node => {
			const rect = node.getBoundingClientRect();
			return rect.y + rect.height / 2;
		});
		expect(Math.abs(await center(frequency) - await center(time))).toBeLessThan(2);
		const instructions = dialog.getByLabel('Instructions');
		const project = dialog.getByRole('combobox', { name: 'Project' });
		const model = dialog.locator('.ash-chat-input-model-action');
		await instructions.focus();
		await expect(dialog.locator('.ash-input-box-instructions')).toHaveCSS('outline-style', 'solid');
		const promptBottom = await instructions.evaluate(node => node.getBoundingClientRect().bottom);
		expect(await project.evaluate(node => node.getBoundingClientRect().top)).toBeGreaterThan(promptBottom);
		expect(Math.abs(await center(project) - await center(model))).toBeLessThan(2);
		expect(await center(model)).toBeLessThan(await center(frequency));
		await dialog.screenshot({ path: browserTests.info.outputPath('scheduled-chat.png') });
		await dialog.getByLabel('Title', { exact: true }).fill('Morning check');
		await instructions.fill('Summarize changes');
		await instructions.press('Tab');
		await expect(project).toBeFocused();
		await project.press('Enter');
		const list = page.locator('.ash-select-box-list');
		await expect(list).not.toContainText('Archived project');
		const rowMetrics = (row: typeof project) => row.evaluate(node => {
			const style = getComputedStyle(node);
			const check = node.querySelector('[data-ash-icon-id="check-large"]')!;
			const checkStyle = getComputedStyle(check);
			return [style.height, style.paddingInline, style.borderRadius, checkStyle.width, checkStyle.color,
			node.getBoundingClientRect().right - check.getBoundingClientRect().right];
		});
		const selected = list.getByRole('option', { selected: true });
		const selectRow = await rowMetrics(selected);
		await page.screenshot({ path: browserTests.info.outputPath('scheduled-project-picker.png') });
		const popup = page.locator('.ash-context-view').filter({ has: list });
		await expect(list).toHaveCSS('padding', '6px');
		const bounds = (await popup.boundingBox())!;
		const trigger = (await project.boundingBox())!;
		expect(bounds.y - trigger.y - trigger.height).toBeCloseTo(2, 0);
		// The light theme draws the popup outline with a shadow outside the list.
		expect((await selected.boundingBox())!.y - (await list.boundingBox())!.y).toBe(6);
		await list.getByText('Briefings', { exact: true }).click();
		await expect(model).toHaveText('Review model');
		const none = page.getByRole('menuitemradio', { name: 'None' });
		await model.press('Enter');
		const search = page.getByRole('searchbox', { name: 'Search models' });
		await expect(search).toBeFocused();
		const review = page.getByRole('menuitemradio', { name: 'Review model' });
		await expect(page.getByRole('menuitemradio')).toHaveCount(1);
		await expect(none).toHaveCount(0);
		await expect(review).toBeChecked();
		await page.screenshot({ path: browserTests.info.outputPath('scheduled-model-picker.png') });
		await search.fill('review');
		await review.click();
		await expect(model).toContainText('Review model');
		await expect(model).toHaveCSS('text-decoration-line', 'none');
		await expect(dialog.getByRole('button', { name: 'Clear model selection' })).toHaveCount(0);
		await dialog.getByRole('button', { name: 'Create' }).click();
		await expect(dialog).toHaveCount(0);
		const timezone = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
		expect(await page.evaluate(() => window.ashAutomations.saved)).toEqual([expect.objectContaining({
			projectId: 'brief', model: { provider: 'fixture', model: 'review' }, session: { type: 'newChat' }, directory: '',
			schedule: { type: 'weekly', weekdays: [1, 2, 3, 4, 5, 6, 7], timezone, hour: 9, minute: 0 },
		})]);
		await page.evaluate(() => window.ashAutomations.editChatTask());
		await expect(project).toContainText('Briefings');
		await expect(model).toContainText('Review model');
		await model.click();
		await expect(review).toBeChecked();
		await expect(none).toHaveCount(0);
		await expect(model).toHaveCSS('text-decoration-line', 'none');
		// Menus offset the trailing glyph by 4px to compensate for its side bearings.
		const menuRow = await rowMetrics(review);
		expect(selectRow.at(-1)).toBe(10);
		expect(menuRow).toEqual([...selectRow.slice(0, -1), 6]);
		await expect(page.getByRole('slider')).toHaveCount(0);
		await page.keyboard.press('Escape');
		await expect(model).toBeFocused();
		await project.click();
		await list.getByText('No project', { exact: true }).click();
		await dialog.getByRole('button', { name: 'Save', exact: true }).click();
		await expect(dialog).toHaveCount(0);
		expect(await page.evaluate(() => window.ashAutomations.saved.at(-1))).toMatchObject({
			model: { provider: 'fixture', model: 'review' },
		});
		expect(await page.evaluate(() => window.ashAutomations.saved.at(-1)?.projectId)).toBeUndefined();
	});

	for (const theme of ['light', 'hcDark'] as const) {
		test(`Scheduled model picker fits long local catalogs and searches hidden models (${theme})`, async () => {
			const { page } = browserTests;
			await page.goto(`/automations.html?chat=1&hiddenModels=1&locale=zh-CN&theme=${theme}`);
			await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
			await page.evaluate(() => {
				const entry = (provider: string, model: string, displayName: string) => ({ model: { provider, model }, displayName, longContext: null });
				window.ashAutomations.setLocalModels([
					{ ...entry('kimi-desktop', 'k2.8', 'K2.8 Preview'), discovered: false },
					entry('kimi-desktop', 'k3', 'K3'),
					entry('kimi-desktop', 'k3.1', 'K3.1 Pro'),
					...['5.6-Luna', '6-Luna', '6-Sol', '6.1-Sol'].map(name => entry('openai', name, 'GPT-' + name)),
					entry('team-a', 'one', 'Shared'),
					entry('team-b', 'two', 'Shared'),
					entry('custom', 'long', 'An unusually long model name that cannot fit on one line in this menu'),
					{ ...entry('openai', 'retired', 'Retiring'), retirement: {} },
					{ ...entry('other', 'audio', 'Audio only'), inputModalities: ['audio'] },
				]);
				window.ashAutomations.rememberChatModel({ provider: 'kimi-desktop', model: 'k2.8' });
				window.ashAutomations.newChatTask();
			});
			const trigger = page.locator('.ash-chat-input-model-action');
			await trigger.click();
			const menu = page.getByRole('menu', { name: '模型' });
			const search = page.getByRole('searchbox', { name: '搜索模型' });
			const rows = menu.getByRole('menuitemradio');
			await expect(search).toBeFocused();
			await expect(trigger).toHaveCSS('text-decoration-line', 'none');
			const viewport = page.locator('.ash-scrollbar-viewport').filter({ has: menu });
			const scrollbar = page.locator('.ash-chat-slider-model-drawer').getByRole('scrollbar');
			await viewport.hover();
			await expect(scrollbar).toHaveCSS('opacity', '1');
			await page.screenshot({ path: browserTests.info.outputPath('scheduled-model-catalog.png') });
			const checkLayout = async () => {
				const dimensions = await viewport.evaluate(element => {
					const check = element.querySelector('[aria-checked="true"] [data-ash-icon-id="check-large"]')!.getBoundingClientRect();
					return {
						overflow: element.scrollWidth - element.clientWidth,
						scrolls: element.scrollHeight > element.clientHeight,
						checkFits: check.width > 0 && check.right <= element.getBoundingClientRect().left + element.clientWidth,
					};
				});
				expect(dimensions).toEqual({ overflow: 0, scrolls: true, checkFits: true });
			};
			await expect(rows).toHaveCount(10);
			await expect(rows.first()).toHaveAccessibleName('K2.8 Preview');
			await expect(rows.first()).toBeChecked();
			await expect(rows.nth(7)).toBeInViewport({ ratio: 1 });
			await expect(rows.nth(8)).not.toBeInViewport({ ratio: 1 });
			await expect(rows.first()).toHaveAccessibleDescription(/kimi-desktop/);
			await expect(rows.nth(3)).toHaveAccessibleName('GPT-5.6-Luna');
			await expect(rows.nth(3).locator('[data-ash-icon-id="openai"]')).toBeVisible();
			await expect(rows.nth(7)).toHaveAccessibleName('Shared team-a');
			await expect(rows.nth(8)).toHaveAccessibleName('Shared team-b');
			await page.mouse.wheel(0, 250);
			await expect(rows.last()).toBeInViewport({ ratio: 1 });
			await expect(rows.first()).not.toBeInViewport();
			await expect(search).toBeInViewport({ ratio: 1 });
			await search.press('ArrowDown');
			await expect(rows.first()).toBeFocused();
			await page.keyboard.press('ArrowDown');
			await page.keyboard.press('Enter');
			await expect(trigger).toHaveText('K3');
			await trigger.click();
			await expect(rows.nth(1)).toBeChecked();
			await checkLayout();
			await viewport.hover();
			await expect(scrollbar).toHaveCSS('opacity', '1');
			await page.screenshot({ path: browserTests.info.outputPath('scheduled-model-selected.png') });
			await search.press('Enter');
			await expect(trigger).toHaveText('K3');
			await trigger.click();
			await page.setViewportSize({ width: 320, height: 600 });
			await checkLayout();
			await search.fill('custom long');
			await search.press('Enter');
			await expect(trigger).toContainText('An unusually long model name');
			const project = page.getByRole('combobox', { name: '项目' }).locator('.ash-dropdown-label');
			expect(await project.evaluate(node => node.clientWidth > 0 && node.scrollWidth <= node.clientWidth)).toBe(true);
			await expect(trigger.locator('.ash-chat-input-picker-label').first()).toHaveCSS('text-overflow', 'ellipsis');
			await trigger.press('Enter');
			await expect(rows.last()).toBeChecked();
			await expect(rows.last()).toBeInViewport({ ratio: 1 });
			await checkLayout();
			await page.screenshot({ path: browserTests.info.outputPath('scheduled-model-narrow.png') });
			await search.fill('kimi-desktop k2.8');
			await expect(rows).toHaveCount(1);
			await expect(scrollbar).toBeHidden();
			await search.press('ArrowDown');
			await expect(rows.first()).toBeFocused();
			await page.keyboard.press('Enter');
			await expect(trigger).toHaveText('K2.8 Preview');
			await expect(trigger).toBeFocused();
			await trigger.press('Enter');
			await expect(rows.first()).toBeChecked();
			await search.fill('team-b');
			await expect(rows).toHaveCount(1);
			await page.evaluate(() => window.ashAutomations.setLocalModels([{ model: { provider: 'team-a', model: 'one' }, displayName: 'Shared', longContext: null }]));
			await expect(search).toHaveValue('team-b');
			await expect(page.getByText('没有匹配的模型')).toBeVisible();
			await search.press('Escape');
			await expect(trigger).toBeFocused();
			await expect(trigger).toHaveText('k2.8');
		});
	}

	test('Scheduled Chat keeps the effort slider below the list and saves only the task override', async () => {
		const { page } = browserTests;
		await page.goto('/automations.html?chat=1&locale=zh-CN');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.evaluate(() => {
			const model = { provider: 'openai', model: 'luna' };
			window.ashAutomations.setLocalModels([{
				model, displayName: 'GPT-6-Luna', longContext: null, defaultReasoningEffort: 'medium',
				supportedReasoningEfforts: [{ effort: 'low' }, { effort: 'medium' }, { effort: 'high' }],
			}, ...Array.from({ length: 10 }, (_, i) => ({
				model: { provider: 'openai', model: 'other-' + i }, displayName: 'Other ' + i, longContext: null,
			}))]);
			window.ashAutomations.rememberChatModel(model);
			window.ashAutomations.newChatTask();
		});
		const dialog = page.locator('.ash-automation-dialog');
		const trigger = dialog.locator('.ash-chat-input-model-action');
		const slider = page.getByRole('slider', { name: '推理强度' });
		await expect(trigger).toHaveAccessibleName('GPT-6-Luna 中');
		await expect(trigger.locator('.ash-chat-input-picker-label')).toHaveText(['GPT-6-Luna', '中']);
		const chevron = trigger.locator('[data-ash-icon-id="chevron-down-compact"]');
		await expect(chevron).toBeVisible();
		await expect(chevron).toHaveCSS('font-size', '12px');
		await dialog.getByLabel('标题', { exact: true }).fill('周报');
		await dialog.getByLabel('指令').fill('整理本周进展');
		await trigger.click();
		await expect(slider).toHaveAttribute('aria-valuetext', '中');
		const viewport = page.locator('.ash-chat-slider-model-drawer .ash-scrollbar-viewport');
		const bounds = (await slider.boundingBox())!;
		const list = (await viewport.boundingBox())!;
		expect(bounds.y).toBeGreaterThan(list.y + list.height);
		await page.screenshot({ path: browserTests.info.outputPath('scheduled-effort.png') });
		await viewport.hover();
		await page.mouse.wheel(0, 260);
		await expect(page.getByRole('menuitemradio', { name: 'Other 9' })).toBeInViewport();
		expect(await slider.boundingBox()).toEqual(bounds);
		await slider.press('ArrowRight');
		await expect(slider).toHaveAttribute('aria-valuetext', '高');
		await expect(trigger).toHaveAccessibleName('GPT-6-Luna 高');
		await slider.press('Escape');
		await expect(trigger).toBeFocused();
		await dialog.getByRole('button', { name: '创建', exact: true }).click();
		await expect(dialog).toHaveCount(0);
		expect(await page.evaluate(() => window.ashAutomations.saved.at(-1))).toMatchObject({
			model: { provider: 'openai', model: 'luna' }, reasoningEffort: 'high',
		});

		await page.evaluate(() => window.ashAutomations.editChatTask());
		await expect(trigger).toHaveAccessibleName('GPT-6-Luna 高');
		await trigger.click();
		await expect(slider).toHaveAttribute('aria-valuetext', '高');
		await slider.click({ position: { x: 10, y: 10 } });
		await expect(trigger).toHaveAccessibleName('GPT-6-Luna 低');
		await page.keyboard.press('Escape');
		await dialog.getByRole('button', { name: '取消', exact: true }).click();
		await page.getByRole('button', { name: '放弃更改', exact: true }).click();
		await expect(dialog).toHaveCount(0);
		await page.evaluate(() => window.ashAutomations.editChatTask());
		await expect(trigger).toHaveAccessibleName('GPT-6-Luna 高');
		await trigger.click();
		await slider.press('ArrowLeft');
		await slider.press('ArrowLeft');
		await expect(trigger).toHaveAccessibleName('GPT-6-Luna 低');
		await slider.press('Escape');
		await dialog.getByRole('button', { name: '保存', exact: true }).click();
		await expect(dialog).toHaveCount(0);
		expect(await page.evaluate(() => window.ashAutomations.saved.at(-1)?.reasoningEffort)).toBe('low');
		await page.evaluate(() => window.ashAutomations.editChatTask());
		await expect(trigger).toHaveAccessibleName('GPT-6-Luna 低');
		await trigger.click();
		await expect(page.getByRole('menuitemradio', { name: '不指定' })).toHaveCount(0);
		await page.getByRole('menuitemradio', { name: 'Other 0' }).click();
		await expect(chevron).toBeVisible();
		await trigger.click();
		await expect(slider).toHaveCount(0);
		await page.keyboard.press('Escape');
		await dialog.getByRole('button', { name: '保存', exact: true }).click();
		await expect(dialog).toHaveCount(0);
		const switched = await page.evaluate(() => window.ashAutomations.saved.at(-1));
		expect(switched?.model).toEqual({ provider: 'openai', model: 'other-0' });
		expect(switched).not.toHaveProperty('reasoningEffort');
		await page.evaluate(() => window.ashAutomations.newChatTask());
		await expect(trigger).toHaveAccessibleName('GPT-6-Luna 中');
	});

	test('Scheduled effort follows live model capabilities without changing the connection override', async () => {
		const { page } = browserTests;
		await page.goto('/automations.html?chat=1&theme=dark');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const entry = {
			model: { provider: 'fixture', model: 'review' }, displayName: 'Review', longContext: null,
			source: { providerId: 'openai', connectionId: 'fixture', metadata: 'builtinCurated' as const },
			supportedReasoningEfforts: [{ effort: 'low' as const }, { effort: 'high' as const }],
		};
		await page.evaluate(model => {
			window.ashAutomations.setLocalModels([model]);
			window.ashAutomations.rememberChatModel(model.model);
			window.ashAutomations.newChatTask();
		}, entry);
		const trigger = page.locator('.ash-chat-input-model-action');
		await expect(trigger).toHaveAccessibleName('Review Model default');
		await trigger.click();
		const slider = page.getByRole('slider', { name: 'Effort' });
		await expect(slider).toHaveAttribute('aria-valuetext', 'Model default');
		await slider.press('ArrowRight');
		await expect(trigger).toHaveAccessibleName('Review Low');
		await page.evaluate(model => window.ashAutomations.setLocalModels([{ ...model, reasoningEffortOverride: 'high' }]), entry);
		await expect(slider).toHaveCount(0);
		await expect(page.getByRole('searchbox', { name: 'Search models' })).toBeFocused();
		await expect(trigger).toHaveText('Review');
		await page.evaluate(model => window.ashAutomations.setLocalModels([model]), entry);
		await expect(slider).toHaveAttribute('aria-valuetext', 'Low');
		await expect(trigger).toHaveAccessibleName('Review Low');
	});

	test('Scheduled Code switches effort levels with the model and keeps an explicit none distinct from no model', async () => {
		const { page } = browserTests;
		await page.goto('/automations.html?chat=1&theme=hcDark');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.evaluate(() => {
			window.ashAutomations.rememberCodeModel(null);
			window.ashAutomations.setLocalModels([
				{
					model: { provider: 'fixture', model: 'one' }, displayName: 'First', longContext: null,
					supportedReasoningEfforts: [{ effort: 'low' }, { effort: 'high' }], defaultReasoningEffort: 'low'
				},
				{
					model: { provider: 'fixture', model: 'two' }, displayName: 'Second', longContext: null,
					supportedReasoningEfforts: [{ effort: 'none' }, { effort: 'medium' }, { effort: 'high' }], defaultReasoningEffort: 'medium'
				},
				{
					model: { provider: 'fixture', model: 'fixed' }, displayName: 'Fixed', longContext: null,
					supportedReasoningEfforts: [{ effort: 'high' }]
				},
			]);
		});
		await page.getByRole('button', { name: 'New task', exact: true }).click();
		await page.getByRole('menuitem', { name: 'Set up manually' }).click();
		const dialog = page.locator('.ash-automation-dialog');
		const trigger = dialog.locator('.ash-chat-input-model-action');
		await dialog.getByLabel('Title', { exact: true }).fill('Review');
		await dialog.getByLabel('Instructions').fill('Review the changes');
		await trigger.click();
		await page.getByRole('menuitemradio', { name: 'Fixed' }).click();
		await expect(trigger).toHaveText('Fixed');
		await trigger.click();
		const slider = page.getByRole('slider', { name: 'Effort' });
		await expect(slider).toHaveCount(0);
		await page.getByRole('menuitemradio', { name: 'First' }).click();
		await expect(slider).toBeFocused();
		await slider.press('ArrowRight');
		await expect(trigger).toHaveAccessibleName('First High');
		await page.getByRole('menuitemradio', { name: 'Second' }).click();
		await expect(slider).toHaveAttribute('aria-valuetext', 'Medium');
		await slider.press('ArrowLeft');
		await expect(trigger).toHaveAccessibleName('Second None');
		await expect(page.getByRole('menuitemradio', { name: 'None' })).toHaveCount(0);
		await page.setViewportSize({ width: 320, height: 600 });
		await expect(slider).toBeInViewport({ ratio: 1 });
		await page.screenshot({ path: browserTests.info.outputPath('scheduled-effort-narrow.png') });
		await page.keyboard.press('Escape');
		await dialog.getByRole('button', { name: 'Create', exact: true }).click();
		await expect(dialog).toHaveCount(0);
		expect(await page.evaluate(() => window.ashAutomations.saved.at(-1))).toMatchObject({
			model: { provider: 'fixture', model: 'two' }, reasoningEffort: 'none',
		});
	});

	test('New Code tasks follow workspace, profile and last model preferences until manually changed', async () => {
		const { page } = browserTests;
		await page.goto('/automations.html?chat=1');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const root = URI.file('/project').fsPath;
		const workspace = codeConversationWorkspaceKey({ type: 'local', root })!;
		const entries = ['Backend', 'Last', 'Profile', 'Project'].map(model => ({
			model: { provider: 'fixture', model }, displayName: model, longContext: null,
		}));
		await page.evaluate(async ({ workspace, entries }) => {
			const [, last, profile, project] = entries.map(entry => entry.model);
			window.ashAutomations.setLocalModels(entries);
			window.ashAutomations.rememberCodeModel(last);
			await window.ashAutomations.setCodeDefaults({ profile: { model: profile }, workspaces: { [workspace]: { model: project } } });
		}, { workspace, entries });
		const open = async () => {
			await page.getByRole('button', { name: 'New task', exact: true }).click();
			await page.getByRole('menuitem', { name: 'Set up manually' }).click();
		};
		await open();
		const dialog = page.getByRole('dialog', { name: 'New task' });
		const trigger = dialog.locator('.ash-chat-input-model-action');
		await expect(dialog.getByLabel('Directory')).toHaveCount(0);
		await expect(dialog.getByRole('combobox', { name: 'Session', exact: true })).toHaveCount(0);
		const project = dialog.getByRole('combobox', { name: 'Project' });
		const selectProject = async (label: string) => {
			await project.click();
			await page.locator('.ash-select-box-list').getByText(label, { exact: true }).click();
		};
		await expect(project).toHaveText('No project');
		await expect(trigger).toHaveText('Profile');
		await selectProject('Briefings');
		await expect(trigger).toHaveText('Project');
		await trigger.click();
		await page.getByRole('menuitemradio', { name: 'Backend' }).click();
		await selectProject('No project');
		await expect(trigger).toHaveText('Backend');
		await page.evaluate(() => window.ashAutomations.setLocalModels(undefined));
		await expect(dialog.getByRole('status', { name: 'Save status' })).toHaveText('Could not load Model.');
		await expect(trigger).toBeDisabled();
		await page.evaluate(items => window.ashAutomations.setLocalModels(items), entries);
		await expect(trigger).toBeEnabled();
		await selectProject('Briefings');
		await expect(trigger).toHaveText('Backend');
		await dialog.getByLabel('Title', { exact: true }).fill('Review');
		await dialog.getByLabel('Instructions').fill('Review changes');
		await dialog.getByRole('button', { name: 'Create' }).click();
		await expect(dialog).toHaveCount(0);
		expect(await page.evaluate(() => window.ashAutomations.saved.at(-1))).toMatchObject({
			model: entries[0]!.model, projectId: 'brief', directory: root, session: { type: 'new' },
		});
		await page.evaluate(() => window.ashAutomations.setCodeDefaults({ workspaces: {} }));
		await open();
		await expect(trigger).toHaveText('Last');
		await dialog.getByLabel('Title', { exact: true }).fill('Independent task');
		await dialog.getByLabel('Instructions').fill('Summarize');
		await dialog.getByRole('button', { name: 'Create' }).click();
		await expect(dialog).toHaveCount(0);
		const independent = await page.evaluate(() => window.ashAutomations.saved.at(-1));
		expect(independent).toMatchObject({ directory: '', session: { type: 'new' } });
		expect(independent?.projectId).toBeUndefined();
		await page.evaluate(() => window.ashAutomations.rememberCodeModel(null));
		await open();
		await expect(trigger).toHaveText('Backend');
		await dialog.getByRole('button', { name: 'Cancel' }).click();
		await expect(dialog).toHaveCount(0);
	});

	test('Scheduled Code retains its selected model when the local catalog fails or retires the model', async () => {
		const { page } = browserTests;
		await page.goto('/automations.html?chat=1&theme=dark');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.evaluate(() => window.ashAutomations.rememberCodeModel(null));
		await page.getByRole('button', { name: 'New task', exact: true }).click();
		await page.getByRole('menuitem', { name: 'Set up manually' }).click();
		const dialog = page.getByRole('dialog', { name: 'New task' });
		await dialog.getByLabel('Title', { exact: true }).fill('Scheduled review');
		await dialog.getByLabel('Instructions').fill('Review changes');
		const trigger = dialog.locator('.ash-chat-input-model-action');
		await expect(trigger).toHaveText('Review model');
		await page.evaluate(() => window.ashAutomations.setLocalModels(undefined));
		const status = dialog.getByRole('status', { name: 'Save status' });
		await expect(status).toHaveText('Could not load Model.');
		await expect(trigger).toHaveText('review');
		await expect(trigger).toBeDisabled();
		await page.evaluate(() => window.ashAutomations.setLocalModels([{
			model: { provider: 'fixture', model: 'review' }, displayName: 'Review model', longContext: null, retirement: {},
		}]));
		await expect(status).toBeHidden();
		await expect(trigger).toHaveText('Review model');
		await expect(trigger).toBeDisabled();
		await dialog.getByRole('button', { name: 'Create' }).click();
		await expect(dialog).toHaveCount(0);
		expect(await page.evaluate(() => window.ashAutomations.saved.at(-1))).toMatchObject({
			session: { type: 'new' }, model: { provider: 'fixture', model: 'review' },
		});
	});

	test('Weekly schedules keep the day buttons in line and save only selected days', async function () {
		const { page } = browserTests;
		await page.goto('/automations.html?chat=1&locale=zh-CN&theme=dark');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.evaluate(() => window.ashAutomations.newChatTask());
		const dialog = page.getByRole('dialog');
		await dialog.getByLabel('标题', { exact: true }).fill('周报');
		await dialog.getByLabel('指令').fill('总结项目进展');
		await dialog.getByRole('combobox', { name: '计划' }).click();
		await page.locator('.ash-select-box-list').getByText('每周').click();
		await dialog.getByLabel('时间', { exact: true }).fill('17:15');
		const days = dialog.getByRole('checkbox');
		await expect(days).toHaveCount(7);
		await dialog.getByLabel('周一').uncheck();
		await dialog.getByLabel('周日').check();
		const row = dialog.locator('.ash-automation-timing');
		expect(await row.evaluate(node => node.scrollWidth <= node.clientWidth && node.clientHeight < 48)).toBe(true);
		await dialog.screenshot({ path: browserTests.info.outputPath('scheduled-weekly-zh.png') });
		await dialog.getByRole('button', { name: '创建' }).click();
		await expect(dialog).toHaveCount(0);
		expect(await page.evaluate(() => window.ashAutomations.saved[0]?.schedule)).toMatchObject({ weekdays: [2, 3, 4, 5, 7], hour: 17, minute: 15 });
	});

	test('Duplicates retain the saved time zone and start disabled without extra form controls', async function () {
		const { page } = browserTests;
		await page.goto('/automations.html?catalogue=1&chat=1');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.evaluate(() => window.ashAutomations.rememberCodeModel({ provider: 'fixture', model: 'review' }));
		await page.getByRole('article', { name: 'Daily briefing' }).getByRole('button', { name: /more actions/i }).click();
		await page.getByRole('menuitem', { name: 'Duplicate', exact: true }).click();
		const dialog = page.getByRole('dialog');
		await expect(dialog.getByLabel('Title', { exact: true })).toHaveValue('Daily briefing copy');
		await expect(dialog.getByLabel('Description', { exact: true })).toHaveValue('A morning overview of the team’s priorities.');
		await expect(dialog.locator('.ash-chat-input-model-action')).toHaveText('Review model');
		await expect(dialog.getByLabel('Time', { exact: true })).toHaveValue('09:00');
		await expect(dialog.getByLabel('Enabled', { exact: true })).toHaveCount(0);
		await expect(dialog.locator('.ash-automation-schedule-preview')).toHaveCount(0);
		await dialog.getByRole('button', { name: 'Create', exact: true }).click();
		await expect(dialog).toHaveCount(0);
		expect(await page.evaluate(() => window.ashAutomations.saved[0]?.schedule)).toMatchObject({ timezone: 'America/Los_Angeles' });
		const copy = page.getByRole('article', { name: 'Daily briefing copy' });
		await expect(copy).toHaveAttribute('aria-description', 'Disabled');
		await expect(copy.locator('.ash-automation-model')).toHaveText('Review model');
		const localZone = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
		await expect(copy.getByText(localZone === 'America/Los_Angeles' ? 'Weekdays · 09:00' : 'Weekdays · 09:00 (America/Los_Angeles)', { exact: true })).toBeVisible();
	});

	test('Scheduled tasks alert only for input by default and Never suppresses every notification', async function () {
		const { page } = browserTests;
		await page.goto('/automations.html');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.evaluate(() => window.ashAutomations.finish());
		await page.evaluate(() => window.ashAutomations.failRun());
		expect(await page.evaluate(() => window.ashAutomations.notifications())).toEqual([]);
		await page.evaluate(() => window.ashAutomations.requestInput());
		await page.evaluate(() => window.ashAutomations.refresh());
		await expect.poll(() => page.evaluate(() => window.ashAutomations.notifications())).toEqual([
			{ message: 'Scheduled task Scheduled review: Confirm changes', closed: false },
		]);
		await page.evaluate(() => window.ashAutomations.setRunNotifications('off'));
		await page.evaluate(() => window.ashAutomations.finish());
		await page.evaluate(() => window.ashAutomations.failRun());
		await page.evaluate(() => window.ashAutomations.requestInput());
		expect(await page.evaluate(() => window.ashAutomations.notifications())).toEqual([
			{ message: 'Scheduled task Scheduled review: Confirm changes', closed: true },
		]);
	});

	test('Automation notifications ignore initial history, deduplicate changes and open their result without Chat', async function () {
		const { page } = browserTests;

		await page.goto('/automations.html');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		expect(await page.evaluate(() => window.ashAutomations.notifications())).toEqual([]);
		await page.evaluate(() => window.ashAutomations.setRunNotifications('always'));
		await page.evaluate(() => window.ashAutomations.finish());
		await expect.poll(() => page.evaluate(() => window.ashAutomations.notifications())).toEqual([
			{ message: 'Scheduled task Scheduled review: Completed', closed: false },
		]);
		await expect(page.getByLabel('Scheduled task notifications')).toHaveCount(0);
		await page.evaluate(() => window.ashAutomations.failRun());
		await expect.poll(() => page.evaluate(() => window.ashAutomations.notifications())).toEqual([
			{ message: 'Scheduled task Scheduled review: Completed', closed: true },
			{ message: 'Scheduled task Scheduled review: Could not create session', closed: false },
		]);
		await page.evaluate(() => window.ashAutomations.refresh());
		expect(await page.evaluate(() => window.ashAutomations.notifications().length)).toBe(2);
		await page.evaluate(() => window.ashAutomations.openDraft());
		await page.evaluate(() => window.ashAutomations.openNotification());
		const details = page.getByRole('region', { name: 'Scheduled task details' });
		await expect(details.getByRole('heading', { name: 'Scheduled review', exact: true })).toBeVisible();
		await expect(details).toContainText('Could not create session');
		expect(await page.evaluate(() => window.ashAutomations.opened)).toEqual([]);
		await page.evaluate(() => window.ashAutomations.back());
		await expect(details).toBeHidden();
		await page.evaluate(() => window.ashAutomations.forward());
		await expect(details.getByRole('heading', { name: 'Scheduled review', exact: true })).toBeVisible();
		await expect(details).toContainText('Could not create session');
		await page.evaluate(() => window.ashAutomations.requestInput());
		await expect.poll(() => page.evaluate(() => window.ashAutomations.notifications().at(-1))).toEqual(
			{ message: 'Scheduled task Scheduled review: Confirm changes', closed: false });
	});

	test('Connections settings uses the window input dialog for SSH creation and editing', async function () {
		const { page } = browserTests;
		await page.goto('/automations.html?hosts=1&locale=en&theme=dark');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.evaluate(() => { void window.ashAutomations.manageHosts(); });
		const add = page.getByRole('button', { name: 'Add SSH Connection' });
		await add.press('Enter');
		const dialog = page.getByRole('dialog', { name: 'New SSH Connection' });
		const name = dialog.getByRole('textbox', { name: 'Connection name' });
		await expect(name).toBeFocused();
		await name.fill('build-c');
		await dialog.getByRole('textbox', { name: 'OpenSSH host alias' }).fill('server-c');
		const workspace = dialog.getByRole('textbox', { name: 'Absolute workspace path' });
		await workspace.fill('relative');
		await workspace.press('Enter');
		await expect(dialog).toHaveAccessibleDescription(/Could not save the SSH connection/);
		await expect(name).toHaveValue('build-c');
		await expect(workspace).toHaveValue('relative');
		await page.keyboard.press('Escape');
		await expect(add).toBeFocused();
		const edit = page.getByRole('button', { name: 'Edit connection build-a' });
		await edit.press('Enter');
		const editing = page.getByRole('dialog', { name: 'Edit SSH Connection' });
		await expect(editing.getByRole('textbox', { name: 'OpenSSH host alias' })).toHaveValue('server-a');
		await editing.getByRole('button', { name: 'Cancel' }).click();
		await expect(edit).toBeFocused();
	});

	for (const [locale, theme] of [['en', 'hcLight'], ['zh-CN', 'dark']] as const) {
		test(`Agents connects two hosts with equal automation IDs and disconnects one through the keyboard (${locale}, ${theme})`, async function () {
			const { page } = browserTests;

			await page.goto(`/automations.html?hosts=1&locale=${locale}&theme=${theme}`);
			await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
			const chinese = locale === 'zh-CN';
			const hosts = page.getByRole('region', { name: chinese ? '连接' : 'Connections', exact: true });
			await page.getByRole('button', { name: chinese ? '新建任务' : 'New task', exact: true }).click();
			await page.getByRole('menuitem', { name: chinese ? '手动设置' : 'Set up manually' }).click();
			const initialForm = page.getByRole('dialog');
			// An unowned destination is unsafe even when only one Automation provider is available.
			const sessionLabel = chinese ? '会话' : 'Session';
			await initialForm.getByRole('combobox', { name: sessionLabel, exact: true }).click();
			const choices = page.locator('.ash-select-box-list');
			await expect(choices).toContainText('Local conversation');
			await expect(choices).not.toContainText('Unknown host conversation');
			await page.keyboard.press('Escape');
			await page.keyboard.press('Escape');
			await expect(initialForm).toHaveCount(0);
			await page.evaluate(() => { void window.ashAutomations.manageHosts(); });
			const connect = (name: string) => hosts.getByRole('button', { name: chinese ? `连接：${name}` : `Connect: ${name}`, exact: true });
			await expect(connect('build-a')).toBeVisible();
			await expect(connect('build-a')).toHaveAccessibleDescription(chinese ? '连接到此已保存的主机。' : 'Connect to this saved host.');
			await expect(hosts.getByText(chinese ? '主机离线' : 'Host offline', { exact: true })).toHaveCount(2);
			for (const name of ['build-a', 'build-b']) {
				await connect(name).press('Enter');
				const row = hosts.locator(`[data-settings-tree-item-id="sessions.connections.ssh.${name}"]`);
				await expect(row.getByText(chinese ? '已连接' : 'Connected', { exact: true })).toBeVisible();
				await expect.poll(() => page.evaluate(() => window.ashAutomations.connectedHosts())).toContain(name);
				await expect(page.getByRole('article', { name: `Shared review · ${name}`, exact: true })).toBeVisible();
				await expect(page.getByRole('article', { name: `Shared review · ${name}`, exact: true })).toContainText(name);
			}
			await hosts.locator('[tabindex="0"]').first().press('Escape');
			await expect(hosts).toHaveCount(0);
			await expect(page.getByRole('article', { name: 'Scheduled review · Local host', exact: true })).toBeVisible();
			const accessible = await page.evaluate(() => window.ashAutomations.help());
			expect(accessible.help).toContain(chinese ? '切换宿主' : 'Changing hosts');
			expect(accessible.view).toContain('Shared review · build-b');
			await page.getByRole('button', { name: chinese ? '新建任务' : 'New task', exact: true }).click();
			await page.getByRole('menuitem', { name: chinese ? '手动设置' : 'Set up manually' }).click();
			const form = page.getByRole('dialog');
			const provider = form.getByRole('combobox', { name: chinese ? '运行于' : 'Run on', exact: true });
			const directory = form.getByLabel(chinese ? '执行目录' : 'Directory', { exact: true });
			const conversation = form.getByRole('combobox', { name: sessionLabel, exact: true });
			await conversation.click();
			await choices.getByText('Local conversation').click();
			await provider.click();
			await choices.getByText('build-b').click();
			await expect(directory).toHaveValue('');
			await expect(conversation).toHaveText(chinese ? '每次运行新建会话' : 'New session for each run');
			await conversation.click();
			await expect(choices.locator('.ash-select-box-option')).toHaveCount(1);
			await page.keyboard.press('Escape');
			await page.keyboard.press('Escape');
			await page.getByRole('button', { name: chinese ? '放弃更改' : 'Discard', exact: true }).click();
			await expect(form).toHaveCount(0);
			await page.evaluate(() => { void window.ashAutomations.manageHosts(); });
			await hosts.getByRole('button', { name: chinese ? '断开连接：build-a' : 'Disconnect: build-a', exact: true }).press('Enter');
			await expect(page.getByRole('article', { name: 'Shared review · build-a', exact: true })).toHaveCount(0);
			await expect(page.getByRole('article', { name: 'Shared review · build-b', exact: true })).toBeVisible();
			expect(await page.evaluate(() => window.ashAutomations.hostChanges)).toEqual(['open:build-a', 'open:build-b', 'close:build-a']);
			await hosts.locator('[tabindex="0"]').first().press('Escape');
			await expect(hosts).toHaveCount(0);
			expect(await page.evaluate(() => window.ashAutomations.errors)).toEqual([]);
		});
	}
});
