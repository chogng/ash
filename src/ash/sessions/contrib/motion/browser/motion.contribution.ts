import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize, localize2 } from '../../../../nls.js';
import { CanvasEditorMode } from '../../canvasEditor/common/config/canvasEditorConfiguration.js';
import { registerCanvasDocumentOptions } from '../../canvasEditor/browser/canvasDocumentOptions.js';
import { MotionPropertiesViewPane } from './motionPropertiesView.js';
import { registerCanvasProperties } from '../../canvasEditor/browser/canvasProperties.js';
import { registerCanvasEditorContribution } from '../../canvasEditor/browser/canvasEditorExtensions.js';
import { DesignMotionWidget } from './designMotionWidget.js';

registerCanvasEditorContribution(DesignMotionWidget.ID, {
	mode: {
		id: CanvasEditorMode.Motion, interaction: 'select',
		title: localize2('sessions.design.motionMode', 'Motion'), icon: Lxicon.motionLarge,
		help: () => localize('sessions.design.motionToolsHelp', 'Motion opens an animation timeline: select an object, Add keyframe creates start and end frames, select a keyframe and edit its position, rotation or opacity. Scrub Animation time to add intermediate frames. Duration and Loop apply to the object. Play previews the document with linear interpolation. Animated groups must have their own animation removed before ungrouping.'),
	},
	create: ({ ownerDocument, workingCopy, commands }) => new DesignMotionWidget(ownerDocument, workingCopy.model, commands),
});

registerCanvasDocumentOptions('motion', {
	share: 'motion',
	untitled: localize2({ bundle: 'ash.artifacts', key: 'untitledMotion' }, 'Untitled motion'),
	initialMode: CanvasEditorMode.Motion,
});

registerCanvasProperties(MotionPropertiesViewPane);
