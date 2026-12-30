import { derived } from '../../../../../base/common/observable.js';
import { MainWindowSessionHost } from '../../../../services/sessions/browser/sessionHost.js';
import { IEditorWindowSessionsPresenterService } from '../editorWindow/editorWindowSessionsPresenter.js';

/** Keeps the editor window's command target stable as Chat switches retained widgets. */
export class EditorWindowMainSessionHost extends MainWindowSessionHost {
	constructor(@IEditorWindowSessionsPresenterService presenters: IEditorWindowSessionsPresenterService) {
		super(derived(reader => presenters.presenter.read(reader)?.selectedChatBinding.read(reader)));
	}
}
