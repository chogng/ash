import { addDisposableListener, getActiveElement, h, svg } from '../../../../base/browser/dom.js';
import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import { DropdownMenuActionViewItem } from '../../../../base/browser/ui/dropdown/dropdownMenuActionViewItem.js';
import type { Icon } from '../../../../base/common/icon.js';
import { Keybinding, logicalKey } from '../../../../base/common/keybindings.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize, localize2, type ILocalizedString } from '../../../../nls.js';
import { MenuEntryActionViewItem } from '../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { Action2, MenuId, MenuItemAction, MenusRegistry, registerAction2, SubmenuItemAction } from '../../../../platform/actions/common/actions.js';
import { ChatAIDisabledSettingId } from '../../../../platform/chat/common/chatSettings.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr, RawContextKey, type ContextKeyExpression } from '../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService, IContextViewService } from '../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService, type ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { IChatSessionNavigationService } from '../../../../workbench/services/chat/common/chatSessionNavigationService.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { IAgentWindowService } from '../../../../workbench/services/sessions/common/agentWindowService.js';
import { artifactDropdownProvider } from '../../artifact/browser/widget/artifactContextMenu.js';
import { ArtifactWorkspaceId } from '../../artifact/common/artifactWorkspace.js';
import type { CanvasBounds } from '../../canvas/common/canvasGeometry.js';
import type { CanvasEditorContributionContext, CanvasShapeDrag, ICanvasEditorContribution } from '../../canvasEditor/browser/canvasEditorBrowser.js';
import type { CanvasFrameNavigator } from '../../canvasEditor/browser/canvasFrameNavigator.js';
import { CanvasVideos } from '../../canvasEditor/browser/canvasVideos.js';
import { ActiveArtifactWorkspace, ArtifactWorkspaceCanEdit } from '../../canvasEditor/browser/canvasWorkspace.js';
import { ICanvasWorkingCopyService } from '../../canvasEditor/browser/canvasWorkingCopyService.js';
import { describeCanvasShape } from '../../canvasEditor/browser/canvasShapeDescription.js';
import { CanvasEditorWidget } from '../../canvasEditor/browser/widget/canvasEditorWidget.js';
import { CanvasTool } from '../../canvasEditor/common/config/canvasEditorConfiguration.js';
import { flattenCanvasShapes, type CanvasShape } from '../../canvasEditor/common/model/canvasDocument.js';
import type { ShapeEntry } from '../../canvasEditor/common/model/hitTest.js';
import { createCanvasTable } from '../../canvasEditor/common/model/canvasShapes.js';
import { defaultInteractionTransition, isInteractionUrl } from '../../canvasEditor/common/model/canvasInteractions.js';
import { SlideLayouts } from './slideLayouts.js';
import { activeSlide } from './slidesView.js';
import { SlideShapePicker } from './slideShapePicker.js';
import { SlideShapeControls } from './slideShapeControls.js';
import { createSlideShape, slideShapes, type SlideShape } from './slideShapes.js';

const toolbar = Menus.ArtifactFloatingToolbar;
const media = new MenuId('SlidesMedia');
const shapes = new MenuId('SlidesShapes');
const tool = new RawContextKey<CanvasTool>('sessions.artifacts.slides.tool', CanvasTool.Select);
const shape = new RawContextKey<SlideShape>('sessions.artifacts.slides.shape', 'rectangle');
const canAsk = new RawContextKey<boolean>('sessions.artifacts.slides.canAsk', true);
export const CanMoveSlideEarlier = new RawContextKey<boolean>('sessions.artifacts.slides.canMoveEarlier', false);
export const CanMoveSlideLater = new RawContextKey<boolean>('sessions.artifacts.slides.canMoveLater', false);
const active = ActiveArtifactWorkspace.isEqualTo(ArtifactWorkspaceId.Slides);
const editable = ContextKeyExpr.and(active, ArtifactWorkspaceCanEdit.isEqualTo(true));
const prefix = 'sessions.artifacts.slides.';
const shapeFills = ['#cc7e60', '#5e5d59', '#3d3d3a', '#9ba1a6'];
const insertionStep = 20;
const shortcuts = new Map<string, [string, boolean]>([
	['text', ['t', false]], ['rectangle', ['r', false]], ['roundedRectangle', ['r', true]],
	['ellipse', ['o', false]], ['line', ['l', false]], ['connector', ['l', true]],
]);

export class SlidesTools extends Disposable implements ICanvasEditorContribution {
	static readonly id = 'slides.tools';
	readonly registeredToolKeys = new Set([...shortcuts.values()].map(([key]) => key));
	readonly toolMenu: ICanvasEditorContribution['toolMenu'];
	readonly videos: CanvasVideos;
	private pages?: CanvasFrameNavigator;
	private controls?: SlideShapeControls;
	openAssets?: () => void;
	private readonly placeholder: SVGForeignObjectElement;
	private visible = false;
	private currentShape: SlideShape = 'rectangle';
	private readonly currentTool;
	private readonly selectedShape;

	constructor(
		private readonly context: CanvasEditorContributionContext,
		@IContextKeyService contexts: IContextKeyService,
		@IContextMenuService menus: IContextMenuService,
		@IContextViewService views: IContextViewService,
		@IConfigurationService config: IConfigurationService,
		@IInstantiationService private readonly instantiation: IInstantiationService,
	) {
		super();
		this.currentTool = tool.bindTo(contexts);
		this.selectedShape = shape.bindTo(contexts);
		const ask = canAsk.bindTo(contexts);
		const updateAsk = () => ask.set(!config.getValue<boolean>(ChatAIDisabledSettingId));
		updateAsk();
		this._register(config.onDidChangeConfiguration(event => { if (event.affectsConfiguration(ChatAIDisabledSettingId)) updateAsk(); }));
		this.videos = this._register(new CanvasVideos(context));
		const image = h(context.ownerDocument, 'button', { className: 'ash-slide-import-image', properties: { type: 'button' } });
		appendIcon(Lxicon.image, image);
		this.placeholder = svg(context.ownerDocument, 'foreignObject', image);
		this._register(addDisposableListener(image, 'pointerdown', event => event.stopPropagation()));
		this._register(addDisposableListener(image, 'click', () => { if (this.enabled) { void this.insertMedia('image'); } }));
		this.toolMenu = {
			compact: true,
			actionViewItemProvider: (action, options) => {
				if (action instanceof SubmenuItemAction) {
					if (action.item.submenu === shapes) {
						return new SlideShapePicker(action, context.getTool() === CanvasTool.Rectangle, options, views);
					}
					if (action.item.submenu === media) {
						return new DropdownMenuActionViewItem(action, action.actions, artifactDropdownProvider(menus), {
							...options, iconOnly: true, indicator: 'visible', compactIndicator: true,
						});
					}
				}
				if (action instanceof MenuItemAction && action.id === prefix + 'ask') {
					return new MenuEntryActionViewItem(action, { ...options, iconOnly: false, buttonPresentation: 'secondary', buttonClassName: 'ash-slides-ask' });
				}
				return undefined;
			},
		};
		this._register(addDisposableListener(context.editorDomNode, 'keydown', event => {
			if (event.target === context.editorDomNode && event.key === 'Escape' && context.getTool() !== CanvasTool.Select && this.enabled) {
				event.preventDefault();
				context.setTool(CanvasTool.Select);
			}
		}));
	}

	attachPages(editor: CanvasEditorWidget, pages: CanvasFrameNavigator, openAssets: () => void, create: (children: readonly CanvasShape[], group: object) => void): SlideLayouts {
		this.pages = pages;
		this.controls = this._register(this.instantiation.createInstance(SlideShapeControls, this.context, editor));
		this._register(pages.onDidChangePresentation(() => this.context.renderCanvas()));
		this.openAssets = openAssets;
		return this._register(new SlideLayouts(this.context, pages, create));
	}

	get available(): boolean {
		return this.visible && !this.isDisposed && !this.pages?.isPresenting && !this.context.workingCopy.isBusy;
	}

	get enabled(): boolean {
		return this.available && this.context.getInteraction() === 'edit';
	}

	setVisible(visible: boolean): void {
		this.visible = visible;
		if (!visible) this.videos.close();
		if (this.controls && this.context.selection.ids.size) this.context.renderCanvas();
	}

	afterRender(scale: number, shapes: readonly CanvasShape[], entries: readonly ShapeEntry[]): void {
		this.controls?.update(this.enabled && this.context.getTool() === CanvasTool.Select ? entries : []);
		const page = shapes[0];
		if (page?.kind === 'frame') {
			const style = this.context.canvasDomNode.style;
			style.setProperty('--ash-slide-x', page.x + 'px');
			style.setProperty('--ash-slide-y', page.y + 'px');
			style.setProperty('--ash-slide-width', page.width * scale + 'px');
			style.setProperty('--ash-slide-height', page.height * scale + 'px');
		}
		const slot = this.imagePlaceholder;
		// Keep objects placed on top of the placeholder visible and selectable.
		const covered = slot && page?.kind === 'frame' && page.children.slice(page.children.indexOf(slot) + 1).some(item =>
			item.visible !== false && item.x < slot.x + slot.width && item.x + item.width > slot.x && item.y < slot.y + slot.height && item.y + item.height > slot.y);
		if (page?.kind === 'frame' && slot && !covered && this.context.getTool() === CanvasTool.Select && !this.context.workingCopy.isBusy) {
			const { x, y, width, height } = slot;
			this.placeholder.setAttribute('x', String(page.x + x));
			this.placeholder.setAttribute('y', String(page.y + y));
			this.placeholder.setAttribute('width', String(width));
			this.placeholder.setAttribute('height', String(height));
			this.placeholder.firstElementChild!.setAttribute('aria-label', localize('sessions.design.importImage', 'Import image'));
			if (!this.placeholder.parentNode) { this.context.overlayDomNode.prepend(this.placeholder); }
		} else {
			this.placeholder.remove();
		}
		this.videos.update(scale, shapes);
	}

	updateSelection(): void {
		this.selectedShape.set(this.currentShape);
		this.currentTool.set(this.context.getTool());
	}

	activate(kind: SlideShape | 'text'): void {
		if (kind !== 'text') this.currentShape = kind;
		this.context.setTool(kind === 'text' ? CanvasTool.Text : CanvasTool.Rectangle);
		this.context.focusCanvas();
	}

	insertShape(kind: SlideShape): void {
		this.currentShape = kind;
		this.insert(200, 200, (bounds, index) => {
			// Only a drawn connector has explicit targets. A toolbar insertion is free to move.
			const item = createSlideShape(kind, bounds, []);
			return kind === 'line' || kind === 'connector' ? item : { ...item, fill: shapeFills[index % shapeFills.length] };
		});
	}

	createShape(bounds: CanvasBounds, kind?: 'rectangle' | 'ellipse', drag?: CanvasShapeDrag): CanvasShape {
		const frame = this.frame;
		return createSlideShape(kind ?? this.currentShape, bounds, frame ? [frame] : [], drag);
	}

	private get frame() {
		return this.pages?.selectedFrame;
	}

	reorder(offset: -1 | 1): void {
		if (!this.pages) return;
		const { frames, selectedId } = this.pages;
		const index = frames.findIndex(frame => frame.id === selectedId);
		const adjacent = frames[index + offset];
		if (!adjacent || index < 0) return;
		const { model } = this.context.workingCopy;
		const shapes = [...model.value.shapes];
		const source = shapes.indexOf(frames[index]);
		const target = shapes.indexOf(adjacent);
		[shapes[source], shapes[target]] = [shapes[target], shapes[source]];
		model.applyEdit(shapes);
	}

	private get imagePlaceholder() {
		return this.frame?.children.find(item => item.kind === 'rectangle' && item.imagePlaceholder && item.visible !== false);
	}

	private insert(width: number, height: number, create: (bounds: CanvasBounds, index: number) => CanvasShape): void {
		this.context.setTool(CanvasTool.Select);
		const frame = this.frame;
		if (!frame) return;
		const scale = Math.min(1, frame.width / width, frame.height / height);
		width *= scale;
		height *= scale;
		const x = (frame.width - width) / 2;
		const y = (frame.height - height) / 2;
		// Stack down and to the right, then use the space above the center. Moving or undoing frees a spot.
		const limit = Math.floor(Math.min(x, y) / insertionStep);
		let offset = 0;
		for (let i = 0; i <= limit * 2; i++) {
			const candidate = (i <= limit ? i : limit - i) * insertionStep;
			if (!frame.children.some(child => child.visible !== false &&
				Math.abs(child.x - x - candidate) < 1 && Math.abs(child.y - y - candidate) < 1)) {
				offset = candidate;
				break;
			}
		}
		const item = create({ x: frame.x + x + offset, y: frame.y + y + offset, width, height }, Math.abs(offset) / insertionStep);
		this.context.commands.insertShape(item);
		this.context.selectShape(item.id);
		this.context.focusCanvas();
	}

	private get mediaPosition() {
		const frame = this.frame;
		return frame && { frameId: frame.id, x: frame.x + frame.width / 2, y: frame.y + frame.height / 2 };
	}

	insertTable(): void {
		this.insert(450, 180, createCanvasTable);
	}

	async insertMedia(kind: 'image' | 'video'): Promise<void> {
		const position = this.mediaPosition;
		if (!position) return;
		this.context.setTool(CanvasTool.Select);
		const slot = kind === 'image' && this.imagePlaceholder;
		const id = await this.context.workingCopy.importMedia(slot ? { placeholderId: slot.id } : position, kind);
		if (!this.enabled || this.frame?.id !== position.frameId) return;
		if (id) this.context.selectShape(id);
		this.context.focusCanvas();
	}

	async insertLink(input: IQuickInputService): Promise<void> {
		const valid = (value: string) => value.length <= 2048 && /^https?:\/\//iu.test(value) && isInteractionUrl(value);
		const url = await input.input({
			title: localize('sessions.artifacts.slides.videoLinkPrompt', 'Enter a video URL to open during the presentation.'),
			validateInput: async value => valid(value) ? undefined : localize('sessions.artifacts.slides.invalidUrl', 'Enter an HTTP or HTTPS URL.'),
		});
		if (!url || !valid(url) || !this.enabled) return;
		this.insert(400, 48, bounds => ({
			id: generateUuid(), kind: 'text', ...bounds, rotation: 0,
			text: '▶  ' + new URL(url).hostname, textAlign: 'center', textVerticalAlign: 'center', fontSize: 24, fill: '#285eb7',
			interactions: [{ id: generateUuid(), trigger: 'click', actions: [{ action: 'url', url, transition: defaultInteractionTransition }] }],
		}));
	}

	async insertArtifact(input: IQuickInputService, copies: ICanvasWorkingCopyService): Promise<void> {
		await copies.loadArtifactDocuments();
		if (!this.enabled) return;
		const documents = copies.managedDocuments.filter(copy => copy !== this.context.workingCopy && copy.model.value.shapes.length);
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
		const position = this.mediaPosition;
		if (picked === undefined || !position || !this.enabled) return;
		this.context.setTool(CanvasTool.Select);
		const id = await this.context.workingCopy.insertSnapshot(documents[picked], position);
		if (id && this.enabled && this.frame?.id === position.frameId) {
			this.context.selectShape(id);
			this.context.focusCanvas();
		}
	}

	async ask(entries: IAgentWindowService, chats: IChatSessionNavigationService): Promise<void> {
		this.context.finishEditing();
		const { workingCopy, selection } = this.context;
		const frame = this.frame;
		const selected = flattenCanvasShapes(workingCopy.model.value.shapes).filter(item => selection.ids.has(item.id));
		const objects = selected.length ? selected : frame ? [frame] : [];
		const page = frame && localize('sessions.artifacts.pageNumber', 'Page {0}', this.pages!.frames.indexOf(frame) + 1);
		const text = flattenCanvasShapes(objects).map((item, index) => {
			if (item.kind === 'text') return item.text;
			if (selection.ids.has(item.id) && (item.kind === 'rectangle' || item.kind === 'ellipse' || item.kind === 'path')) return describeCanvasShape(item, index);
			return item.name;
		}).filter(Boolean);
		const draft = [workingCopy.name, page, ...text].filter(Boolean).join('\n');
		await entries.setConversationVisible(true);
		if (!this.isDisposed) await chats.appendToActiveDraft(draft + '\n');
	}
}

interface SlideCommand {
	id: string;
	title: ILocalizedString;
	icon?: Icon;
	toggled?: ContextKeyExpression;
	precondition?: ContextKeyExpression;
	run(tools: SlidesTools, accessor: ServicesAccessor, source: 'menu' | 'shortcut'): unknown;
}

function register(menu: MenuId, order: number, command: SlideCommand): void {
	const shortcut = shortcuts.get(command.id);
	registerAction2(class extends Action2 {
		constructor() {
			super({
				id: prefix + command.id, title: command.title, icon: command.icon, toggled: command.toggled,
				precondition: ContextKeyExpr.and(editable, command.precondition),
				menu: { id: menu, group: menu === Menus.ArtifactContext ? '2_organize' : 'navigation', order, when: command.id === 'ask' ? active : activeSlide },
				keybinding: shortcut && {
					primary: Keybinding.single(logicalKey(shortcut[0], { shiftKey: shortcut[1] })),
					when: ContextKeyExpr.has('sessionsDesignCanvasActive'), priority: 1000,
				},
			});
		}
		override run(accessor: ServicesAccessor, workspace?: { tools?: SlidesTools; } | CanvasEditorWidget) {
			let target = workspace instanceof CanvasEditorWidget ? workspace.getContribution<SlidesTools>(SlidesTools.id) : workspace?.tools;
			if (!target && shortcut) {
				const focused = getActiveElement(accessor.get(ILayoutService).activeContainer.ownerDocument) as HTMLElement;
				target = CanvasEditorWidget.getFocused(focused)?.getContribution<SlidesTools>(SlidesTools.id);
			}
			if (target instanceof SlidesTools && (command.id === 'ask' ? target.available : target.enabled)) return command.run(target, accessor, workspace ? 'menu' : 'shortcut');
		}
	});
}

register(toolbar, 0, { id: 'text', title: localize2('sessions.design.text', 'Text'), icon: Lxicon.text, toggled: tool.isEqualTo(CanvasTool.Text), run: tools => tools.activate('text') });
MenusRegistry.appendMenuItem(toolbar, { when: activeSlide, group: 'navigation', order: 1, submenu: media, title: localize2('sessions.artifacts.whiteboard.insertMedia', 'Insert media'), icon: Lxicon.image });
register(toolbar, 2, { id: 'table', title: localize2('sessions.artifacts.whiteboard.table', 'Table'), icon: Lxicon.sheets, run: tools => tools.insertTable() });
MenusRegistry.appendMenuItem(toolbar, { when: activeSlide, group: 'navigation', order: 3, submenu: shapes, title: localize2('sessions.design.shapeTools', 'Shape tools'), icon: Lxicon.square, isSplitButton: true });
register(toolbar, 4, { id: 'ask', title: localize2({ bundle: 'ash.artifacts', key: 'askAsh' }, 'Ask Ash'), icon: Lxicon.chat, precondition: canAsk.isEqualTo(true), run: (tools, services) => tools.ask(services.get(IAgentWindowService), services.get(IChatSessionNavigationService)) });
register(Menus.ArtifactContext, 0, { id: 'earlier', title: localize2('sessions.artifacts.slides.earlier', 'Move slide earlier'), precondition: CanMoveSlideEarlier.isEqualTo(true), run: tools => tools.reorder(-1) });
register(Menus.ArtifactContext, 1, { id: 'later', title: localize2('sessions.artifacts.slides.later', 'Move slide later'), precondition: CanMoveSlideLater.isEqualTo(true), run: tools => tools.reorder(1) });
register(media, 0, { id: 'image', title: localize2('sessions.design.image', 'Image'), icon: Lxicon.image, run: tools => tools.insertMedia('image') });
register(media, 1, { id: 'video', title: localize2('sessions.artifacts.whiteboard.video', 'Video'), icon: Lxicon.play, run: tools => tools.insertMedia('video') });
register(media, 2, { id: 'videoLink', title: localize2('sessions.artifacts.slides.videoLink', 'Embed a video link'), icon: Lxicon.link, run: (tools, services) => tools.insertLink(services.get(IQuickInputService)) });
register(media, 3, { id: 'artifact', title: localize2('sessions.artifacts.slides.artifact', 'Artifact'), icon: Lxicon.artifacts, run: (tools, services) => tools.insertArtifact(services.get(IQuickInputService), services.get(ICanvasWorkingCopyService)) });
register(media, 4, { id: 'fromLibrary', title: localize2('sessions.assets.fromLibrary', 'From library'), icon: Lxicon.library, run: tools => tools.openAssets?.() });
(Object.keys(slideShapes) as SlideShape[]).forEach((kind, order) => {
	register(shapes, order, {
		id: kind, title: slideShapes[kind], toggled: shape.isEqualTo(kind),
		run: (tools, _accessor, source) => source === 'shortcut' ? tools.activate(kind) : tools.insertShape(kind),
	});
});
