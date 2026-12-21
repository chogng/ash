import { Separator, type IAction } from '../../../../base/common/actions.js';
import { localize } from '../../../../nls.js';
import type { SymphonyConversation, SymphonyIssueEditor, SymphonyIssueTarget } from '../../../../platform/symphony/common/symphonyService.js';
import { githubRepositories, type SymphonyProject } from './symphonyService.js';

export function issueTarget(project: SymphonyProject | undefined, item: SymphonyConversation | undefined): SymphonyIssueTarget | undefined {
	if (!project || !item?.issueState || item.projectId !== project.projectRecord.id) return undefined;
	const source = project.workflows.find(workflow => workflow.id === item.workflowId);
	if (source?.tracker !== 'github' || !source.repository || !githubRepositories(project.projectRecord).includes(source.repository)) return undefined;
	const [owner, name] = source.repository.split('/');
	return { id: item.id, projectId: item.projectId, repository: { host: 'github.com', owner, name } };
}

export type IssueAction = 'open' | 'close' | 'reopen' | 'labels' | 'assignees' | 'edit';

export function issueActions(editor: SymphonyIssueEditor, run: (action: IssueAction) => Promise<void>): IAction[] {
	const action = (kind: IssueAction, label: string): IAction => ({
		id: 'symphony.issue.' + kind, label, tooltip: label, enabled: true, run: () => run(kind),
	});
	const state: IAction[] = [];
	if (editor.state === 'open' && editor.canClose) state.push(action('close', localize('symphony.closeOnGitHub', 'Close Issue on GitHub...')));
	if (editor.state === 'closed' && editor.canReopen) state.push(action('reopen', localize('symphony.reopenOnGitHub', 'Reopen Issue on GitHub...')));
	const organize: IAction[] = [];
	if (editor.canLabel) organize.push(action('labels', localize('symphony.changeLabels', 'Change Labels...')));
	if (editor.canAssign) organize.push(action('assignees', localize('symphony.changeAssignees', 'Change Assignees...')));
	const edit = editor.canEdit ? [action('edit', localize('symphony.editOnGitHub', 'Edit Issue...'))] : [];
	return Separator.join([action('open', localize('symphony.openOnGitHub', 'Open on GitHub'))], state, organize, edit);
}

export function issueTextChanges(editor: SymphonyIssueEditor, title: string, body: string) {
	return {
		...(title.trim() !== editor.title.trim() ? { title: title.trim() } : {}),
		...(body !== editor.body.replace(/\r\n?/g, '\n') ? { body } : {}),
	};
}
