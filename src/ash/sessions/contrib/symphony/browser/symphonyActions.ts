import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { localize, localize2 } from '../../../../nls.js';
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
import { IAgentWindowService } from '../../../../workbench/services/sessions/common/agentWindowService.js';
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
