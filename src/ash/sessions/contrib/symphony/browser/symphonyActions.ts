import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { IAgentWindowService } from '../../../../workbench/services/sessions/common/agentWindowService.js';
import { projectMenuKeys, sidebarProjectActions } from '../../../../workbench/contrib/sessions/browser/projects/projectsActions.js';
import { InSymphonyContext, SymphonyProjectCommands, SymphonyProjectPinnedContext } from './symphonyProjectCommands.js';
import { ISymphonyService, SymphonyMonitorResource } from './symphonyService.js';
import { SymphonyMonitorEditor } from './symphonyViews.js';

const title = localize2('symphony.title', 'Symphony');

CommandsRegistry.register('sessions.open.symphonyIssue', async (accessor, projectId, jobId) => {
	if (typeof projectId !== 'string' || typeof jobId !== 'string') return;
	const symphony = accessor.get(ISymphonyService);
	const window = accessor.get(IAgentWindowService);
	const editors = accessor.get(IEditorService);
	await symphony.refresh();
	const state = symphony.state.get();
	const project = state.projects.find(item => item.projectRecord.id === projectId);
	if (!project || !state.conversations.some(item => item.id === jobId && item.projectId === projectId)) {
		throw new Error(localize('symphony.issueUnavailable', 'This issue is no longer available in Symphony.'));
	}
	symphony.selectProject(project.id);
	symphony.select(jobId);
	await window.openEntry({
		id: 'symphony', agentWindowMode: 'code', activityContext: 'sessions.activity.symphonySelected', content: 'editor',
		showEditorTabs: false, restoreCommand: 'sessions.open.code', focus: 'editor',
		editorInput: { resource: SymphonyMonitorResource, label: title.value, readOnly: true, showBreadcrumbs: false },
	});
	if (editors.activeEditorPane instanceof SymphonyMonitorEditor) editors.activeEditorPane.revealIssue(jobId);
});

function getSymphonyEditor(accessor: ServicesAccessor): SymphonyMonitorEditor | undefined {
	if (!accessor.get(IContextKeyService).contextMatchesRules(InSymphonyContext)) return;
	const editor = accessor.get(IEditorService).activeEditorPane;
	return editor instanceof SymphonyMonitorEditor ? editor : undefined;
}

CommandsRegistry.register(SymphonyProjectCommands.add, async accessor => {
	const editor = getSymphonyEditor(accessor);
	if (editor && accessor.get(ISymphonyService).state.get().canManageScope) await editor.addProject();
});

const symphonyProjectActions = sidebarProjectActions.filter(action =>
	action.key === 'pin' || action.key === 'unpin' || action.key === 'unschedule');
for (const { key, title, group, order, ...appearance } of symphonyProjectActions) {
	const when = key === 'pin' || key === 'unpin' ? SymphonyProjectPinnedContext.isEqualTo(key === 'unpin') : undefined;
	registerAction2(class SymphonyProjectAction extends Action2 {
		constructor() {
			super({
				id: SymphonyProjectCommands[key], title, ...appearance, precondition: InSymphonyContext,
				menu: { id: Menus.SymphonyProjectContext, group, order, menuShortcut: projectMenuKeys[key], when },
			});
		}
		override async run(accessor: ServicesAccessor, id?: unknown): Promise<void> {
			const editor = getSymphonyEditor(accessor);
			if (!editor || typeof id !== 'string') return;
			if (key === 'pin' || key === 'unpin') {
				const symphony = accessor.get(ISymphonyService);
				if (symphony.state.get().projects.some(project => project.id === id)) symphony.setProjectPinned(id, key === 'pin');
			} else {
				await editor.runProjectAction(id, key);
			}
		}
	});
}
