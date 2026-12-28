import { localize, localize2 } from '../../../../nls.js';
import { creationIcons } from '../../../../workbench/contrib/sessions/browser/artifact/artifactKindPresentation.js';
import { ArtifactWorkspaceId, getArtifactWorkspaceTitle } from '../../artifact/common/artifactWorkspace.js';
import { registerCanvasDocument } from '../../canvasEditor/browser/canvasCatalog.js';
import { registerCanvasDocumentOptions } from '../../canvasEditor/browser/canvasDocumentOptions.js';
import { registerCanvasEditorContribution } from '../../canvasEditor/browser/canvasEditorExtensions.js';
import { registerCanvasProperties } from '../../canvasEditor/browser/canvasProperties.js';
import { registerCanvasWorkspace } from '../../canvasEditor/browser/canvasWorkspace.js';
import { SlidesTools } from './slidesTools.js';
import { SlidesWorkspace } from './slidesWorkspace.js';
import './slidesActions.js';
import './slidesViewActions.js';

registerCanvasDocumentOptions('slides', {
	pageView: {
		backgroundLabels: () => ({
			color: localize('sessions.artifacts.slides.background', 'Slide background'),
			value: localize('sessions.artifacts.slides.backgroundColor', 'Slide background color'),
			opacity: localize('sessions.artifacts.slides.backgroundOpacity', 'Slide background opacity (%)'),
		}),
		propertiesHelp: () => localize('sessions.artifacts.slides.propertiesHelp', 'With no selection, Slide background changes the current slide. Select an object to edit its position, size, appearance and effects. Typography and Image crop appear for text and images. Use Tab to move between fields. Press Enter or Space on a section heading to expand or collapse it. Export saves the slides as SVG without speaker notes.'),
	},
	share: 'presentation',
	suggestTitle: document => document.shapes.find(shape => shape.kind === 'frame' && shape.name?.trim())?.name,
	toolsHelp: () => localize('sessions.artifacts.slides.toolsHelp', 'The bottom toolbar inserts shapes, tables and media on the current slide. Press I or choose Import image from the slide menu to fill an image placeholder or insert an image on this slide. Right-click or press Shift+F10 to open the menu for the slide or selection. Choose Text <keybinding:sessions.artifacts.slides.text>, then click to type or drag to draw a text box. Select a text box or a range of text to change style, size, color, lists and alignment, insert a link, add a comment or open text properties from the floating toolbar. Open Assets or choose From library under Insert media. Drag a saved asset onto the slide or activate its card to insert a copy. Drop an image on another image to replace it. Choose a collection and pin it to this presentation to see it first when Assets reopens. Switching collections leaves the pin in place. The presentation chat uses the pinned collection by default. Type @ to choose collections, images or text for a single message. In Shape tools, use the arrow keys and press Enter to insert a shape. Escape closes the menu. The main button inserts another copy of the last shape. Drag a corner of a selected object to resize it. Hold Shift to keep its proportions. Text boxes keep their font size. Tables and other groups always resize proportionally. The floating toolbar changes fill, stacking order and alignment, opens shape comments or shows shape properties. In a comment, Enter posts and Shift+Enter inserts a new line. Select a comment marker to reopen the thread. Objects can be dragged off the slide and back. To draw a shape, use a keyboard shortcut for Rectangle <keybinding:sessions.artifacts.slides.rectangle>, Rounded rectangle <keybinding:sessions.artifacts.slides.roundedRectangle>, Ellipse <keybinding:sessions.artifacts.slides.ellipse>, Line <keybinding:sessions.artifacts.slides.line> or Connector <keybinding:sessions.artifacts.slides.connector>, then click or drag on the slide. Escape returns to selection. Ask Ash adds the selected content or current slide text to the chat draft.'),
	packageRequiredMessage: localize2('sessions.artifacts.slides.openPackage', 'Choose an Ash Slides file package (.ash-design).'),
	copy: {
		title: localize2('sessions.artifacts.slides.exportCopy', 'Export editable copy'),
		filename: 'slides.ash-design',
		message: name => localize('sessions.design.exported', 'Exported {0}', name),
	},
});

registerCanvasEditorContribution(SlidesTools.ID, {
	create: (context, services) => context.workingCopy.kind === 'slides' ? services.createInstance(SlidesTools, context) : undefined,
});

registerCanvasProperties({
	kind: ArtifactWorkspaceId.Slides,
	title: 'Slide properties', localizationKey: { bundle: 'ash', key: 'sessions.artifacts.slides.properties' },
	preset: 'basic',
});

registerCanvasWorkspace({
	id: ArtifactWorkspaceId.Slides,
	title: getArtifactWorkspaceTitle(ArtifactWorkspaceId.Slides),
	description: localize('sessions.artifacts.slides.description', 'Build a slide deck, arrange pages and present your work.'),
	icon: creationIcons.slides,
	help: localize('sessions.artifacts.slides.help', 'Choose Title, Bullets, Image + caption or Blank for the first slide. Add slide creates a 16:9 slide with six layouts to choose from below the canvas. Select a thumbnail to switch slides. In narrow editors or when Slide thumbnails is off in View, use the arrows to change slides. Hover over the marks between them to preview thumbnails. View also offers a grid, speaker notes, rulers and zoom. Fit the slide <keybinding:sessions.artifacts.slides.fit> centers the page as the window changes. In fit mode, scroll up or down on the canvas to change slides. The canvas context menu offers Move slide earlier and Move slide later. Undo restores the previous order. During a presentation, scroll or use Left and Right to change slides and press Escape to return to editing.'),
}, SlidesWorkspace);

registerCanvasDocument('slides', () => getArtifactWorkspaceTitle(ArtifactWorkspaceId.Slides));
