import { dataDraft } from './dataDraft.js';
import { registerArtifactProperties } from '../../artifact/browser/artifactProperties.js';
import { DataPropertiesViewPane, DataEditor } from './dataEditor.js';
import { registerArtifactDraftEditor } from '../../artifact/browser/artifactDraftCatalog.js';
import { previewDashboard } from './dataCharts.js';
import { DataEditorWidget } from './dataEditorWidget.js';

DataEditorWidget.registerActions();

registerArtifactProperties(DataPropertiesViewPane);
registerArtifactDraftEditor(dataDraft, DataEditor, previewDashboard);
