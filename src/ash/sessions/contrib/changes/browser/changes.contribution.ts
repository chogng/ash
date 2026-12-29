import '../../../../workbench/contrib/sessionChanges/browser/sessionChanges.contribution.js';
import './changesActions.js';
import { registerEditorPane } from '../../../../workbench/browser/editor.js';
import { EditorPaneMatch } from '../../../../workbench/browser/parts/editor/editorPane.js';
import { SessionChangesEditor } from '../../../../workbench/contrib/sessionChanges/browser/sessionChangesEditor.js';
import { MultiDiffEditorWithFileListWidget } from '../../../../workbench/contrib/multiDiffEditor/browser/multiDiffEditorWithFileListWidget.js';
import { AgentWindowSideList } from '../../../browser/agentWindowEditorLayout.js';

registerEditorPane({
	id: SessionChangesEditor.ID,
	name: 'Changes',
	canOpen: input => input.resource.scheme === 'ash-session-changes' ? EditorPaneMatch.Default : EditorPaneMatch.None,
	create: options => options.instantiationService!.createInstance(SessionChangesEditor, {
		showFileList: true,
		fileListLayout: new AgentWindowSideList(MultiDiffEditorWithFileListWidget.MIN_SIDE_BY_SIDE_WIDTH),
	}),
});
