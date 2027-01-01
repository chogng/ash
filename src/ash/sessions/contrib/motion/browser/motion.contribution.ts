import { getActiveElement, isHTMLElement } from '../../../../base/browser/dom.js';
import { Keybinding, logicalKey } from '../../../../base/common/keybindings.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize, localize2 } from '../../../../nls.js';
import { AccessibleContentProvider, AccessibleViewProviderId, AccessibleViewType, AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { registerEditorPane } from '../../../../workbench/browser/editor.js';
import { EditorPaneMatch } from '../../../../workbench/browser/parts/editor/editorPane.js';
import { getArtifactTitle } from '../../../../workbench/contrib/sessions/browser/artifact/artifactKindPresentation.js';
import { AgentWindowModeContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { registerArtifactEditorRestorer } from '../../../common/artifactEditors.js';
import { registerArtifactProperties } from '../../artifact/browser/artifactProperties.js';
import { registerArtifactStarter } from '../../artifact/browser/artifactSessionEntry.js';
import { CanvasWorkspaceId } from '../../canvas/common/canvasKinds.js';
import { registerCanvasDocumentOptions } from '../../canvasEditor/browser/canvasDocumentOptions.js';
import { registerCanvasEditorContribution } from '../../canvasEditor/browser/canvasEditorBrowser.js';
import { openCanvasDocument, registerCanvasSource, restoreCanvasEntry } from '../../canvasEditor/browser/canvasEditorCommands.js';
import { CanvasEditorMode } from '../../canvasEditor/common/canvasEditorModes.js';
import { isMotionFrame, MotionTimeline, visibleMotionLayers } from '../common/motion.js';
import { motionToolView } from '../common/motionToolView.js';
import { DesignMotionWidget } from './designMotionWidget.js';
import { MotionDraft } from './motionDraft.js';
import { isMotionResource, MOTION_EDITOR_ID, MotionEditorPane, MotionPropertiesViewPane } from './motionEditorPane.js';
import { motionExports } from './motionExport.js';
import { renderMotionCover } from './motionRenderer.js';
import { renderMotionSvg } from './motionSvgRenderer.js';

export { MotionPropertiesViewPane };

registerArtifactStarter('motion', (owner, services, prompt, draft) => new MotionDraft(owner, services, prompt, draft));

// Design keeps its own keyframe timeline mode on the Design canvas.
registerCanvasEditorContribution(DesignMotionWidget, {
	kind: 'design',
	mode: {
		id: CanvasEditorMode.Motion, interaction: 'select', acceptsAssets: true,
		title: localize2('sessions.design.motionMode', 'Motion'), icon: Lxicon.motionLarge,
		help: () => localize('sessions.design.motionToolsHelp', 'Motion opens an animation timeline: select an object, Add keyframe creates start and end frames, select a keyframe and edit its position, rotation or opacity. Scrub Animation time to add intermediate frames. Duration and Loop apply to the object. Play previews the document with linear interpolation. Animated groups must have their own animation removed before ungrouping.'),
	},
});

registerCanvasSource('motion');
registerCanvasDocumentOptions(CanvasWorkspaceId.Motion, {
	editorId: MOTION_EDITOR_ID,
	publicHtmlLayout: { animate: true },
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
	provideExports: document => motionExports(document),
});

registerEditorPane({
	id: MOTION_EDITOR_ID, name: 'Motion',
	canOpen: input => input.editorId === MOTION_EDITOR_ID && isMotionResource(input.resource) ? EditorPaneMatch.Default : EditorPaneMatch.None,
	create: options => options.instantiationService!.createInstance(MotionEditorPane),
});

registerArtifactEditorRestorer(MOTION_EDITOR_ID, (services, input) => restoreCanvasEntry(services, input));

registerAction2(class OpenMotion extends Action2 {
	constructor() {
		super({
			id: `sessions.artifacts.open.${CanvasWorkspaceId.Motion}`,
			title: localize2('sessions.artifacts.openMode', 'Open {0}', getArtifactTitle(CanvasWorkspaceId.Motion)),
			f1: true, precondition: AgentWindowModeContext.isEqualTo('chat'),
		});
	}
	override async run(accessor: ServicesAccessor): Promise<void> {
		if (accessor.get(IContextKeyService).getValue(AgentWindowModeContext.key) !== 'chat') return;
		await openCanvasDocument(accessor, CanvasWorkspaceId.Motion);
	}
});

registerArtifactProperties(MotionPropertiesViewPane);

function focusedMotionEditor(accessor: ServicesAccessor) {
	const active = getActiveElement(accessor.get(ILayoutService).activeContainer.ownerDocument);
	const pane = isHTMLElement(active) ? MotionEditorPane.getFocused(active) : undefined;
	return pane?.isVisible() ? pane.activeEditor : undefined;
}

const motionHistoryWhen = ContextKeyExpr.has('sessionsMotionHistoryActive');
for (const [id, title, shiftKey, secondary] of [
	['undo', localize2('sessions.motion.undo', 'Undo'), false, undefined],
	['redo', localize2('sessions.motion.redo', 'Redo'), true, [Keybinding.single(logicalKey('y', { primaryKey: true }))]],
] as const) {
	registerAction2(class extends Action2 {
		constructor() {
			super({
				id: `sessions.motion.${id}`, title, precondition: motionHistoryWhen,
				keybinding: { primary: Keybinding.single(logicalKey('z', { primaryKey: true, shiftKey })), secondary: secondary ? [...secondary] : undefined, when: motionHistoryWhen, priority: 1000 },
			});
		}
		override run(accessor: ServicesAccessor): void {
			focusedMotionEditor(accessor)?.[id]();
		}
	});
}

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'sessions.motion.save', title: localize2('sessions.motion.save', 'Save motion'), precondition: motionHistoryWhen,
			keybinding: { primary: Keybinding.single(logicalKey('s', { primaryKey: true })), when: motionHistoryWhen, priority: 1000 },
		});
	}
	override run(accessor: ServicesAccessor): Promise<void> | undefined {
		return focusedMotionEditor(accessor)?.save();
	}
});

for (const type of [AccessibleViewType.Help, AccessibleViewType.View]) {
	AccessibleViewRegistry.register({
		type, priority: 95, name: `sessionsMotion${type}`,
		when: ContextKeyExpr.has('sessionsMotionFocused'),
		getProvider: (_accessor, focused) => {
			if (!isHTMLElement(focused)) return undefined;
			const pane = MotionEditorPane.getFocused(focused);
			if (!pane) return undefined;
			return new AccessibleContentProvider(AccessibleViewProviderId.Artifacts, { type },
				() => type === AccessibleViewType.Help ? pane.getAccessibilityHelp() : pane.getAccessibleContent(),
				() => focused.focus(), AccessibilityVerbositySettingId.Artifacts);
		},
	});
}
