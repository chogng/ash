import { bindTestColorTheme } from '../../../../../../../../test/fixtures/browser/themeFixture.js';
import '../../../../../../base/browser/ui/styles.css';
import { URI } from '../../../../../../base/common/uri.js';
import { Disposable, DisposableStore } from '../../../../../../base/common/lifecycle.js';
import { darkColorTheme, highContrastDarkColorTheme, lightColorTheme } from '../../../../../../platform/theme/common/colorTheme.js';
import { TestThemeService } from '../../../../../../platform/theme/test/common/testThemeService.js';
import '../../../../../../workbench/common/theme.js';
import '../../../../../../workbench/browser/media/style.css';
import '../../../../../../workbench/contrib/sessions/common/theme.js';
import '../../../../../browser/media/style.css';
import '../../../browser/symphony.css';
import { DialogService } from '../../../../../../workbench/services/dialogs/common/dialogService.js';
import { DialogHandlerContribution } from '../../../../../../workbench/browser/parts/dialogs/dialog.web.contribution.js';
import { BrowserDialogHandler } from '../../../../../../workbench/browser/parts/dialogs/dialogHandler.js';
import { SymphonyDialogs } from '../../../browser/symphonyDialogs.js';
import type { SymphonyIssueEditor, SymphonyIssueTarget } from '../../../../../../platform/symphony/common/symphonyService.js';
import type { ISymphonyService } from '../../../browser/symphonyService.js';
import type { IGitHubService } from '../../../../../../platform/github/common/githubService.js';
import { SymphonyBoard } from '../../../browser/symphonyBoard.js';
import { defaultDisplay } from '../../../browser/symphonyDisplay.js';
import { layoutIssues } from '../../../browser/symphonyIssueLayout.js';

const resources = new DisposableStore();
window.addEventListener('pagehide', () => resources.dispose(), { once: true });
const params = new URLSearchParams(location.search);
const theme = params.get('theme') === 'dark' ? darkColorTheme : params.get('theme') === 'hc' ? highContrastDarkColorTheme : lightColorTheme;
resources.add(bindTestColorTheme(resources.add(new TestThemeService(theme)), document.body));
const board = resources.add(new SymphonyBoard(document.querySelector('main')!, {
	select() {}, create() {}, issueMenu() { return false; }, columnMenu: () => Disposable.None, restore() {},
}));
const display = { ...defaultDisplay, showEmptyColumns: !params.has('autoHide') };
const projectRecord = {
	id: 'project', name: 'Delivery', description: '', repositoryUrls: [], sourceFolders: [],
	revision: 1, createdAtMs: 0, updatedAtMs: 0, archived: false,
};
const layout = layoutIssues({ id: projectRecord.id, projectRecord, workflows: [] }, params.has('empty') ? [] : [{
	id: 'issue', workflowId: 'local', identifier: 'ASH-123', title: 'Review the delivery', status: 'paused', stage: 'todo',
	issueUrl: undefined, issueState: undefined, labels: [], priority: undefined, sessionId: undefined, threadId: undefined,
	tokens: 0, tokensComplete: true, durationMs: 0, error: undefined,
}], display, '');
board.update(layout, display, projectRecord.name, 'issue', () => []);

const field = params.get('edit');
if (field === 'new') document.body.classList.add('ash-sessions-window', 'ash-frosted-glass');
if (field === 'new' || field === 'content' || field === 'labels' || field === 'assignees') {
	const output = document.createElement('output');
	document.body.append(output);
	const target: SymphonyIssueTarget = { projectId: 'p', id: 'issue', repository: { host: 'github.com', owner: 'team', name: 'repo' } };
	const editor: SymphonyIssueEditor = {
		title: 'Review the delivery', body: 'First line\r\nSecond line', state: 'open', revision: 'v1',
		labels: ['release, blockers'], assignees: ['alice'],
		canEdit: true, canLabel: true, canAssign: true, canClose: true, canReopen: false,
	};
	const symphony: Pick<ISymphonyService, 'updateIssue' | 'submit'> & { state: { get(): { loading: boolean; error?: string } } } = {
		state: { get: () => ({ loading: false, error: 'The issue changed.' }) },
		submit: async (target, title, description, mode) => {
			output.dataset.directory = target.directory;
			output.value = JSON.stringify([title, mode, target.priority, target.labels, target.repository]);
			return true;
		},
		updateIssue: async (issue, revision, change) => {
			output.value = JSON.stringify([issue.id, revision, change]);
			return !params.has('conflict');
		},
	};
	const github: Pick<IGitHubService, 'listLabels' | 'listAssignees'> = {
		listLabels: async () => Array.from({ length: 121 }, (_, i) => ({ name: i === 120 ? 'Label' : 'Label ' + i, color: '999999' })),
		listAssignees: async () => ['alice', 'bob'],
	};
	type Dependencies = ConstructorParameters<typeof SymphonyDialogs>;
	const host: Pick<Dependencies[4], 'setWindowDimmed'> = { setWindowDimmed: async () => { } };
	let attempts = 0;
	const files: Pick<Dependencies[1], 'showOpenDialog'> = {
		showOpenDialog: async () => ++attempts === 1 ? undefined : [URI.file('/chosen')],
	};
	const service = resources.add(new DialogService());
	resources.add(new DialogHandlerContribution(service.model, new BrowserDialogHandler(document.body, { layout: 'form' }, host)));
	const dialogs = resources.add(new SymphonyDialogs(
		symphony as ISymphonyService, files as Dependencies[1], github as IGitHubService, {} as Dependencies[3],
		host as Dependencies[4], service,
	));
	if (field === 'new') void dialogs.newIssue(document.body, {
		...projectRecord, sourceFolders: params.has('unbound') ? [] : [URI.file('/workspace')], repositoryUrls: params.has('github') ? ['https://github.com/team/repo'] : [],
	});
	else if (field === 'content') void dialogs.editIssue(document.body, 'team/repo#7', target, editor);
	else void dialogs.editIssueList(document.body, 'team/repo#7', target, editor, field);
}
