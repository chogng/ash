import { addDisposableListener, h, svg } from '../../../../base/browser/dom.js';
import { type IMouseWheelEvent, StandardWheelEvent } from '../../../../base/browser/mouseEvent.js';
import { ActionViewItem, type ActionViewItemOptions, ButtonActionViewItem } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { ActionBar } from '../../../../base/browser/ui/actionbar/actionbar.js';
import { DropdownMenuActionViewItem } from '../../../../base/browser/ui/dropdown/dropdownMenuActionViewItem.js';
import { getHoverDelegate } from '../../../../base/browser/ui/hover/hoverDelegate.js';
import { MenuActionViewItem, type MenuActionViewItemOptions } from '../../../../base/browser/ui/menu/menu.js';
import { MouseWheelClassifier } from '../../../../base/browser/ui/scrollbar/scrollableElement.js';
import type { IAction } from '../../../../base/common/actions.js';
import { ResolvedKeybinding } from '../../../../base/common/keybindings.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { localize, onDidChangeLanguage } from '../../../../nls.js';
import { MenuEntryActionViewItem } from '../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { MenuItemAction, SubmenuItemAction } from '../../../../platform/actions/common/actions.js';
import type { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import type { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IndexRail } from '../../../../workbench/contrib/indexRail/browser/indexRail.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { artifactAssetsAction } from '../../artifact/browser/artifactAssets.js';
import type { IArtifactWorkspace } from '../../artifact/browser/artifactWorkspaceRegistry.js';
import { artifactMenuPresentation } from '../../artifact/browser/widget/artifactContextMenu.js';
import { ArtifactWorkspaceId } from '../../artifact/common/artifactWorkspace.js';
import { type CanvasFrameNavigator, CanvasPageActionViewItem } from '../../canvasEditor/browser/canvasFrameNavigator.js';
import type { CanvasWorkingCopy } from '../../canvasEditor/browser/canvasWorkingCopy.js';
import { ActiveArtifactWorkspace } from '../../canvasEditor/browser/canvasWorkspace.js';
import { type CanvasImageSource, CanvasMediaPreview } from '../../canvasEditor/browser/rendering/canvasMedia.js';
import { renderCanvasShape } from '../../canvasEditor/browser/rendering/canvasSvgRenderer.js';
import type { CanvasEditorWidget } from '../../canvasEditor/browser/widget/canvasEditorWidget.js';
import type { CanvasShape } from '../../canvasEditor/common/model/canvasDocument.js';
import './media/slidesView.css';

export const SlidesActive = ActiveArtifactWorkspace.isEqualTo(ArtifactWorkspaceId.Slides);
export const SlidesViewContext = {
	GridView: new RawContextKey<boolean>('sessions.artifacts.slides.gridView', false),
	ShowThumbnails: new RawContextKey<boolean>('sessions.artifacts.slides.showThumbnails', true),
	ShowNotes: new RawContextKey<boolean>('sessions.artifacts.slides.showNotes', false),
	ShowRulers: new RawContextKey<boolean>('sessions.artifacts.slides.showRulers', false),
};

const scrollThreshold = 24;
const scrollIdleMs = 140;

/** All view state is per editor. Only the speaker notes belong to the document. */
export class SlidesView extends Disposable {
	private readonly grid;
	private readonly thumbnails;
	private readonly notes;
	private readonly rulers;
	private readonly text: HTMLTextAreaElement;
	private readonly guides: SVGSVGElement;
	private readonly strip: SlideThumbnailList;
	private wide = false;
	private readonly wheelClassifier = new MouseWheelClassifier();
	private lastScrollTime = -Infinity;
	private scrollDistance = 0;
	private lastGuides = '';

	constructor(private readonly editor: CanvasEditorWidget, readonly pages: CanvasFrameNavigator,
		private readonly contexts: IContextKeyService, updateNotes: (notes: string, group: object) => void) {
		super();
		this.grid = SlidesViewContext.GridView.bindTo(contexts);
		this.thumbnails = SlidesViewContext.ShowThumbnails.bindTo(contexts);
		this.notes = SlidesViewContext.ShowNotes.bindTo(contexts);
		this.rulers = SlidesViewContext.ShowRulers.bindTo(contexts);
		const owner = editor.domNode.ownerDocument;
		this.strip = this._register(new SlideThumbnailList(editor.domNode, pages, editor.workingCopy, () => {
			if (this.grid.get()) this.setGrid(false);
			editor.focus();
		}));
		this._register(editor.onDidLayout(({ width }) => {
			// Allow 160px for the sidebar and two 16px margins around a 560px slide.
			const wide = width >= 752;
			if (!width || this.wide === wide) return;
			this.wide = wide;
			this.refresh();
		}));
		this.guides = svg(owner, 'svg', { className: 'ash-slide-rulers', attributes: { 'aria-hidden': 'true' } });
		editor.addOverlay(this.guides);
		this._register(editor.onDidChangeView(() => this.drawRulers()));
		this._register(addDisposableListener(pages.previewDomNode, 'wheel', event => {
			if (!pages.isPresenting || event.ctrlKey || event.metaKey) return;
			const wheel = new StandardWheelEvent(event);
			this.scroll(wheel);
			wheel.stop();
		}, { passive: false }));
		const label = localize('sessions.artifacts.slides.notes', 'Speaker notes');
		this.text = h(owner, 'textarea', { className: 'ash-slide-notes', attributes: { 'aria-label': label, placeholder: label } });
		editor.domNode.append(this.text);
		const { model } = editor.workingCopy;
		let group = {};
		this._register(addDisposableListener(this.text, 'blur', () => { group = {}; }));
		this._register(addDisposableListener(this.text, 'input', () => updateNotes(this.text.value, group)));
		const sync = () => {
			const value = pages.selectedFrame?.speakerNotes ?? '';
			if (this.text.value !== value) { this.text.value = value; }
			this.text.disabled = editor.workingCopy.isBusy;
		};
		this._register(model.onDidChange(sync));
		this._register(editor.workingCopy.onDidChange(sync));
		this._register(pages.onDidChangeSelection(() => { group = {}; sync(); this.refresh(); }));
		sync();
		this.refresh();
	}

	get enabled() { return !this.pages.isPresenting && this.contexts.contextMatchesRules(SlidesActive); }
	get scale() { return this.editor.pageTransform.scale; }
	get isGrid() { return !!this.grid.get() && !!this.pages.selectedId; }

	scroll(wheel: IMouseWheelEvent): void {
		if (!this.pages.isPresenting && (!this.enabled || this.grid.get())) return;
		const { deltaX, deltaY, browserEvent } = wheel;
		if (wheel.shiftKey || wheel.altKey || Math.abs(deltaY) <= Math.abs(deltaX)) return;

		// Once a continuous gesture starts, even repeated wheel-sized deltas belong to it.
		this.wheelClassifier.acceptStandardWheelEvent(wheel);
		if (browserEvent.deltaMode !== 0 || browserEvent.timeStamp - this.lastScrollTime > scrollIdleMs || this.scrollDistance * deltaY < 0) {
			this.scrollDistance = 0;
		}
		this.lastScrollTime = browserEvent.timeStamp;
		if (!this.scrollDistance && this.wheelClassifier.isPhysicalMouseWheel()) {
			this.pages.move(Math.sign(deltaY));
			return;
		}
		if (Math.abs(this.scrollDistance) >= scrollThreshold) return;
		this.scrollDistance += deltaY;
		if (Math.abs(this.scrollDistance) >= scrollThreshold) this.pages.move(Math.sign(deltaY));
	}

	setGrid(visible: boolean): void {
		this.grid.set(visible);
		this.refresh();
	}

	toggleThumbnails(): void {
		this.thumbnails.set(!this.thumbnails.get());
		this.setGrid(false);
	}

	toggleNotes(): void {
		this.notes.set(!this.notes.get());
		this.setGrid(false);
	}

	toggleRulers(): void {
		this.rulers.set(!this.rulers.get());
		this.setGrid(false);
	}

	setZoom(scale: number | undefined): void {
		this.setGrid(false);
		this.editor.setPageZoom(scale);
	}

	stepZoom(direction: number): void {
		const next = Math.round(this.scale * 100) + direction * 10;
		this.setZoom(next / 100);
	}

	private refresh(): void {
		const showGrid = this.isGrid;
		const showStrip = !showGrid && !!this.pages.selectedId && !!this.thumbnails.get();
		const sidebar = showStrip && this.wide;
		const classes = this.editor.domNode.classList;
		classes.toggle('ash-slides-grid', showGrid);
		classes.toggle('ash-slides-sidebar', sidebar);
		classes.toggle('ash-slides-compact', showStrip && !this.wide);
		this.strip.setLayout(showGrid || sidebar, showStrip);
		this.text.hidden = !this.notes.get() || showGrid || !this.pages.selectedId;
		this.drawRulers();
	}

	private drawRulers(): void {
		const frame = this.pages.selectedFrame;
		const { scale, x, y } = this.editor.pageTransform;
		const key = frame && this.rulers.get() ? [scale, x, y, frame.width, frame.height].join(',') : '';
		if (key === this.lastGuides) { return; }
		this.lastGuides = key;
		this.guides.replaceChildren();
		if (!key || !frame) { return; }
		const owner = this.guides.ownerDocument;
		const unit = Math.pow(10, Math.floor(Math.log10(50 / scale)));
		const step = unit * (unit * scale >= 50 ? 1 : unit * scale >= 25 ? 2 : unit * scale >= 10 ? 5 : 10);
		for (const vertical of [false, true]) {
			const length = vertical ? frame.height : frame.width;
			const offset = vertical ? y : x;
			const group = svg(owner, 'g');
			const interval = step / 5;
			const start = Math.max(0, Math.ceil(-offset / scale / interval));
			const end = Math.min(length, ((vertical ? this.guides.clientHeight : this.guides.clientWidth) - offset) / scale);
			for (let i = start; i * interval <= end; i++) {
				const pos = offset + i * interval * scale;
				const major = i % 5 === 0;
				group.append(svg(owner, 'path', { attributes: { d: vertical ? `M0 ${pos}h${major ? 12 : 5}` : `M${pos} 0v${major ? 12 : 5}`, stroke: 'currentColor' } }));
				if (major) {
					const text = svg(owner, 'text', { attributes: { x: String(pos + 3), y: '12', fill: 'currentColor', transform: vertical ? `translate(20 0) rotate(90)` : '' } });
					text.textContent = String(i * interval);
					group.append(text);
				}
			}
			this.guides.append(group);
		}
	}
}

class SlideThumbnailList extends Disposable {
	private readonly rail: IndexRail<CanvasShape>;

	constructor(private readonly host: HTMLElement, pages: CanvasFrameNavigator, document: CanvasWorkingCopy, onActivate: () => void) {
		super();
		const owner = host.ownerDocument;
		const navigation = h(owner, 'div', { className: 'ash-slide-navigation' });
		host.prepend(navigation);
		this._register(toDisposable(() => navigation.remove()));
		const media = this._register(new CanvasMediaPreview());
		let images: ReadonlyMap<string, CanvasImageSource> | undefined;
		this.rail = this._register(new IndexRail<CanvasShape>(navigation, {
			get label() { return localize('sessions.artifacts.slides.thumbnails', 'Slide thumbnails'); },
			listClassName: 'ash-slide-thumbnails',
			placement: 'overlay',
			ariaCurrent: 'page',
			selectOnNavigate: true,
			steps: {
				previous: localize('sessions.artifacts.previousPage', 'Previous page'),
				next: localize('sessions.artifacts.nextPage', 'Next page'),
			},
			getId: frame => frame.id,
			onSelect: (id, source) => {
				pages.select(id);
				if (source === 'activate') onActivate();
			},
			createItem: ({ button }) => {
				const number = h(owner, 'span');
				const preview = svg(owner, 'svg', { attributes: { 'aria-hidden': 'true' } });
				button.append(number, preview);
				return {
					update(frame, index, previous) {
						const label = localize('sessions.artifacts.slides.number', 'Slide {0}', index + 1);
						button.setAttribute('aria-label', frame.name ? label + ' · ' + frame.name : label);
						number.textContent = String(index + 1);
						if (frame === previous) return;
						images ??= media.getSources(document.model.value, version => document.readMedia(version));
						preview.setAttribute('viewBox', `0 0 ${frame.width} ${frame.height}`);
						preview.replaceChildren(renderCanvasShape({ ...frame, x: 0, y: 0, rotation: 0 }, undefined, images));
					},
				};
			},
		}));
		const render = () => {
			images = undefined;
			this.rail.setItems(pages.frames);
		};
		this._register(document.model.onDidChange(render));
		this._register(onDidChangeLanguage(render));
		this._register(pages.onDidChangeSelection(() => this.rail.setActive(pages.selectedId)));
		render();
		this.rail.setActive(pages.selectedId);
	}

	setLayout(inline: boolean, visible: boolean): void {
		// The same grid fits one column in the sidebar and multiple columns in Grid view.
		this.rail.setInlineHost(inline ? this.host : undefined, {
			minimumColumnWidth: 200,
			// The page number and its gap precede the proportional preview.
			getHeight: (frame, width) => Math.max(20, (width - 28) * frame.height / frame.width),
		});
		if (!inline && !visible) this.rail.close();
	}
}

export function createSlidesEditorToolbarOptions(view: SlidesView, contextKeyService: IContextKeyService, menus: IContextMenuService): IArtifactWorkspace['editorToolbarOptions'] {
	return {
		contextKeyService,
		responsiveBehavior: { enabled: true },
		actionViewItemProvider: (action, options) => {
			if (action instanceof SubmenuItemAction && action.item.submenu === Menus.SlidesView) {
				return new DropdownMenuActionViewItem(action, action.actions, {
					showContextMenu: delegate => menus.showContextMenu({
						...delegate,
						...artifactMenuPresentation({
							menuClassName: 'ash-slides-view-menu',
							getMenuActionViewItem: (item, options) => createViewMenuItem(view, item, options),
						}, delegate),
						gap: 4,
					}),
				}, { ...options, iconOnly: false, indicator: 'visible' });
			}
			if (action instanceof MenuItemAction) {
				if (action.id === 'sessions.artifacts.slides.add' || action.id === artifactAssetsAction) {
					return new MenuEntryActionViewItem(action, { ...options, iconOnly: false });
				}
				if (action.id === 'sessions.artifacts.slides.pages') {
					return new CanvasPageActionViewItem(action, view.pages);
				}
			}
			return undefined;
		},
	};
}

function createViewMenuItem(view: SlidesView, action: IAction, options: MenuActionViewItemOptions) {
	if (action instanceof SubmenuItemAction && action.item.submenu === Menus.SlidesZoom) { return new ZoomActionViewItem(action, options, view); }
	if (action.id === 'sessions.artifacts.slides.actual') {
		const binding = options.getKeyBinding?.(action) ?? options.keybinding;
		const chord = binding?.chords[0];
		// Use the keycap on the number row instead of the shifted punctuation.
		if (binding?.chords.length === 1 && chord?.key === 'Digit0' && chord.shiftKey) {
			const keybinding = new ResolvedKeybinding([{ ...chord, label: '0' }], binding.operatingSystem);
			return new MenuActionViewItem(action, { ...options, getKeyBinding: () => keybinding });
		}
	}
	return undefined;
}

class ZoomButtonActionViewItem extends ButtonActionViewItem {
	constructor(action: IAction, options: ActionViewItemOptions, private readonly binding: ResolvedKeybinding | undefined) {
		super(action, options);
	}

	protected override setupTooltip(): void {
		const { id, label } = this.action;
		const chord = this.binding?.chords[0];
		// The shared equals/plus key accepts either form. Show the zoom symbol.
		const keybinding = id === 'sessions.artifacts.slides.zoomIn' && this.binding?.chords.length === 1 && chord &&
			!chord.shiftKey && !chord.altKey && (chord.metaKey || chord.ctrlKey) && (chord.key === 'Equal' || chord.key === '=')
			? new ResolvedKeybinding([{ ...chord, label: '+' }], this.binding.operatingSystem)
			: undefined;
		this._register(getHoverDelegate().setupHover({
			target: this.button.element, content: label, commandId: id, keybinding,
			groupId: 'sessions.artifacts.slides.zoom', allowInMenu: true, gap: 4, appearance: { keybindingPresentation: 'plain' },
		}));
	}
}

class ZoomActionViewItem extends ActionViewItem {
	private controls!: ActionBar;

	constructor(private readonly zoom: SubmenuItemAction, private readonly menuOptions: MenuActionViewItemOptions, private readonly view: SlidesView) {
		super(zoom, menuOptions);
	}

	override render(container: HTMLElement): void {
		container.classList.add('ash-slides-zoom', 'has-inline-actions');
		container.append(h(container.ownerDocument, 'span', this.zoom.label));
		const value = h(container.ownerDocument, 'span', { attributes: { 'aria-live': 'polite' } });
		const update = () => { value.textContent = Math.round(this.view.scale * 100) + '%'; };
		// Keep repeated zoom steps independent of the menu runner, which dismisses the popup.
		const controls = this.controls = this._register(new ActionBar(container, {
			ariaLabel: this.zoom.label,
			actions: this.zoom.actions,
			tabNavigation: 'each-action',
			actionViewItemOptions: { iconOnly: true, buttonStyles: this.menuOptions.buttonStyles },
			actionViewItemProvider: (action, options) => new ZoomButtonActionViewItem(action, options, this.menuOptions.getKeyBinding?.(action)),
		}));
		controls.context = this.actionContext;
		controls.getItemElement(0)!.after(value);
		this._register(controls.onDidRun(update));
		update();
		this._register(addDisposableListener(controls.domNode, 'keydown', event => {
			if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
		}));
	}

	override focus(): void {
		if (this.controls.domNode.closest('.ash-menu.pointer-navigation')) {
			this.controls.domNode.querySelector<HTMLButtonElement>('button:hover')?.focus();
			return;
		}
		this.controls.focus(true);
	}

	override setTabbable(tabbable: boolean): void { this.controls.setFocusable(tabbable); }
}
