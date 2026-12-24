import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { test } from 'mocha';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { ContextKeyService, IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { ILayoutService } from '../../../../../platform/layout/browser/layoutService.js';
import { ISessionsService } from '../../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { CommandService } from '../../../../../workbench/services/commands/common/commandService.js';
import { AgentWindowModeContext } from '../../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { IProjectDialogService } from '../../browser/projectDialogService.js';
import { createProjectForSelection } from '../../../../../workbench/contrib/sessions/browser/projects/projectsActions.js';
import '../../browser/projects.contribution.js';

test('project selection follows the window unless the picker specifies its mode', async () => {
	const dom = new JSDOM();
	using close = toDisposable(() => dom.window.close());
	using services = new InstantiationService();
	using context = new ContextKeyService();
	using commands = new CommandService(services);
	const mode = AgentWindowModeContext.bindTo(context);
	services.registerInstance(ICommandService, commands);
	services.registerInstance(IContextKeyService, context);
	services.registerInstance(ILayoutService, { activeContainer: dom.window.document.body } as ILayoutService);
	services.registerInstance(ISessionsService, { navigationRevision: 1 } as ISessionsService);
	const chat = { projectId: 'chat' };
	const code = { projectId: 'code', workspace: { type: 'current' } } as const;
	const dialogs: Partial<IProjectDialogService> = {
		showLocalChatProjectDialog: async () => chat,
		showCodeProjectDialog: async () => ({ ...code, navigationRevision: 1 }),
	};
	services.registerInstance(IProjectDialogService, dialogs as IProjectDialogService);

	mode.set('chat');
	assert.deepEqual(await createProjectForSelection(commands, () => true), chat);
	assert.deepEqual(await createProjectForSelection(commands, () => true, 'code'), code);
	mode.set('code');
	assert.deepEqual(await createProjectForSelection(commands, () => true), code);
	assert.deepEqual(await createProjectForSelection(commands, () => true, 'chat'), chat);
	assert.equal(await createProjectForSelection(commands, () => false), undefined);
});
