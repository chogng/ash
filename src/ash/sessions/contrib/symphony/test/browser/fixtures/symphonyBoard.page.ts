import { bindTestColorTheme } from '../../../../../../../../test/fixtures/browser/themeFixture.js';
import '../../../../../../base/browser/ui/styles.css';
import { Disposable, DisposableStore } from '../../../../../../base/common/lifecycle.js';
import { darkColorTheme, highContrastDarkColorTheme, lightColorTheme } from '../../../../../../platform/theme/common/colorTheme.js';
import { TestThemeService } from '../../../../../../platform/theme/test/common/testThemeService.js';
import '../../../../../../workbench/common/theme.js';
import '../../../../../../workbench/browser/media/style.css';
import '../../../../../common/theme.js';
import '../../../../../browser/media/style.css';
import '../../../browser/symphony.css';
import { SymphonyBoard } from '../../../browser/symphonyBoard.js';
import { defaultDisplay } from '../../../browser/symphonyDisplay.js';
import { layoutIssues } from '../../../browser/symphonyIssueLayout.js';

const resources = new DisposableStore();
window.addEventListener('pagehide', () => resources.dispose(), { once: true });
const params = new URLSearchParams(location.search);
const theme = params.get('theme') === 'dark' ? darkColorTheme : params.get('theme') === 'hc' ? highContrastDarkColorTheme : lightColorTheme;
resources.add(bindTestColorTheme(resources.add(new TestThemeService(theme)), document.body));
const board = resources.add(new SymphonyBoard(document.querySelector('main')!, {
	select() {}, create() {}, columnMenu: () => Disposable.None, restore() {},
}));
const display = { ...defaultDisplay, showEmptyColumns: !params.has('autoHide') };
const projectRecord = {
	id: 'project', name: 'Delivery', description: '', repositoryUrls: [], sourceFolders: [],
	revision: 1, createdAtMs: 0, updatedAtMs: 0, archived: false,
};
const layout = layoutIssues({ id: projectRecord.id, projectRecord, workflows: [] }, [{
	id: 'issue', workflowId: 'local', identifier: 'ASH-123', title: 'Review the delivery', status: 'paused', stage: 'todo',
	issueUrl: undefined, issueState: undefined, labels: [], priority: undefined, sessionId: undefined, threadId: undefined,
	tokens: 0, tokensComplete: true, durationMs: 0, error: undefined,
}], display, '');
board.update(layout, display, projectRecord.name, 'issue', () => []);
