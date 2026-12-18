import { localize2 } from '../../../../nls.js';
import type { ArtifactCanvasKind, ArtifactWorkspaceId } from '../common/artifactWorkspace.js';
import { registerArtifactProperties, type ArtifactPropertiesOptions, type PropertiesViewPaneConstructor } from './artifactProperties.js';
import type { CanvasPropertiesViewPane } from './canvasPropertiesView.js';

export interface CanvasPropertiesOptions extends ArtifactPropertiesOptions {
	readonly kind: ArtifactCanvasKind | ArtifactWorkspaceId;
}

export function registerArtifactCanvasProperties(pane: PropertiesViewPaneConstructor<CanvasPropertiesViewPane, CanvasPropertiesOptions>): void {
	registerArtifactProperties(pane, {
		show: localize2('sessions.artifacts.showCanvasProperties', 'Show Canvas Properties'),
		hide: localize2('sessions.artifacts.hideCanvasProperties', 'Hide Canvas Properties'),
	});
}
