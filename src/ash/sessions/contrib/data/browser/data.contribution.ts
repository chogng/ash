import { registerArtifactProperties } from '../../artifact/browser/artifactProperties.js';
import { DataPropertiesViewPane } from './dataPropertiesView.js';
import { registerSheetsCatalog } from '../../sheets/browser/sheetsCatalog.js';

registerArtifactProperties(DataPropertiesViewPane);

registerSheetsCatalog('data');
