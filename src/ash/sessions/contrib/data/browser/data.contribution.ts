import { dataShareSource } from './dataShare.js';
import '../../artifact/browser/artifactDrafts.contribution.js';
import { registerArtifactProperties } from '../../artifact/browser/artifactProperties.js';
import { DataPropertiesViewPane } from './dataPropertiesView.js';
import { registerArtifactDraftCatalog } from '../../artifact/browser/artifactDraftCatalog.js';
import { registerEditorPane } from '../../../../workbench/browser/editor.js';
import { EditorPaneMatch } from '../../../../workbench/browser/parts/editor/editorPane.js';
import { isResourceDiffEditorInput } from '../../../../workbench/common/editor.js';
import { getArtifactTitle } from '../../../../workbench/contrib/sessions/browser/artifact/artifactKindPresentation.js';
import { previewDashboard } from './dataCharts.js';
import { DataEditor } from './dataEditor.js';

registerArtifactProperties(DataPropertiesViewPane);
registerArtifactDraftCatalog('data', previewDashboard, dataShareSource);

registerEditorPane({
	id: DataEditor.ID,
	get name() { return getArtifactTitle('data'); },
	canOpen: input => input.editorId === DataEditor.ID && !isResourceDiffEditorInput(input) ? EditorPaneMatch.Default : EditorPaneMatch.None,
	create(options) { return options.instantiationService!.createInstance(DataEditor, DataEditor.ID); },
});
