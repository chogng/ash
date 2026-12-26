import './media/filesView.css';
import { ExplorerView } from '../../../../workbench/contrib/files/browser/views/explorerView.js';
import { VIEW_ID } from '../../../../workbench/contrib/files/common/files.js';
import { localize } from '../../../../nls.js';

// Explorer commands resolve this identity in each window's separate view catalog.
export const SESSIONS_FILES_VIEW_ID = VIEW_ID;

export class SessionsExplorerView extends ExplorerView {
	protected override get showSingleFolderRoot(): boolean { return true; }

	public override setTitle(_title: string): void {
		super.setTitle(localize('sessions.files.title', 'Files'));
	}

	public override setVisible(visible: boolean): void {
		if (visible) {
			this.element.classList.add('ash-sessions-files-view');
		}
		super.setVisible(visible);
	}
}
