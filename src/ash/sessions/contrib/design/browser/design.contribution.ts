import { DesignPropertiesViewPane } from './designPropertiesView.js';
import { registerArtifactCanvasProperties } from '../../artifact/browser/artifactCanvasProperties.js';
import { DesignWorkspace } from './designWorkspace.js';
import { registerArtifactCanvasDocument } from '../../artifact/browser/artifactCanvasCatalog.js';
import { registerArtifactCanvasCodeContribution } from '../../artifact/browser/artifactCanvasEditorContributions.js';
import { DesignCodeWidget } from './code/designCodeWidget.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { openArtifactCanvas } from '../../artifact/browser/artifactWorkspaceOpener.js';
import { creationIcons } from '../../artifact/browser/artifactKindPresentation.js';
import { localize } from '../../../../nls.js';
import { registerArtifactWorkspaceMode } from '../../artifact/browser/artifactWorkspace.js';
import { ArtifactWorkspaceId, getArtifactWorkspaceTitle } from '../../artifact/common/artifactWorkspace.js';

registerArtifactCanvasCodeContribution((context, exportCode) => new DesignCodeWidget(context.ownerDocument, context.documentController, exportCode));

DesignWorkspace.registerToolbarActions();

registerArtifactCanvasProperties(DesignPropertiesViewPane);

registerArtifactWorkspaceMode({
	id: ArtifactWorkspaceId.Design,
	title: getArtifactWorkspaceTitle(ArtifactWorkspaceId.Design),
	description: localize('sessions.artifacts.design.description', 'Design interfaces, components and vector artwork.'),
	icon: creationIcons.design,
	help: localize('sessions.artifacts.design.help', 'Design uses the canvas, Layers and Shape properties. The canvas context menu offers Add frame, Import image, Open design, Save a copy and Export SVG. Use the Artifacts navigation item to return home. Draw, Motion and Code are editing tools within this workspace.'),
}, (instantiation, ownerDocument) => instantiation.createInstance(DesignWorkspace, ownerDocument, ArtifactWorkspaceId.Design));

CommandsRegistry.register('sessions.restore.artifactsDesign', (accessor, source) => openArtifactCanvas(accessor, ArtifactWorkspaceId.Design, { source: source === 'restore' ? source : undefined }));

registerArtifactCanvasDocument('design', document => document.saveStatus);
