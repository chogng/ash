import { logicalKey, physicalKey, type KeybindingChord } from '../../../../base/common/keybindings.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize, localize2 } from '../../../../nls.js';
import { type IAction2Options, type MenuId, MenusRegistry } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { registerCanvasAskActions } from '../../canvasEditor/browser/controller/canvasAskActions.js';
import type { CanvasPageExportFormat } from '../../canvasEditor/browser/canvasDocumentOptions.js';
import { registerCanvasObjectAction } from '../../canvasEditor/browser/controller/canvasObjectActions.js';
import { canvasObjectType, canvasObjectWorkspace } from '../../canvasEditor/browser/widget/canvasObjectContext.js';
import { ICanvasWorkingCopyService } from '../../canvasEditor/browser/canvasWorkingCopyService.js';
import { CanvasWorkspace, registerCanvasWorkspaceAction } from '../../canvasEditor/browser/canvasWorkspace.js';
import { CanvasTool } from '../../canvasEditor/common/canvasKinds.js';
import { isArtifactWebLink } from '../../artifact/common/artifactWebLink.js';
import { canvasShortcut } from '../../canvasEditor/browser/canvasEditorActions.js';
import { slideShapes, type SlideShape } from './slideShapes.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { SlidesToolContext } from './slidesTools.js';
import { SlidesActive, type SlidesView, SlidesViewContext } from './slidesView.js';
import { SlidesWorkspace, HasActiveSlide, SlidesEditable, SlidesPageContext } from './slidesWorkspace.js';
import { OPEN_SESSIONS_KEYBOARD_SHORTCUTS_COMMAND_ID } from '../../../common/sessionCommands.js';

registerCanvasWorkspaceAction(SlidesWorkspace, {
	id: 'sessions.artifacts.slides.add', title: localize2('sessions.artifacts.slides.add', 'Add slide'), icon: Lxicon.addLarge,
	precondition: SlidesEditable,
	menu: [
		{ id: Menus.ArtifactEditorToolbar, group: 'navigation', when: HasActiveSlide, order: -3 },
		{ id: Menus.CanvasContext, group: 'navigation', order: 0, when: HasActiveSlide },
	],
}, workspace => workspace.addSlide());

registerCanvasWorkspaceAction(SlidesWorkspace, {
	id: 'sessions.artifacts.slides.present', title: localize2('sessions.artifacts.slides.present', 'Present'), icon: Lxicon.play,
	precondition: ContextKeyExpr.and(SlidesEditable, SlidesPageContext.HasSlides.isEqualTo(true)),
	menu: { id: Menus.ArtifactEditorToolbar, group: 'navigation', when: SlidesActive, order: 2 },
}, workspace => workspace.present());

async function insertVideoLink(workspace: SlidesWorkspace, accessor: ServicesAccessor): Promise<void> {
	const target = workspace.pages.selectedFrame;
	const input = accessor.get(IQuickInputService);
	const url = await input.input({
		title: localize('sessions.artifacts.slides.videoLinkPrompt', 'Enter a video URL to open during the presentation.'),
		validateInput: async value => isArtifactWebLink(value) ? undefined : localize('sessions.artifacts.canvas.invalidUrl', 'Enter an HTTP or HTTPS URL.'),
	});
	if (!isArtifactWebLink(url) || !target || workspace.isDisposed || workspace.pages.selectedFrame !== target || !workspace.tools.enabled) return;
	workspace.tools.insertLink(url);
}

async function insertArtifact(workspace: SlidesWorkspace, accessor: ServicesAccessor): Promise<void> {
	const target = workspace.pages.selectedFrame;
	const input = accessor.get(IQuickInputService);
	const copies = accessor.get(ICanvasWorkingCopyService);
	const artifacts = await copies.listArtifacts();
	if (!target || workspace.isDisposed || workspace.pages.selectedFrame !== target || !workspace.tools.enabled) return;
	const current = workspace.tools.context.workingCopy.resource.toString();
	const documents = [
		...copies.managedDocuments.filter(copy => !copy.artifactKind && copy.model.value.shapes.length),
		...artifacts.filter(entry => entry.hasContent),
	].filter(item => item.resource.toString() !== current);
	using store = new DisposableStore();
	const picker = store.add(input.createQuickPick<{ label: string; index: number; }>());
	picker.items = documents.map((copy, index) => ({ label: copy.name, index }));
	picker.placeholder = picker.ariaLabel = documents.length
		? localize('sessions.artifacts.slides.pickArtifact', 'Insert a snapshot of a canvas artifact')
		: localize('sessions.artifacts.slides.noArtifacts', 'No other canvas artifacts have content yet.');
	const picked = await new Promise<number | undefined>(resolve => {
		store.add(picker.onDidAccept(() => { resolve((picker.selectedItems[0] ?? picker.activeItems[0])?.index); picker.hide(); }));
		store.add(picker.onDidHide(() => resolve(undefined)));
		picker.show();
	});
	if (picked !== undefined && !workspace.isDisposed && workspace.pages.selectedFrame === target) {
		using reference = await copies.acquire(documents[picked].resource);
		if (reference && !workspace.isDisposed && workspace.pages.selectedFrame === target && workspace.tools.enabled) {
			await workspace.tools.insertSnapshot(reference.object);
		}
	}
}

interface SlideAction extends Pick<IAction2Options, 'id' | 'title' | 'icon' | 'toggled' | 'precondition'> {
	readonly key?: KeybindingChord;
	run(workspace: SlidesWorkspace, accessor: ServicesAccessor, source: 'menu' | 'shortcut'): unknown;
}

function slideShortcut(key: KeybindingChord, ...secondary: KeybindingChord[]) {
	return { ...canvasShortcut(key, ...secondary), priority: 1000 };
}

function registerSlideAction(menu: MenuId, order: number, action: SlideAction): void {
	registerCanvasWorkspaceAction(SlidesWorkspace, {
		id: 'sessions.artifacts.slides.' + action.id, title: action.title, icon: action.icon, toggled: action.toggled,
		precondition: ContextKeyExpr.and(SlidesEditable, action.precondition),
		menu: { id: menu, group: menu === Menus.CanvasContext ? '2_organize' : 'navigation', order, when: HasActiveSlide },
		keybinding: action.key && slideShortcut(action.key),
	}, (workspace, accessor, fromShortcut) => {
		if (workspace.tools.enabled) return action.run(workspace, accessor, fromShortcut ? 'shortcut' : 'menu');
		return undefined;
	});
}

const toolbar = Menus.ArtifactFloatingToolbar;
registerSlideAction(toolbar, 0, {
	id: 'text', title: localize2('sessions.design.text', 'Text'), icon: Lxicon.text, key: logicalKey('t'),
	toggled: SlidesToolContext.Tool.isEqualTo(CanvasTool.Text), run: workspace => workspace.tools.activate('text'),
});
MenusRegistry.appendMenuItem(toolbar, {
	when: HasActiveSlide, group: 'navigation', order: 1, submenu: Menus.SlidesMedia,
	title: localize2('sessions.artifacts.whiteboard.insertMedia', 'Insert media'), icon: Lxicon.image,
});
registerSlideAction(toolbar, 2, {
	id: 'table', title: localize2('sessions.artifacts.whiteboard.table', 'Table'), icon: Lxicon.sheets,
	run: workspace => workspace.tools.insertTable(),
});
MenusRegistry.appendMenuItem(toolbar, {
	when: HasActiveSlide, group: 'navigation', order: 3, submenu: Menus.SlidesShapes,
	title: localize2('sessions.design.shapeTools', 'Shape tools'), icon: Lxicon.square, isSplitButton: true,
});
registerCanvasAskActions('slides', {
	when: HasActiveSlide,
	toolbar: { id: toolbar, group: 'navigation', order: 4, when: SlidesActive },
	context: editor => {
		const slide = editor.currentPage;
		if (!slide) return {};
		const pages = editor.workingCopy.model.value.shapes.filter(shape => shape.kind === 'frame');
		return {
			title: localize('sessions.artifacts.pageNumber', 'Page {0}', pages.indexOf(slide) + 1),
			objects: [slide], attachment: { kind: 'slideSelection', data: { slideId: slide.id } },
		};
	},
});

registerSlideAction(Menus.CanvasContext, 1, {
	id: 'earlier', title: localize2('sessions.artifacts.slides.earlier', 'Move slide earlier'),
	precondition: SlidesPageContext.CanMoveEarlier.isEqualTo(true), run: workspace => workspace.reorder(-1),
});
registerSlideAction(Menus.CanvasContext, 2, {
	id: 'later', title: localize2('sessions.artifacts.slides.later', 'Move slide later'),
	precondition: SlidesPageContext.CanMoveLater.isEqualTo(true), run: workspace => workspace.reorder(1),
});

registerCanvasWorkspaceAction(SlidesWorkspace, {
	id: 'sessions.artifacts.slides.object.copyLink', title: localize2('sessions.artifacts.slides.copyLink', 'Copy link to slide'),
	precondition: HasActiveSlide,
	menu: [Menus.CanvasContext, Menus.CanvasObjectContext].map(id => ({ id, group: '3_copy', order: 2, when: HasActiveSlide })),
	keybinding: canvasShortcut(physicalKey('KeyL', { primaryKey: true, altKey: true })),
}, workspace => workspace.copyLink());

// Preserve existing user keybindings while menu entries refer directly to shared commands.
const sharedObjectCommands: Record<string, string> = { duplicate: 'sessions.design.duplicate', front: 'sessions.design.bringToFront', back: 'sessions.design.sendToBack', delete: 'sessions.design.delete' };
for (const id of ['cut', 'copy', 'paste', 'replace', 'duplicate', 'lock', 'unlock', 'copyProperties', 'pasteProperties', 'front', 'back', 'scale', 'delete']) {
	CommandsRegistry.register('sessions.artifacts.slides.object.' + id, (accessor, source) => {
		const workspace = CanvasWorkspace.resolveActionTarget(SlidesWorkspace, source, SlidesEditable, accessor);
		if (workspace?.tools.enabled) return accessor.get(ICommandService).executeCommand(sharedObjectCommands[id] ?? 'sessions.canvas.object.' + id, workspace.canvasEditor);
	});
}

registerCanvasObjectAction({
	id: 'sessions.artifacts.slides.fillPlaceholder', title: localize('sessions.design.importImage', 'Import image'), icon: Lxicon.image,
	group: 'navigation_1', order: 0, contextMenu: { group: 'navigation', order: 0 }, when: ContextKeyExpr.and(canvasObjectWorkspace.isEqualTo('slides'), canvasObjectType.isEqualTo('placeholder')),
}, (bar, [shape]) => bar.replaceImage(shape));

export const slidesExportFormats: readonly CanvasPageExportFormat[] = ([
	{ extension: 'pptx', title: localize2('sessions.artifacts.slides.exportPptx', 'Export PPTX') },
	{ extension: 'pdf', title: localize2('sessions.artifacts.slides.exportPdf', 'Export PDF') },
	{ extension: 'png', title: localize2('sessions.design.exportPng', 'Export PNG') },
] as const).map(({ extension, title }) => ({
	id: 'sessions.artifacts.slides.export.' + extension, extension, title,
	async run(document, pageId) {
		const { exportPresentation } = await import('./slidesImportExport.js');
		await exportPresentation(document, extension, title.value, pageId);
	},
}));

for (const [index, format] of slidesExportFormats.entries()) {
	registerCanvasWorkspaceAction(SlidesWorkspace, {
		id: format.id, title: format.title,
		precondition: ContextKeyExpr.and(HasActiveSlide, SlidesEditable),
		menu: { id: Menus.CanvasContext, group: '4_manage', order: 2 + index, when: HasActiveSlide },
	}, ({ canvasEditor }) => canvasEditor.runFileOperation(() => format.run(canvasEditor.workingCopy, canvasEditor.currentPage?.id)));
}

MenusRegistry.appendMenuItem(Menus.SlidesMedia, {
	command: { id: 'sessions.design.importImage', title: localize2('sessions.design.image', 'Image'), icon: Lxicon.image, precondition: SlidesEditable },
	group: 'navigation', order: 0, when: HasActiveSlide,
});

CommandsRegistry.register('sessions.artifacts.slides.image', (accessor, source) => {
	const workspace = CanvasWorkspace.resolveActionTarget(SlidesWorkspace, source, SlidesEditable, accessor);
	if (workspace) return accessor.get(ICommandService).executeCommand('sessions.design.importImage', workspace.canvasEditor);
});
registerSlideAction(Menus.SlidesMedia, 1, {
	id: 'video', title: localize2('sessions.artifacts.whiteboard.video', 'Video'), icon: Lxicon.play,
	run: workspace => workspace.tools.insertMedia('video'),
});
registerSlideAction(Menus.SlidesMedia, 2, {
	id: 'videoLink', title: localize2('sessions.artifacts.slides.videoLink', 'Embed a video link'), icon: Lxicon.link,
	run: insertVideoLink,
});
registerSlideAction(Menus.SlidesMedia, 3, {
	id: 'artifact', title: localize2('sessions.artifacts.slides.artifact', 'Artifact'), icon: Lxicon.artifacts,
	run: insertArtifact,
});
registerSlideAction(Menus.SlidesMedia, 4, {
	id: 'fromLibrary', title: localize2('sessions.assets.fromLibrary', 'From library'), icon: Lxicon.library,
	run: workspace => workspace.openAssets(),
});

const shapeKeys: Partial<Record<SlideShape, KeybindingChord>> = {
	rectangle: logicalKey('r'), roundedRectangle: logicalKey('r', { shiftKey: true }), ellipse: logicalKey('o'),
	line: logicalKey('l'), connector: logicalKey('l', { shiftKey: true }),
};

(Object.keys(slideShapes) as SlideShape[]).forEach((kind, order) => {
	registerSlideAction(Menus.SlidesShapes, order, {
		id: kind, title: slideShapes[kind], key: shapeKeys[kind], toggled: SlidesToolContext.Shape.isEqualTo(kind),
		icon: kind === 'rectangle' ? Lxicon.square : undefined,
		run: (workspace, _accessor, source) => source === 'shortcut' ? workspace.tools.activate(kind) : workspace.tools.insertShape(kind),
	});
});

MenusRegistry.appendMenuItem(Menus.ArtifactEditorToolbar, {
	submenu: Menus.SlidesView, title: localize2('sessions.artifacts.slides.view', 'View'),
	group: 'navigation', order: -4, when: HasActiveSlide,
});
MenusRegistry.appendMenuItem(Menus.SlidesView, {
	submenu: Menus.SlidesZoom, title: localize2('sessions.artifacts.slides.zoom', 'Zoom'), group: '3_zoom',
});

interface SlidesViewAction extends Pick<IAction2Options, 'id' | 'title' | 'icon' | 'toggled' | 'precondition'> {
	readonly group?: string;
	readonly key?: KeybindingChord;
	readonly secondary?: KeybindingChord[];
	run(view: SlidesView, accessor: ServicesAccessor): void | Promise<unknown>;
}

const oneSlide = SlidesViewContext.GridView.isEqualTo(false);
const viewActions: SlidesViewAction[] = [
	{
		id: 'one', title: localize2('sessions.artifacts.slides.one', 'One slide'), group: '1_mode',
		toggled: oneSlide, run: view => view.setGrid(false),
	},
	{
		id: 'grid', title: localize2('sessions.artifacts.slides.grid', 'Grid'), group: '1_mode',
		toggled: SlidesViewContext.GridView.isEqualTo(true), run: view => view.setGrid(true),
	},
	{
		id: 'thumbnails', title: localize2('sessions.artifacts.slides.thumbnails', 'Slide thumbnails'), group: '2_show',
		precondition: oneSlide,
		toggled: ContextKeyExpr.and(oneSlide, SlidesViewContext.ShowThumbnails.isEqualTo(true)),
		run: view => view.toggleThumbnails(),
	},
	{
		id: 'notes', title: localize2('sessions.artifacts.slides.notes', 'Speaker notes'), group: '2_show',
		toggled: SlidesViewContext.ShowNotes.isEqualTo(true), run: view => view.toggleNotes(),
	},
	{
		id: 'rulers', title: localize2('sessions.artifacts.slides.rulers', 'Rulers'), group: '2_show',
		toggled: SlidesViewContext.ShowRulers.isEqualTo(true), run: view => view.toggleRulers(),
	},
	{
		id: 'fit', title: localize2('sessions.artifacts.slides.fit', 'Fit the slide'), group: '4_size',
		key: physicalKey('Digit0', { primaryKey: true }), run: view => view.setZoom(undefined),
	},
	{
		id: 'actual', title: localize2('sessions.artifacts.slides.actual', '100%'), group: '4_size',
		key: physicalKey('Digit0', { shiftKey: true }), run: view => view.setZoom(1),
	},
	{
		id: 'shortcuts', title: localize2('sessions.artifacts.slides.shortcuts', 'Keyboard shortcuts'), group: '5_help',
		key: physicalKey('Slash', { primaryKey: true }),
		run: (_view, accessor) => accessor.get(ICommandService).executeCommand(OPEN_SESSIONS_KEYBOARD_SHORTCUTS_COMMAND_ID),
	},
	{
		id: 'zoomOut', title: localize2('sessions.artifacts.slides.zoomOut', 'Zoom out'), icon: Lxicon.remove,
		key: logicalKey('-', { primaryKey: true }), run: view => view.stepZoom(-1),
	},
	{
		id: 'zoomIn', title: localize2('sessions.artifacts.slides.zoomIn', 'Zoom in'), icon: Lxicon.addLarge,
		key: logicalKey('+', { primaryKey: true }), run: view => view.stepZoom(1),
		secondary: [
			logicalKey('+', { primaryKey: true, shiftKey: true }),
			logicalKey('=', { primaryKey: true }),
		],
	},
];

viewActions.forEach((action, order) => registerCanvasWorkspaceAction(SlidesWorkspace, {
	id: 'sessions.artifacts.slides.' + action.id, title: action.title, precondition: ContextKeyExpr.and(SlidesActive, action.precondition),
	menu: action.group ? { id: Menus.SlidesView, group: action.group, order } : { id: Menus.SlidesZoom, order },
	icon: action.icon, toggled: action.toggled,
	keybinding: action.key && slideShortcut(action.key, ...action.secondary ?? []),
}, (workspace, accessor) => {
	if (workspace.view.enabled) return action.run(workspace.view, accessor);
	return undefined;
}));
