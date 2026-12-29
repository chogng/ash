import type { IContextMenuDelegate } from '../../../../base/browser/contextmenu.js';
import { addDisposableListener, h, svg } from '../../../../base/browser/dom.js';
import type { ActionViewItemOptions } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { AnchorAlignment, AnchorPosition } from '../../../../base/browser/ui/contextview/contextview.js';
import { DropdownMenuActionViewItem } from '../../../../base/browser/ui/dropdown/dropdownMenuActionViewItem.js';
import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import type { IAction } from '../../../../base/common/actions.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { DropdownWithPrimaryActionViewItem } from '../../../../platform/actions/browser/dropdownWithPrimaryActionViewItem.js';
import { MenuEntryActionViewItem } from '../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { MenuItemAction, SubmenuItemAction } from '../../../../platform/actions/common/actions.js';
import { ChatAIDisabledSettingId } from '../../../../platform/chat/common/chatSettings.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService, IContextViewService } from '../../../../platform/contextview/browser/contextView.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { artifactDropdownProvider } from '../../artifact/browser/widget/artifactContextMenu.js';
import type { CanvasBounds } from '../../canvas/common/canvasGeometry.js';
import type { CanvasEditorContributionContext, CanvasShapeDrag, ICanvasEditorContribution } from '../../canvasEditor/browser/canvasEditorBrowser.js';
import type { CanvasFrameNavigator } from '../../canvasEditor/browser/canvasFrameNavigator.js';
import { CanvasVideos } from '../../canvasEditor/browser/canvasVideos.js';
import type { CanvasWorkingCopy } from '../../canvasEditor/browser/canvasWorkingCopy.js';
import { renderCanvasShapePicker } from '../../canvasEditor/browser/widget/canvasShapePicker.js';
import { CanvasTool } from '../../canvasEditor/common/config/canvasEditorConfiguration.js';
import type { CanvasShape } from '../../canvasEditor/common/model/canvasDocument.js';
import { defaultInteractionTransition } from '../../canvasEditor/common/model/canvasInteractions.js';
import { createCanvasTable } from '../../canvasEditor/common/model/canvasShapes.js';
import type { CanvasTextShape } from '../../canvasEditor/common/model/canvasText.js';
import type { ShapeEntry } from '../../canvasEditor/common/model/hitTest.js';
import { createSlideShape, type SlideShape, shapeIconPath } from './slideShapes.js';
import './media/slidesTools.css';

export const SlidesToolContext = {
	Tool: new RawContextKey<CanvasTool>('sessions.artifacts.slides.tool', CanvasTool.Select),
	Shape: new RawContextKey<SlideShape>('sessions.artifacts.slides.shape', 'rectangle'),
	CanAsk: new RawContextKey<boolean>('sessions.artifacts.slides.canAsk', true),
};

// The canvas leaves these keys to the registered Slides keybindings.
export const slideToolShortcuts = new Map<string, [key: string, shift: boolean]>([
	['text', ['t', false]], ['rectangle', ['r', false]], ['roundedRectangle', ['r', true]],
	['ellipse', ['o', false]], ['line', ['l', false]], ['connector', ['l', true]],
]);

const shapeFills = ['#cc7e60', '#5e5d59', '#3d3d3a', '#9ba1a6'];
const insertionStep = 20;

export class SlidesTools extends Disposable implements ICanvasEditorContribution {
	static readonly ID = 'slides.tools';

	readonly registeredToolKeys = new Set([...slideToolShortcuts.values()].map(([key]) => key));
	readonly toolMenu: ICanvasEditorContribution['toolMenu'];
	readonly videos: CanvasVideos;
	private pages?: Pick<CanvasFrameNavigator, 'selectedFrame' | 'isPresenting'>;
	private updateOverlay?: (entries: readonly ShapeEntry[]) => void;
	private readonly placeholder: SVGForeignObjectElement;
	private visible = false;
	private currentShape: SlideShape = 'rectangle';
	private readonly currentTool;
	private readonly selectedShape;

	constructor(
		readonly context: CanvasEditorContributionContext,
		@IContextKeyService contexts: IContextKeyService,
		@IContextMenuService menus: IContextMenuService,
		@IContextViewService views: IContextViewService,
		@IConfigurationService config: IConfigurationService,
	) {
		super();
		this.currentTool = SlidesToolContext.Tool.bindTo(contexts);
		this.selectedShape = SlidesToolContext.Shape.bindTo(contexts);
		const ask = SlidesToolContext.CanAsk.bindTo(contexts);
		const updateAsk = () => ask.set(!config.getValue<boolean>(ChatAIDisabledSettingId));
		updateAsk();
		this._register(config.onDidChangeConfiguration(event => { if (event.affectsConfiguration(ChatAIDisabledSettingId)) updateAsk(); }));
		this.videos = this._register(new CanvasVideos(context));
		const image = h(context.ownerDocument, 'button', { className: 'ash-slide-import-image', properties: { type: 'button' } });
		appendIcon(Lxicon.image, image);
		this.placeholder = svg(context.ownerDocument, 'foreignObject', image);
		this._register(addDisposableListener(image, 'pointerdown', event => event.stopPropagation()));
		this._register(addDisposableListener(image, 'click', () => { if (this.enabled) { void this.insertMedia('image'); } }));
		this.toolMenu = createSlidesToolMenu(context, menus, views);
		this._register(addDisposableListener(context.editorDomNode, 'keydown', event => {
			if (event.target === context.editorDomNode && event.key === 'Escape' && context.getTool() !== CanvasTool.Select && this.enabled) {
				event.preventDefault();
				context.setTool(CanvasTool.Select);
			}
		}));
	}

	bindPage(pages: Pick<CanvasFrameNavigator, 'selectedFrame' | 'isPresenting'>, updateOverlay: (entries: readonly ShapeEntry[]) => void): void {
		this.pages = pages;
		this.updateOverlay = updateOverlay;
	}

	private get active(): boolean {
		return this.visible && !this.isDisposed && !this.pages?.isPresenting;
	}

	get available(): boolean {
		return this.active && !this.context.workingCopy.isBusy;
	}

	get enabled(): boolean {
		return this.available && this.context.getInteraction() === 'edit';
	}

	setVisible(visible: boolean): void {
		this.visible = visible;
		if (!visible) this.videos.close();
		if (this.updateOverlay && this.context.selection.ids.size) this.context.renderCanvas();
	}

	afterRender(scale: number, shapes: readonly CanvasShape[], entries: readonly ShapeEntry[]): void {
		this.updateOverlay?.(this.enabled && this.context.getTool() === CanvasTool.Select ? entries : []);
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

	createText(draft: CanvasTextShape): CanvasTextShape {
		const frame = this.frame;
		const width = Math.min(540, frame?.width ?? 540);
		const x = frame ? Math.max(frame.x, Math.min(draft.x - width / 2, frame.x + frame.width - width)) : draft.x;
		return {
			...draft, fontSize: 30, fill: '#5e5d59',
			...(draft.textAutoResize === 'width' ? { x, width, textAutoResize: 'height' } : { height: Math.max(36, draft.height) }),
		};
	}

	private get frame() {
		return this.pages?.selectedFrame;
	}

	private get imagePlaceholder() {
		return this.frame?.children.find(item => item.kind === 'rectangle' && item.imagePlaceholder && !item.locked && item.visible !== false);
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
		return frame && {
			frameId: frame.id, x: frame.x + frame.width / 2, y: frame.y + frame.height / 2,
			isCurrent: () => this.active && this.frame?.id === frame.id && this.context.getInteraction() === 'edit',
		};
	}

	insertTable(): void {
		this.insert(450, 180, createCanvasTable);
	}

	async insertMedia(kind: 'image' | 'video'): Promise<void> {
		if (!this.enabled) return;
		const position = this.mediaPosition;
		if (!position) return;
		this.context.setTool(CanvasTool.Select);
		const slot = kind === 'image' && this.imagePlaceholder;
		const id = await this.context.workingCopy.importMedia(slot ? { placeholderId: slot.id, isCurrent: position.isCurrent } : position, kind);
		if (!position.isCurrent()) return;
		if (id) this.context.selectShape(id);
		this.context.focusCanvas();
	}

	insertLink(url: string): void {
		this.insert(400, 48, bounds => ({
			id: generateUuid(), kind: 'text', ...bounds, rotation: 0,
			text: '▶  ' + new URL(url).hostname, textAlign: 'center', textVerticalAlign: 'center', fontSize: 24, fill: '#285eb7',
			interactions: [{ id: generateUuid(), trigger: 'click', actions: [{ action: 'url', url, transition: defaultInteractionTransition }] }],
		}));
	}

	async insertSnapshot(document: CanvasWorkingCopy): Promise<void> {
		const position = this.mediaPosition;
		if (!position || !this.enabled) return;
		this.context.setTool(CanvasTool.Select);
		const id = await this.context.workingCopy.insertSnapshot(document, position);
		if (id && position.isCurrent()) {
			this.context.selectShape(id);
			this.context.focusCanvas();
		}
	}
}

function createSlidesToolMenu(context: CanvasEditorContributionContext, menus: IContextMenuService, views: IContextViewService): ICanvasEditorContribution['toolMenu'] {
	return {
		horizontalInset: 8,
		actionViewItemProvider: (action, options) => {
			if (action instanceof SubmenuItemAction) {
				if (action.item.submenu === Menus.SlidesShapes) {
					return new SlideShapeActionViewItem(action, context.getTool() === CanvasTool.Rectangle, options, views);
				}
				if (action.item.submenu === Menus.SlidesMedia) {
					return new DropdownMenuActionViewItem(action, action.actions, artifactDropdownProvider(menus), {
						...options, iconOnly: true, indicator: 'visible', compactIndicator: true,
					});
				}
			}
			if (action instanceof MenuItemAction && action.id === 'sessions.artifacts.slides.ask') {
				return new MenuEntryActionViewItem(action, { ...options, iconOnly: false, buttonPresentation: 'secondary', buttonClassName: 'ash-slides-ask' });
			}
			return undefined;
		},
	};
}

function shapeIcon(owner: Document, action: IAction): SVGSVGElement {
	const kind = action.id.split('.').at(-1) as Exclude<SlideShape, 'rectangle'>;
	return svg(owner, 'svg', { className: 'ash-slide-shape-icon', attributes: { viewBox: '0 0 20 20', 'aria-hidden': 'true' } },
		svg(owner, 'path', { attributes: { d: shapeIconPath(kind) } }));
}

/** Keep the toolbar's split-button navigation and dismissal, replacing just the list with a grid. */
class SlideShapeActionViewItem extends DropdownWithPrimaryActionViewItem {
	private readonly useShapePath: boolean;

	constructor(menu: SubmenuItemAction, active: boolean, options: ActionViewItemOptions, views: IContextViewService) {
		const current = menu.actions.find(action => action.checked) ?? menu.actions[0];
		super({
			id: current.id, icon: current.icon ?? menu.icon, label: current.label, tooltip: current.tooltip,
			enabled: current.enabled, checked: active, run: context => current.run(context),
		}, menu, menu.actions, {
			showContextMenu: request => showShapeGrid(views, request, menu.label),
		}, { ...options, iconOnly: true, openMenuOnVerticalArrows: true });
		this.useShapePath = !current.icon;
	}

	override render(container: HTMLElement): void {
		super.render(container);
		if (this.useShapePath) this.primaryButton!.replaceChildren(shapeIcon(container.ownerDocument, this.action));
	}
}

function showShapeGrid(views: IContextViewService, request: IContextMenuDelegate, label: string): void {
	const trigger = request.dropdownTrigger!;
	const owner = trigger.ownerDocument;
	const grid = h(owner, 'div', { className: 'ash-slide-shapes', attributes: { role: 'toolbar', 'aria-label': label } });
	let selected = false;
	const { store, focus } = renderCanvasShapePicker(grid, {
		items: request.getActions(), columns: 4, navigation: 'clamp', createIcon: shapeIcon,
		onPick: action => {
			selected = true;
			const source = request.getActionsContext?.();
			views.hide();
			if (request.actionRunner) { void request.actionRunner.run(action, source); }
			else { void action.run(source); }
		},
		onCancel: () => views.hide(),
	});
	if (views.show({
		anchor: trigger.closest('.ash-split-action') ?? trigger, dropdownTrigger: trigger,
		content: grid, presentation: 'menu', closeOnTab: true,
		anchorPosition: AnchorPosition.Above, anchorAlignment: AnchorAlignment.Center, gap: 6,
		onHide: reason => { store.dispose(); request.onHide?.(!selected, reason); },
	})) {
		if (request.cancellationToken) store.add(request.cancellationToken.onCancellationRequested(() => views.hide()));
		focus();
	} else {
		store.dispose();
		request.onHide?.(true);
	}
}
