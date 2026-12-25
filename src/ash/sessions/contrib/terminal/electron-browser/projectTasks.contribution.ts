import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { extUriBiasedIgnorePathCase } from '../../../../base/common/resources.js';
import { removeAnsiEscapeCodes } from '../../../../base/common/strings.js';
import { URI } from '../../../../base/common/uri.js';
import { isUUID } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { BrowserViewStorageScope, IBrowserViewService } from '../../../../platform/browserView/common/browserView.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IBrowserViewWorkbenchService } from '../../../../workbench/contrib/browserView/common/browserView.js';
import { TaskQuickPick } from '../../../../workbench/contrib/tasks/browser/taskQuickPick.js';
import { ITaskService } from '../../../../workbench/contrib/tasks/common/taskService.js';
import type { IWorkspaceTask } from '../../../../workbench/contrib/tasks/common/tasks.js';
import { ITerminalService } from '../../../../workbench/contrib/terminal/browser/terminal.js';
import { AgentWindowModeContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';

CommandsRegistry.register('sessions.artifacts.runProjectTask', async (accessor, id) => {
	const context = accessor.get(IContextKeyService);
	if (typeof id !== 'string' || !isUUID(id) || context.getValue(AgentWindowModeContext.key) !== 'chat') return;
	const workspace = accessor.get(IWorkspaceContextService);
	const tasks = accessor.get(ITaskService);
	const services = accessor.get(IInstantiationService);
	const notifications = accessor.get(INotificationService);
	const commands = accessor.get(ICommandService);
	const resource = await commands.executeCommand<URI | undefined>('sessions.artifacts.openProjectInCode', id);
	if (!resource) return;
	const target = workspace.getWorkspace();
	const folder = target.folders.find(item => extUriBiasedIgnorePathCase.isEqual(item.uri, resource));
	if (!folder) return;
	const current = () => context.getValue(AgentWindowModeContext.key) === 'code' && workspace.getWorkspace() === target;
	const select = (catalog: readonly IWorkspaceTask[]) => catalog.filter(task => task.dirId === folder.id);
	const available = await tasks.getWorkspaceTasks();
	if (!current()) return;
	if (!select(available).length) {
		notifications.info(localize({ bundle: 'ash.sessions', key: 'sessions.projects.noTasks' }, 'No tasks were found in {0}.', folder.name));
		return;
	}
	using picker = services.createInstance(TaskQuickPick, select);
	using navigation = workspace.onDidChangeWorkspace(() => picker.dispose());
	using mode = context.onDidChangeContext(() => { if (!current()) picker.dispose(); });
	const task = await picker.show(localize({ bundle: 'ash.sessions', key: 'sessions.projects.chooseTask' }, 'Select a task in {0} to run and preview', folder.name));
	if (!task || !current()) return;
	const prior = new Set(tasks.activeRuns.map(run => run.runId));
	const run = await tasks.run(task);
	if (!current() || run.status !== 'running' || prior.has(run.runId)) return;

	// Only watch output from the selected run. A shared or previously running task never belongs to this preview.
	const terminal = services.get(ITerminalService).instances.find(instance => instance.id === run.terminalId);
	if (!terminal) return;
	const lifetime = new DisposableStore();
	let pending = '';
	let opened = false;
	const preview = async (url: string) => {
		const browsers = services.get(IBrowserViewWorkbenchService);
		const pages = services.get(IBrowserViewService);
		const tab = await browsers.createBrowserView({
			initialUrl: url, owner: { type: 'user' }, session: { scope: BrowserViewStorageScope.Ephemeral },
		});
		if (lifetime.isDisposed) {
			await pages.destroyBrowserView(tab.id);
			return;
		}
		if (tab.model) lifetime.add(tab.model.onDidClose(() => {
			lifetime.dispose();
			if (run.status === 'running') void tasks.terminate(run).catch(error => notifications.error(error));
		}));
	};
	const accept = (data: string) => {
		if (opened || !current()) return;
		const lines = removeAnsiEscapeCodes(pending + data).split(/[\r\n]/u);
		pending = lines.pop()!.slice(-4096);
		for (const line of lines) {
			const match = /\b(https?):\/\/(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0):(\d{1,5})(?=[/?#\s]|$)/iu.exec(line);
			if (!match || !Number(match[3]) || Number(match[3]) > 65535) continue;
			opened = true;
			const host = match[2] === '0.0.0.0' ? '127.0.0.1' : match[2];
			void preview(match[1] + '://' + host + ':' + match[3] + '/').catch(error => notifications.error(error));
			break;
		}
	};
	lifetime.add(run.onDidChangeStatus(status => { if (status !== 'running') lifetime.dispose(); }));
	lifetime.add(workspace.onDidChangeWorkspace(() => lifetime.dispose()));
	// Startup output can precede the return of Tasks.run.
	let cursor = 0;
	for (; ;) {
		const page = run.readOutput(cursor, 65536);
		accept(page.text);
		if (opened || !page.hasMore) break;
		cursor = page.nextCursor;
	}
	if (!opened) lifetime.add(terminal.onDidWriteData(event => accept(event.data)));
});
