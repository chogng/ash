import { rectangle, ellipse } from '../../canvasEditor/browser/canvasShapeDefinitions.js';
import { type ICanvasModeProperties, registerCanvasEditorContribution } from '../../canvasEditor/browser/canvasEditorBrowser.js';
import type { CanvasEditorWidget } from '../../canvasEditor/browser/widget/canvasEditorWidget.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { registerCanvasAction, registerCanvasTextTool } from '../../canvasEditor/browser/controller/canvasActions.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize, localize2 } from '../../../../nls.js';
import { CanvasEditorMode, CanvasTool } from '../../canvasEditor/common/canvasEditorModes.js';
import { registerCanvasAskActions } from '../../canvasEditor/browser/controller/canvasAskActions.js';
import { registerCanvasSource, registerCanvasWorkspace } from '../../canvasEditor/browser/canvasEditorCommands.js';
import { CanvasWorkspace } from '../../canvasEditor/browser/canvasWorkspace.js';
import { CanvasWorkspaceId } from '../../canvas/common/canvasKinds.js';
import { canvasShapeCommand, canvasToolCommands, canEditCanvas, currentTool } from '../../canvasEditor/browser/canvasEditorActions.js';
import { MenuRegistry } from '../../../../platform/actions/common/actions.js';
import type { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { CanvasPropertiesViewPane, registerCanvasProperties } from '../../canvasEditor/browser/canvasPropertiesView.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { registerCanvasObjectAction } from '../../canvasEditor/browser/controller/canvasObjectActions.js';
import { canvasObjectType, canvasObjectWorkspace } from '../../canvasEditor/browser/widget/canvasObjectContext.js';
import { DesignMotionWidget } from './designMotionWidget.js';
import { registerArtifactStarter } from '../../artifact/browser/artifactSessionEntry.js';
import { MotionDraft } from './motionDraft.js';
import { MotionEditor, motionSceneMenu } from './motionEditor.js';
import { motionExports } from './motionExport.js';
import { renderMotionCover } from './motionRenderer.js';
import { renderMotionSvg } from './motionSvgRenderer.js';
import { isMotionFrame, MotionTimeline, visibleMotionLayers } from '../common/motion.js';
import { motionToolView } from '../common/motionToolView.js';

registerArtifactStarter('motion', (owner, services, prompt, draft) => new MotionDraft(owner, services, prompt, draft));

registerCanvasEditorContribution(MotionEditor, { kind: 'motion' });
registerCanvasEditorContribution(DesignMotionWidget, {
	kind: 'design',
	mode: {
		id: CanvasEditorMode.Motion, interaction: 'select', acceptsAssets: true,
		title: localize2('sessions.design.motionMode', 'Motion'), icon: Lxicon.motionLarge,
		help: () => localize('sessions.design.motionToolsHelp', 'Motion opens an animation timeline: select an object, Add keyframe creates start and end frames, select a keyframe and edit its position, rotation or opacity. Scrub Animation time to add intermediate frames. Duration and Loop apply to the object. Play previews the document with linear interpolation. Animated groups must have their own animation removed before ungrouping.'),
	},
});

registerCanvasAskActions('motion', {
	context: (editor, selected) => ({
		title: editor.getContribution(MotionEditor)?.describeSelection(selected),
	}),
});
const shapes = [rectangle, ellipse];
const sceneTools = [
	canvasToolCommands.get(CanvasTool.Select)!,
	...shapes.map(shape => {
		const command = canvasShapeCommand(shape);
		return { ...command, icon: command.icon ?? Lxicon.circleLarge, toggled: ContextKeyExpr.and(currentTool.isEqualTo(CanvasTool.Shape), command.toggled) };
	}),
	canvasToolCommands.get(CanvasTool.Pen)!,
	canvasToolCommands.get(CanvasTool.Text)!,
];
for (const [order, command] of sceneTools.entries()) {
	MenuRegistry.appendMenuItem(motionSceneMenu, {
		command, group: 'navigation_1', order, when: canEditCanvas.isEqualTo(true),
	});
}
registerCanvasAction({
	id: 'sessions.motion.scene.return', title: localize2('sessions.motion.return', 'Back to film'), icon: Lxicon.motionLarge,
	precondition: canvasObjectWorkspace.isEqualTo('motion'),
	menu: [
		{ id: Menus.CanvasContext, group: 'navigation', order: 0, when: canvasObjectWorkspace.isEqualTo('motion') },
		{ id: motionSceneMenu, group: 'navigation_2', order: 0 },
	],
}, editor => editor.getContribution(MotionEditor)?.returnToFilm(), 'editor');

registerCanvasObjectAction({
	id: 'sessions.motion.object.keyframes', title: localize2('sessions.motion.keyframes', 'Edit keyframes'), icon: Lxicon.motionLarge,
	group: 'navigation_1', order: 4, contextMenu: { group: 'navigation', order: 0 }, when: ContextKeyExpr.and(canvasObjectWorkspace.isEqualTo('motion'), ContextKeyExpr.notEquals(canvasObjectType.key, 'multiple')),
}, (editor) => editor.getContribution(MotionEditor)?.editSelectedKeyframes());

registerCanvasTextTool('motion', {
	id: 'sessions.motion.text.showTimeline', title: localize2('sessions.design.motionMode', 'Motion'), icon: Lxicon.motionLarge,
}, bar => {
	bar.context.finishEditing();
	bar.context.setMode(CanvasEditorMode.Motion);
	bar.context.focus();
});

class MotionWorkspace extends CanvasWorkspace {
	protected override createModeContent(instantiation: IInstantiationService): void {
		const ensureToolbar = () => {
			if (this.toolbar || this.editor.presentedFrame) return;
			this.mountBottomToolbar(instantiation, {
				menuId: motionSceneMenu,
				ariaLabel: () => localize('sessions.motion.sceneEditor', 'Motion scene'),
				useToolActions: false,
			});
		};
		this._register(this.editor.onDidChangeView(ensureToolbar));
		ensureToolbar();
	}
}

registerCanvasSource('motion');
registerCanvasWorkspace(CanvasWorkspaceId.Motion, {
	shapes,
	workspace: { ctor: MotionWorkspace, help: localize('sessions.motion.sceneHelp', 'Choose a scene in the storyboard to edit its artwork or keyframes. Back to film returns to playback.') },
	publicHtmlLayout: { animate: true },
	assetDropTarget: 'editor',
	toolView: motionToolView,
	sequence: {
		frames: document => new MotionTimeline(document.shapes).shots.map(shot => shot.frame),
		preview: renderMotionCover,
		render: renderMotionSvg,
	},
	untitled: localize2({ bundle: 'ash.artifacts', key: 'untitledMotion' }, 'Untitled motion'),
	suggestTitle: document => {
		const first = document.shapes.find(isMotionFrame);
		if (!first || first.visible === false) return undefined;
		const [title, line] = visibleMotionLayers(first.children).filter(shape => shape.kind === 'text');
		if (!title?.text.trim()) return undefined;
		const second = line && Math.abs(line.x - title.x) < 4 && line.fontSize >= title.fontSize * 0.8 && line.y > title.y;
		const separator = /\p{Script=Han}/u.test(title.text) ? '' : ' ';
		return (second ? title.text + separator + line.text : title.text).replace(/\s+/g, ' ').trim().replace(/[.。]$/u, '').slice(0, 100);
	},
	toolsHelp: () => localize('sessions.motion.toolsHelp', 'Space plays or pauses the film. The left and right arrow keys step one frame at a time. Drag the playhead to scrub, drag the selected scene’s right edge to change its length, or Shift-drag a scene to reorder it. Tweaks edits the words, timing and colors. The scene menu includes keyframes, captions and export.'),
	provideExports: (document, editor) => motionExports(document, editor?.currentMode === CanvasEditorMode.Motion ? editor.getContribution(MotionEditor) : undefined),
});

export class MotionPropertiesViewPane extends CanvasPropertiesViewPane {
	public static readonly properties = {
		kind: 'motion',
		title: 'Motion properties', localizationKey: { bundle: 'ash', key: 'sessions.artifacts.motion.properties' },
	} as const;

	protected override getModeProperties(editor: CanvasEditorWidget): ICanvasModeProperties | undefined {
		return editor.modeProperties;
	}
}

registerCanvasProperties(MotionPropertiesViewPane);
