import { localize2 } from '../../../../nls.js';
import type { ArtifactWorkspaceId } from '../../artifact/common/artifactWorkspace.js';
import type { CanvasKind } from '../common/canvasKinds.js';
import { registerArtifactProperties, type ArtifactPropertiesOptions, type PropertiesViewPaneConstructor } from '../../artifact/browser/artifactProperties.js';
import type { CanvasPropertiesViewPane } from './canvasPropertiesView.js';

export interface CanvasPropertiesOptions extends ArtifactPropertiesOptions {
	readonly kind: CanvasKind | ArtifactWorkspaceId;
}

export function registerCanvasProperties(pane: PropertiesViewPaneConstructor<CanvasPropertiesViewPane, CanvasPropertiesOptions>): void {
	registerArtifactProperties(pane, {
		show: localize2('sessions.artifacts.showCanvasProperties', 'Show Canvas Properties'),
		hide: localize2('sessions.artifacts.hideCanvasProperties', 'Hide Canvas Properties'),
	});
}
