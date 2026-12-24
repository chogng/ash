import assert from 'node:assert/strict';
import { test } from 'mocha';
import '../../contrib/artifactProjects/electron-browser/artifactProjects.contribution.js';
import '../../contrib/terminal/electron-browser/projectTasks.contribution.js';
import { ArtifactProjectService, IArtifactProjectService } from '../../contrib/artifactProjects/electron-browser/artifactProjectService.js';
import { CommandsRegistry, ICommandService } from '../../../platform/commands/common/commands.js';
import { ContextKeyService, IContextKeyService } from '../../../platform/contextkey/browser/contextKeyService.js';
import { URI } from '../../../base/common/uri.js';
import { mock } from 'node:test';
import { TaskQuickPick } from '../../../workbench/contrib/tasks/browser/taskQuickPick.js';
import { IQuickInputService } from '../../../platform/quickinput/common/quickInput.js';
import { IStorageService } from '../../../platform/storage/common/storage.js';
import { ITerminalService } from '../../../workbench/contrib/terminal/browser/terminal.js';
import { DeferredPromise } from '../../../base/common/async.js';
import { BrowserViewStorageScope, IBrowserViewService } from '../../../platform/browserView/common/browserView.js';
import { IBrowserViewWorkbenchService } from '../../../workbench/contrib/browserView/common/browserView.js';
import { ITaskService } from '../../../workbench/contrib/tasks/common/taskService.js';
import { INotificationService } from '../../../platform/notification/common/notification.js';
import { IWorkspaceContextService } from '../../../platform/workspace/common/workspace.js';
import { WorkspaceFolderCountContext } from '../../../workbench/common/contextkeys.js';
import { AgentWindowModeContext } from '../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { Emitter, Event } from '../../../base/common/event.js';
import { toDisposable } from '../../../base/common/lifecycle.js';
import { resetNlsResolver, setNlsMessages } from '../../../nls.js';
import { artifactProjectsChannel } from '../../../platform/artifactCatalog/common/artifactProjects.js';
import { InstantiationService } from '../../../platform/instantiation/common/instantiationService.js';
import { IMainProcessService } from '../../../platform/ipc/common/mainProcessService.js';
import { productLanguagePackCatalogs } from '../../../workbench/services/localization/common/localizationCatalogs.js';
import { createArtifactCatalogSources } from '../../contrib/artifact/browser/artifactWorkspaceRegistry.js';

test('Code links the active folder and Chat hands off to Code Tasks before opening a loopback preview', async () => {
	setNlsMessages('zh-CN', productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!.bundles);
	using locale = toDisposable(resetNlsResolver);
	using services = new InstantiationService();
	using context = new ContextKeyService();
	const mode = AgentWindowModeContext.bindTo(context);
	mode.set('chat');
	WorkspaceFolderCountContext.bindTo(context).set(1);
	const uri = URI.file('/workspace');
	const current = { id: 'workspace', folders: [{ id: 'folder', uri, name: 'workspace', index: 0 }] };
	const calls: string[] = [];
	services.registerInstance(IContextKeyService, context);
	services.registerInstance(IWorkspaceContextService, { getWorkspace: () => current, onDidChangeWorkspace: Event.None } as unknown as IWorkspaceContextService);
	services.registerInstance(INotificationService, { status: () => { }, error: assert.fail } as unknown as INotificationService);
	const id = '7309993f-5aef-4ce1-95b1-58c673117eee';
	services.registerInstance(IMainProcessService, {
		_serviceBrand: undefined, registerChannel: () => assert.fail(),
		getChannel: name => {
			assert.equal(name, artifactProjectsChannel);
			return {
				listen: () => Event.None, call: async <T>(method: string, value?: unknown) => {
					calls.push(method);
					if (method === 'link') {
						assert.equal(value, uri.fsPath);
						return true as T;
					}
					if (method === 'directory') {
						assert.equal(value, id);
						return uri.fsPath as T;
					}
					assert.equal(method, 'list');
					return (calls.includes('link') ? [{ id, title: 'demo', createdAt: 12, linked: true }] : []) as T;
				}
			};
		},
	});
	services.registerInstance(ICommandService, {
		executeCommand: async (command: string, value: unknown) => {
			if (command === 'sessions.artifacts.handoffToCode') {
				assert.equal((value as URI).fsPath, uri.fsPath);
				mode.set('code');
				return true;
			}
			return services.invokeFunction(CommandsRegistry.getCommand(command)!, value);
		}
	} as unknown as ICommandService);
	services.registerInstance(IArtifactProjectService, services.createInstance(ArtifactProjectService));
	const source = createArtifactCatalogSources(services).find(item => item.filterKind === 'project');
	assert.ok(source);
	await Promise.resolve();
	const link = (resource?: URI) => services.invokeFunction(CommandsRegistry.getCommand('sessions.artifacts.linkProject')!, resource);
	await link();
	mode.set('code');
	await link(URI.file('/unrelated'));
	assert.deepEqual(calls, ['list']);
	await link();
	assert.deepEqual(calls, ['list', 'link', 'list']);
	const [card] = source.cards.get();
	assert.equal(card?.detail, '关联目录');
	assert.equal(card.command.id, 'sessions.artifacts.openProjectInCode');
	const taskAction = card.contextActions?.[0];
	assert.ok(taskAction);
	assert.equal(taskAction.id, 'sessions.artifacts.runProjectTask');
	const task = { id: 'web', dirId: 'folder', label: 'Preview', command: 'python -m http.server', source: 'vscode', group: 'run' } as const;
	using closed = new Emitter<void>();
	const ready = new DeferredPromise<void>();
	const stopped = new DeferredPromise<void>();
	const run = {
		status: 'running', terminalId: 'terminal', runId: 'run', onDidChangeStatus: Event.None,
		readOutput: () => ({ text: 'Listening on http://127.0.0.1:3456/\n', hasMore: false })
	};
	services.registerInstance(ITaskService, {
		activeRuns: [], getWorkspaceTasks: async () => [task],
		run: async (selected: unknown) => { assert.equal(selected, task); return run; },
		terminate: async (value: unknown) => { assert.equal(value, run); await stopped.complete(); },
	} as unknown as ITaskService);
	services.registerInstance(IQuickInputService, {} as IQuickInputService);
	services.registerInstance(IStorageService, {} as IStorageService);
	services.registerInstance(ITerminalService, { instances: [{ id: 'terminal' }] } as unknown as ITerminalService);
	services.registerInstance(IBrowserViewWorkbenchService, {
		createBrowserView: async (options: unknown) => {
			assert.deepEqual(options, { initialUrl: 'http://127.0.0.1:3456/', owner: { type: 'user' }, session: { scope: BrowserViewStorageScope.Ephemeral } });
			await ready.complete();
			return { model: { onDidClose: closed.event } };
		}
	} as unknown as IBrowserViewWorkbenchService);
	services.registerInstance(IBrowserViewService, {} as IBrowserViewService);
	const pick = mock.method(TaskQuickPick.prototype, 'show', async () => task);
	using restore = toDisposable(() => pick.mock.restore());
	mode.set('chat');
	await services.invokeFunction(CommandsRegistry.getCommand(taskAction.id)!, ...taskAction.args);
	await ready.p;
	assert.equal(mode.get(), 'code');
	closed.fire();
	await stopped.p;
});
