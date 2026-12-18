import { CanvasEditorMode } from '../../../canvasEditor/common/config/canvasEditorConfiguration.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { registerCanvasEditorContribution } from '../../../canvasEditor/browser/canvasEditorExtensions.js';
import { DesignCodeWidget } from './designCodeWidget.js';
import { localize, localize2 } from '../../../../../nls.js';

registerCanvasEditorContribution(DesignCodeWidget.ID, {
	mode: {
		id: CanvasEditorMode.Code, interaction: 'none',
		title: localize2('sessions.design.codeMode', 'Code'), icon: Lxicon.code,
		help: () => localize('sessions.design.codeToolsHelp', 'Code shows generated HTML/CSS/SVG, CSS keyframes and editable JSON with object IDs. Export code saves a runnable HTML file; it does not mark the design as saved.'),
	},
	create: context => new DesignCodeWidget(context),
});
