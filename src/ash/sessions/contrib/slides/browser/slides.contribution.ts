import { standardShapes } from '../../canvasEditor/browser/canvasShapeDefinitions.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize, localize2 } from '../../../../nls.js';
import { creationIcons } from '../../../../workbench/contrib/sessions/browser/artifact/artifactKindPresentation.js';
import { registerAssetFileHandler, type AssetFilePreview } from '../../assets/browser/assetEditor.js';
import { canvasLinkTargets, openCanvasPage, registerCanvasFrameLinks } from '../../canvasEditor/browser/canvasFrameNavigator.js';
import type { CanvasShape } from '../../canvas/common/model/canvasDocument.js';
import { canvasObjectLink, relativePageHref, relativePages, type RelativePage } from '../../canvas/common/model/canvasInteractions.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { CanvasWorkspaceId } from '../../canvas/common/canvasKinds.js';
import { registerCanvasEditorContribution } from '../../canvasEditor/browser/canvasEditorBrowser.js';
import { registerCanvasProperties } from '../../canvasEditor/browser/canvasPropertiesView.js';
import { registerCanvasSource, registerCanvasWorkspace } from '../../canvasEditor/browser/canvasEditorCommands.js';
import { CanvasTextToolbar } from '../../canvasEditor/browser/widget/canvasTextToolbar.js';
import { SlidesPropertiesViewPane } from './slidesPropertiesView.js';
import { SlidesTools } from './slidesTools.js';
import { SlidesWorkspace } from './slidesWorkspace.js';
import { slideCover } from '../common/slideCover.js';
import { slidesPages } from './slidesPages.js';
import { registerSlideShapes, slidesExports } from './slidesActions.js';

const slideTextPresets = [
	{ label: localize('sessions.artifacts.slides.layoutTitle', 'Title'), fontSize: 84, fontWeight: 700 },
	{ label: localize('sessions.design.preset.heading', 'Heading'), fontSize: 44, fontWeight: 700 },
	{ label: localize('sessions.artifacts.slides.textBody', 'Body'), fontSize: 30, fontWeight: 400 },
	{ label: localize('sessions.artifacts.slides.textCaption', 'Caption'), fontSize: 16, fontWeight: 400 },
];

// Preserve the original Slides commands for callers holding a toolbar action.
for (const name of ['bold', 'italic', 'underline', 'strikethrough', 'bullet', 'number', 'left', 'center', 'right', 'justify', 'link', 'comment']) {
	const id = name === 'comment' ? 'sessions.artifacts.slides.comment' : 'slides.text.' + name;
	CommandsRegistry.register(id, (accessor, target) => {
		if (target instanceof CanvasTextToolbar && target.context.workingCopy.kind === 'slides') {
			return accessor.get(ICommandService).executeCommand('sessions.design.text.' + name, target);
		}
		return undefined;
	});
}

const relativeLabels: Record<RelativePage, string> = {
	next: localize('sessions.artifacts.links.nextSlide', 'Next slide'),
	previous: localize('sessions.artifacts.links.previousSlide', 'Previous slide'),
	first: localize('sessions.artifacts.links.firstSlide', 'First slide'),
	last: localize('sessions.artifacts.links.lastSlide', 'Last slide'),
};

function firstVisibleText(shapes: readonly CanvasShape[]): string | undefined {
	for (const shape of shapes) {
		if (shape.visible === false || shape.opacity === 0) continue;
		if (shape.kind === 'text' && shape.text.trim()) return shape.text.trim();
		if (shape.kind === 'frame' || shape.kind === 'group') {
			const text = firstVisibleText(shape.children);
			if (text) return text;
		}
	}
	return undefined;
}

canvasLinkTargets.register({
	id: 'slides.navigation', label: localize('sessions.artifacts.links.navigation', 'Navigation'), order: 10,
	when: editor => editor.workingCopy.kind === 'slides' && !!editor.currentPage,
	provide: editor => relativePages.map(page => {
		const href = relativePageHref(page);
		const icon = page === 'next' || page === 'last' ? Lxicon.arrowRight : Lxicon.arrowLeft;
		return { href, label: relativeLabels[page], icon, open: () => openCanvasPage(editor, href) };
	}),
});
registerCanvasFrameLinks('slides', localize('sessions.artifacts.links.slides', 'Slides'), (frame, index) => {
	const description = frame.name?.trim() || firstVisibleText(frame.children);
	return { label: localize('sessions.artifacts.slides.number', 'Slide {0}', index + 1), description: description?.split(/\r?\n/u)[0].slice(0, 100) };
});

registerCanvasSource(CanvasWorkspaceId.Slides);
const shapes = standardShapes;
registerSlideShapes(shapes);
registerCanvasWorkspace(CanvasWorkspaceId.Slides, {
	shapes,
	workspace: {
		ctor: SlidesWorkspace,
		help: localize('sessions.artifacts.slides.help', 'Choose Title, Bullets, Image + caption or Blank for the first slide. Add slide creates a 16:9 slide with six layouts to choose from below the canvas. Select a thumbnail to switch slides. In narrow editors or when Slide thumbnails is off in View, use the arrows to change slides. Hover over the marks between them to preview thumbnails. View also offers a grid, speaker notes, rulers and zoom. Fit the slide <keybinding:sessions.artifacts.slides.fit> centers the page as the window changes. In fit mode, scroll up or down on the canvas to change slides. The canvas context menu offers Move slide earlier and Move slide later. Undo restores the previous order. During a presentation, scroll or use Left and Right to change slides. Select Slide thumbnails to jump to a slide. Escape closes the grid or exits full screen before returning to editing. Close preview returns directly to editing.'),
	},
	editableObjectLink: canvasObjectLink,
	designSystems: true,
	provideExports: (document, editor) => slidesExports(document, () => editor?.currentPage?.id),
	pageView: {
		cover: slideCover,
		createPageReader: async (services, id) => (await import('./slidesImportExport.js')).createPresentationReader(services, id),
		textPresets: slideTextPresets,
		backgroundLabels: () => ({
			color: localize('sessions.artifacts.slides.background', 'Slide background'),
			value: localize('sessions.artifacts.slides.backgroundColor', 'Slide background color'),
			opacity: localize('sessions.artifacts.slides.backgroundOpacity', 'Slide background opacity (%)'),
		}),
		propertiesHelp: () => localize('sessions.artifacts.slides.propertiesHelp', 'With no selection, Slide background changes the current slide. Select a layer or canvas object to edit text, size, layout, appearance and effects. Use the arrow keys to navigate Layers or resize the list at its separator. In Animate, use Add animation to choose an effect, then set its trigger and timing. Type reverses the current effect. If the object already has a later exit, selecting Exit pauses it and selecting Entrance restores it. To add, edit or remove a separate exit, select the object and choose Ask Ash. For example, ask “Remove only the exit and keep the entrance.” Remove animation clears both effects. Use Alt+Up or Alt+Down to reorder animations. During presentation, click or press Right Arrow to advance a group and Left Arrow to go back. Use Tab to move between fields. Press Enter or Space on a section heading to expand or collapse it. PPTX includes speaker notes. PDF includes all visible slides. PNG saves only the current slide.'),
	},
	publicHtmlLayout: slidesPages,
	suggestTitle: document => document.shapes.find(shape => shape.kind === 'frame' && shape.name?.trim())?.name,
	toolsHelp: () => localize('sessions.artifacts.slides.toolsHelp', 'The bottom toolbar has tools for drawing shapes and inserting tables and media. Press I or choose Import image from the slide menu to fill an image placeholder or insert an image on this slide. Right-click or press Shift+F10 to open the menu for the slide or selection. Choose Text <keybinding:sessions.artifacts.slides.text>, then click to type or drag to draw a text box. Select a text box or a range of text to change style, size, color, lists and alignment, insert a link, add a comment or open text properties from the floating toolbar. Open Assets or choose From library under Insert media. Drag a saved asset onto the slide or activate its card to insert a copy. Drop an image on another image to replace it. Choose a folder and pin it to this presentation to see it first when Assets reopens. Switching folders leaves the pin in place. The presentation chat uses the pinned folder by default. Type @ to choose folders, images or text for a single message. In Shape tools, use the arrow keys and press Enter to choose a shape. Escape closes the menu. Activate the shape button, then click on the slide to place the shape or drag to set its size. Drag a corner of a selected object to resize it. Hold Shift to keep its proportions. Text boxes keep their font size. Tables and other groups always resize proportionally. The floating toolbar changes fill, stacking order and alignment, opens shape comments or shows shape properties. In a comment, Enter posts and Shift+Enter inserts a new line. Select a comment marker to reopen the thread. Objects can be dragged off the slide and back. To draw a shape, use a keyboard shortcut for Rectangle <keybinding:sessions.artifacts.slides.rectangle>, Rounded rectangle <keybinding:sessions.artifacts.slides.roundedRectangle>, Ellipse <keybinding:sessions.artifacts.slides.ellipse>, Line <keybinding:sessions.artifacts.slides.line> or Connector <keybinding:sessions.artifacts.slides.connector>, then click or drag on the slide. Escape returns to selection. Ask Ash on the bottom toolbar opens a message box. Enter sends to the presentation chat. Escape hides the box. Ask Ash in the context menu adds the selection or current slide text to the chat draft.'),
});

registerCanvasEditorContribution(SlidesTools, { kind: 'slides' });

registerCanvasProperties(SlidesPropertiesViewPane);

const presentationPreview: AssetFilePreview = {
	layout: 'frame',
	render: async (services, file, owner, signal) => (await import('./slidesImportExport.js')).presentationThumbnail(services, file, owner, signal),
};

registerAssetFileHandler({
	icon: creationIcons.slides,
	matches: file => /\.pptx$/iu.test(file.fileName) || file.blob.type === 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
	preview: presentationPreview,
	open: async (services, file, signal) => (await import('./slidesImportExport.js')).openPresentation(services, file, signal),
	beforeRemove: async (services, file) => (await import('./slidesImportExport.js')).finishPresentationImport(services, file.id),
});

registerAssetFileHandler({
	icon: creationIcons.slides,
	matches: file => /\.ppt$/iu.test(file.fileName) || file.blob.type === 'application/vnd.ms-powerpoint',
	preview: presentationPreview,
});
