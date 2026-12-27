import './code/designCode.contribution.js';
import { generateStandaloneWebsite, isVisibleFrame } from '../../canvasEditor/browser/canvasShare.js';
import { registerCanvasEditorContribution } from '../../canvasEditor/browser/canvasEditorExtensions.js';
import { InteractionEditor } from './interactions/interactionEditor.js';
import { registerCanvasDocumentOptions } from '../../canvasEditor/browser/canvasDocumentOptions.js';
import { DesignPropertiesViewPane } from './designPropertiesView.js';
import { registerCanvasProperties } from '../../canvasEditor/browser/canvasProperties.js';
import { DesignWorkspace } from './designWorkspace.js';
import { registerCanvasDocument } from '../../canvasEditor/browser/canvasCatalog.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { openCanvasDocument } from '../../canvasEditor/browser/canvasOpener.js';
import { creationIcons } from '../../../../workbench/contrib/sessions/browser/artifact/artifactKindPresentation.js';
import { localize, localize2 } from '../../../../nls.js';
import { legacySitesResource } from '../../canvasEditor/common/canvasKinds.js';
import { registerCanvasWorkspace } from '../../canvasEditor/browser/canvasWorkspace.js';
import { ArtifactWorkspaceId, getArtifactWorkspaceTitle } from '../../artifact/common/artifactWorkspace.js';

registerCanvasDocumentOptions('design', {
	share: 'pages',
	exportActions: (document, defaults) => [...defaults, {
		id: 'sessions.artifacts.design.exportWebsite', label: localize('sessions.design.exportWebsite', 'Export website'), tooltip: '',
		get enabled() { return !document.isBusy && document.model.value.shapes.some(isVisibleFrame); },
		async run() {
			const snapshot = document.model.value;
			const content = generateStandaloneWebsite(snapshot, document.getEmbeddedImageSources(snapshot));
			if (content) await document.exportDocument({ title: this.label, filename: 'site.html', extension: 'html', content });
		},
	}],
	standaloneFileAction: 'saveCopy',
	untitled: localize2('sessions.design.untitled', 'Untitled design'),
	openTitle: localize2('sessions.design.open', 'Open design'),
	saveTitle: localize2('sessions.design.save', 'Save design'),
});

registerCanvasEditorContribution(InteractionEditor.ID, {
	create(context, instantiation) {
		if (context.workingCopy.kind === ArtifactWorkspaceId.Design) {
			return instantiation.createInstance(InteractionEditor, context);
		}
		return undefined;
	},
});

DesignWorkspace.registerToolbarActions();

registerCanvasProperties(DesignPropertiesViewPane);

registerCanvasWorkspace({
	id: ArtifactWorkspaceId.Design,
	resourceKinds: [legacySitesResource],
	title: getArtifactWorkspaceTitle(ArtifactWorkspaceId.Design),
	description: localize('sessions.artifacts.design.description', 'Design interfaces, components and vector artwork.'),
	icon: creationIcons.design,
	help: localize('sessions.artifacts.design.help', 'Design uses the canvas, Layers and Shape properties. Interactions connect layers to screens. Play above an interactive frame starts a preview in place. Escape dismisses an overlay or stops playback. The canvas context menu offers Add frame, Import image, Open design, Save a copy and Export SVG. Use the Artifacts navigation item to return home. Draw, Motion and Code are editing tools within this workspace.'),
}, DesignWorkspace);

CommandsRegistry.register('sessions.restore.artifactsDesign', (accessor, source) => openCanvasDocument(accessor, ArtifactWorkspaceId.Design, { source: source === 'restore' ? source : undefined }));

registerCanvasDocument('design', document => document.saveStatus);
