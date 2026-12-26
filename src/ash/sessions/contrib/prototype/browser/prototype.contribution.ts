import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { PrototypePropertiesViewPane } from './prototypePropertiesView.js';
import { registerCanvasProperties } from '../../canvasEditor/browser/canvasProperties.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize, localize2 } from '../../../../nls.js';
import { ContextKeyExpr, RawContextKey, type IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { ActiveArtifactWorkspace, ArtifactWorkspaceCanEdit, CanvasWorkspace, registerCanvasWorkspace } from '../../canvasEditor/browser/canvasWorkspace.js';
import { registerCanvasEditorContribution } from '../../canvasEditor/browser/canvasEditorExtensions.js';
import { ArtifactWorkspaceId, getArtifactWorkspaceTitle } from '../../artifact/common/artifactWorkspace.js';
import { CanvasEditorMode } from '../../canvasEditor/common/config/canvasEditorConfiguration.js';
import { DesignPrototypeWidget } from './designPrototypeWidget.js';

const HasPrototypeScreens = new RawContextKey<boolean>('sessions.artifacts.prototype.hasScreens', false);

class PrototypeWorkspace extends CanvasWorkspace {
	public static registerToolbarActions(): void {
		const when = ActiveArtifactWorkspace.isEqualTo(ArtifactWorkspaceId.Prototype);
		const menu = { id: Menus.ArtifactFloatingToolbar, group: 'navigation', when };
		const editable = ArtifactWorkspaceCanEdit.isEqualTo(true);
		for (const { run, ...desc } of [
			{
				id: 'sessions.artifacts.prototype.screen', title: localize2('sessions.artifacts.prototype.addScreen', 'Add screen'),
				precondition: editable, menu: { ...menu, order: 0 },
				run: (workspace: PrototypeWorkspace) => workspace.addFrame(390, 844),
			},
			{
				id: 'sessions.artifacts.prototype.preview', title: localize2('sessions.artifacts.prototype.preview', 'Preview flow'),
				precondition: ContextKeyExpr.and(editable, HasPrototypeScreens.isEqualTo(true)), menu: { ...menu, order: 1 },
				run: (workspace: PrototypeWorkspace) => DesignPrototypeWidget.get(workspace.editor)?.showPreview(),
			},
			{
				id: 'sessions.artifacts.prototype.motion', title: localize2('sessions.artifacts.prototype.motion', 'Edit animation'),
				precondition: editable, menu: { ...menu, order: 2 },
				run: (workspace: PrototypeWorkspace) => workspace.editor.setMode(CanvasEditorMode.Motion),
			},
		]) {
			registerAction2(class extends Action2 {
				constructor() { super(desc); }
				override run(_accessor: ServicesAccessor, workspace: unknown) {
					if (workspace instanceof PrototypeWorkspace && workspace.canRun(desc.precondition)) return run(workspace);
				}
			});
		}
	}

	protected override bindToolbarContext(contextKeys: IContextKeyService): () => void {
		const hasScreens = HasPrototypeScreens.bindTo(contextKeys);
		return () => hasScreens.set(this.document.model.value.shapes.some(shape => shape.kind === 'frame' && !shape.component));
	}
}

// The preview and connections also run when the properties pane is closed.
registerCanvasEditorContribution(DesignPrototypeWidget.ID, {
	create(context, instantiation) {
		const kind = context.workingCopy.kind;
		if (kind === ArtifactWorkspaceId.Prototype || kind === ArtifactWorkspaceId.Design) {
			return instantiation.createInstance(DesignPrototypeWidget, context);
		}
		return undefined;
	},
});
PrototypeWorkspace.registerToolbarActions();
registerCanvasProperties(PrototypePropertiesViewPane);

registerCanvasWorkspace({
	id: ArtifactWorkspaceId.Prototype,
	title: getArtifactWorkspaceTitle(ArtifactWorkspaceId.Prototype),
	description: localize('sessions.artifacts.prototype.description', 'Connect screens, define interactions and preview animated flows.'),
	icon: Lxicon.motion,
	help: localize('sessions.artifacts.prototype.help', 'Add screen creates a phone-sized screen. In Prototype properties, select a hotspot, add interactions and choose a trigger, action, destination and transition. Drag a connection handle to another screen, or choose Destination with the keyboard. Flow starting points name separate journeys. Preview flow follows those interactions. Tab focuses hotspots and Enter activates them. Back returns through navigation history; Escape closes the top overlay, then returns to editing. While hovering and While pressing restore the previous state when released. Edit animation opens the object timeline.'),
}, PrototypeWorkspace);
