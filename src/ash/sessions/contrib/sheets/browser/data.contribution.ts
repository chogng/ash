import { registerArtifactProperties } from '../../artifact/browser/artifactProperties.js';
import { DataPropertiesViewPane } from './dataPropertiesView.js';
import { registerSheetsCatalog } from './sheetsCatalog.js';

registerArtifactProperties(DataPropertiesViewPane);

registerSheetsCatalog('data');
