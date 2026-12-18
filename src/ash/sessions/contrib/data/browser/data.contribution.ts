import { registerArtifactProperties } from '../../artifact/browser/artifactProperties.js';
import { DataPropertiesViewPane } from './dataPropertiesView.js';
import { registerArtifactTableCatalog } from '../../artifact/browser/artifactTableCatalog.js';

registerArtifactProperties(DataPropertiesViewPane);

registerArtifactTableCatalog('data');
