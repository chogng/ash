import { registerArtifactProperties } from '../../artifact/browser/artifactProperties.js';
import { SheetPropertiesViewPane } from './sheetPropertiesView.js';
import { registerArtifactTableCatalog } from '../../artifact/browser/artifactTableCatalog.js';

registerArtifactProperties(SheetPropertiesViewPane);

registerArtifactTableCatalog('sheet');
