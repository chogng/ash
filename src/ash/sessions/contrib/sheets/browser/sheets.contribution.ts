import { registerArtifactProperties } from '../../artifact/browser/artifactProperties.js';
import { SheetPropertiesViewPane } from './sheetPropertiesView.js';
import { registerArtifactTableCatalog } from '../../table/browser/artifactTableCatalog.js';

registerArtifactProperties(SheetPropertiesViewPane);

registerArtifactTableCatalog('sheet');
