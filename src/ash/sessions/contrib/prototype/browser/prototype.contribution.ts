import { PrototypePropertiesViewPane } from './prototypePropertiesView.js';
import { registerArtifactCanvasProperties } from '../../artifact/browser/artifactCanvasProperties.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize, localize2 } from '../../../../nls.js';
import { RawContextKey, type IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { ArtifactWorkspace, registerArtifactWorkspaceMode } from '../../artifact/browser/artifactWorkspace.js';
import { registerArtifactCanvasPrototypeContribution } from '../../artifact/browser/artifactCanvasEditorContributions.js';
import { ArtifactWorkspaceId, getArtifactWorkspaceTitle } from '../../artifact/common/artifactWorkspace.js';
import { ArtifactCanvasMode } from '../../artifact/common/config/artifactCanvasEditorConfiguration.js';
import { DesignPrototypeWidget } from './designPrototypeWidget.js';

const HasPrototypeScreens = new RawContextKey<boolean>('sessions.artifacts.prototype.hasScreens', false);

class PrototypeWorkspace extends ArtifactWorkspace {
	public static registerToolbarActions(): void {
		this.registerWorkspaceActions(ArtifactWorkspaceId.Prototype, [
			{ id: 'screen', title: localize2('sessions.artifacts.prototype.addScreen', 'Add screen'), run: workspace => workspace.addFrame(390, 844) },
			{ id: 'preview', title: localize2('sessions.artifacts.prototype.preview', 'Preview flow'), precondition: HasPrototypeScreens.isEqualTo(true), run: workspace => workspace.editor.previewPrototype() },
			{ id: 'motion', title: localize2('sessions.artifacts.prototype.motion', 'Edit animation'), run: workspace => workspace.editor.setMode(ArtifactCanvasMode.Motion) },
		]);
	}

	protected override bindToolbarContext(contextKeys: IContextKeyService): () => void {
		const hasScreens = HasPrototypeScreens.bindTo(contextKeys);
		return () => hasScreens.set(this.document.model.value.shapes.some(shape => shape.kind === 'frame' && !shape.component));
	}
}

// The preview and connections also run when the properties pane is closed.
registerArtifactCanvasPrototypeContribution((context, instantiation) => {
	const kind = context.documentController.propertiesKind;
	if (kind === ArtifactWorkspaceId.Prototype || kind === ArtifactWorkspaceId.Design) {
		return instantiation.createInstance(DesignPrototypeWidget, context);
	}
	return undefined;
});
PrototypeWorkspace.registerToolbarActions();
registerArtifactCanvasProperties(PrototypePropertiesViewPane);

registerArtifactWorkspaceMode({
	id: ArtifactWorkspaceId.Prototype,
	title: getArtifactWorkspaceTitle(ArtifactWorkspaceId.Prototype),
	description: localize('sessions.artifacts.prototype.description', 'Connect screens, define interactions and preview animated flows.'),
	icon: Lxicon.motion,
	help: localize('sessions.artifacts.prototype.help', 'Add screen creates a phone-sized screen. In Prototype properties, select a hotspot, add interactions and choose a trigger, action, destination and transition. Drag a connection handle to another screen, or choose Destination with the keyboard. Flow starting points name separate journeys. Preview flow follows those interactions. Tab focuses hotspots and Enter activates them. Back returns through navigation history; Escape closes the top overlay, then returns to editing. While hovering and While pressing restore the previous state when released. Edit animation opens the object timeline.'),
}, (instantiation, ownerDocument) => instantiation.createInstance(PrototypeWorkspace, ownerDocument, ArtifactWorkspaceId.Prototype));
