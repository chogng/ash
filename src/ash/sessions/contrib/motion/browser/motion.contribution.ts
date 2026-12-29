import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize, localize2 } from '../../../../nls.js';
import { CanvasEditorMode } from '../../canvasEditor/common/config/canvasEditorConfiguration.js';
import { registerCanvasDocumentOptions } from '../../canvasEditor/browser/canvasDocumentOptions.js';
import { MotionPropertiesViewPane } from './motionPropertiesView.js';
import { registerCanvasProperties } from '../../canvasEditor/browser/canvasProperties.js';
import { registerCanvasEditorContribution } from '../../canvasEditor/browser/canvasEditorExtensions.js';
import { DesignMotionWidget } from './designMotionWidget.js';
import { registerArtifactStarter } from '../../artifact/browser/artifactWorkspaceRegistry.js';
import { MotionDraft } from './motionDraft.js';
import { MotionEditor } from './motionEditor.js';
import { motionExportActions } from './motionExport.js';
import { renderMotionSvg } from './motionRenderer.js';
import { isMotionFrame, MotionTimeline, visibleMotionLayers } from '../common/motion.js';
import { motionToolView } from '../common/motionToolView.js';

registerArtifactStarter('motion', (owner, services, prompt, draft) => new MotionDraft(owner, services, prompt, draft));

registerCanvasEditorContribution(DesignMotionWidget.ID, {
	mode: {
		id: CanvasEditorMode.Motion, interaction: 'select',
		title: localize2('sessions.design.motionMode', 'Motion'), icon: Lxicon.motionLarge,
		help: () => localize('sessions.design.motionToolsHelp', 'Motion opens an animation timeline: select an object, Add keyframe creates start and end frames, select a keyframe and edit its position, rotation or opacity. Scrub Animation time to add intermediate frames. Duration and Loop apply to the object. Play previews the document with linear interpolation. Animated groups must have their own animation removed before ungrouping.'),
	},
	create: (context, services) => context.workingCopy.kind === 'motion'
		? new MotionEditor(context, services)
		: new DesignMotionWidget(context.ownerDocument, context.workingCopy.model, context.commands),
});

registerCanvasDocumentOptions('motion', {
	share: 'motion',
	toolView: motionToolView,
	sequence: {
		frames: document => document.shapes.some(isMotionFrame) ? new MotionTimeline(document.shapes).shots.map(shot => shot.frame) : undefined,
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
	initialMode: CanvasEditorMode.Motion,
	toolsHelp: () => localize('sessions.motion.toolsHelp', 'Space plays or pauses the film. The left and right arrow keys step one frame at a time. Drag the playhead to scrub, drag the selected scene’s right edge to change its length, or Shift-drag a scene to reorder it. Tweaks edits the words, timing and colors. The scene menu includes keyframes, captions and export.'),
	exportActions: (document, defaults) => [...motionExportActions(document), ...defaults],
});

registerCanvasProperties(MotionPropertiesViewPane);
