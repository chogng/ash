import { registerArtifactProperties } from '../../artifact/browser/artifactProperties.js';
import { SheetPropertiesViewPane } from './sheetPropertiesView.js';
import { registerArtifactTableCatalog } from '../../table/browser/artifactTableCatalog.js';
import { registerTableWidget } from '../../table/browser/artifactTableEditor.js';
import { SheetEditorWidget } from './sheetEditorWidget.js';

registerTableWidget('sheet', (instantiation, document, title, source) => instantiation.createInstance(SheetEditorWidget, document, title, source));
registerArtifactProperties(SheetPropertiesViewPane);

registerArtifactTableCatalog('sheet');
