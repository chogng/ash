import type { IDimension } from '../../base/browser/dom.js';
import { Orientation, Sash, SashState, type IHorizontalSashLayoutProvider, type IVerticalSashLayoutProvider } from '../../base/browser/ui/sash/sash.js';
import { Disposable, MutableDisposable, toDisposable, type IDisposable } from '../../base/common/lifecycle.js';
import type { DesktopAuxiliaryBarPart } from './parts/desktopAuxiliaryBarPart.js';
import { FloatingDetails } from '../../workbench/browser/floatingDetails.js';
import { localize } from '../../nls.js';
import { NO_GRID_EDGE_INSETS, type IGridEdgeInsets } from '../../workbench/browser/parts/partGrid/partGridGap.js';
import type { SessionsDetailsPosition } from '../../workbench/services/sessions/common/configuration.js';

interface IDockedAuxiliaryBarHost {
	getTopInset(): number;
	setEditorContentInsets(insets: IGridEdgeInsets): void;
	setEditorContentVisible(visible: boolean): void;
	setSize(size: number, vertical: boolean): void;
	commitSize(size: number, vertical: boolean): void;
	resetSize(vertical: boolean): void;
}

export interface DockedAuxiliaryBarLayout {
	readonly part: DesktopAuxiliaryBarPart;
	readonly requestedSize: number | undefined;
	readonly minimumSize: number;
	readonly minimumEditorSize: number;
	readonly position: SessionsDetailsPosition;
	readonly editorVisible: boolean;
	readonly hideWhenConstrained?: boolean;
	readonly collapse?: () => void;
}

/** Positions a retained AuxiliaryBarPart below the editor group's header and owns its resize sashes. */
export class DockedAuxiliaryBarController extends Disposable {
	static readonly MIN_WIDTH = 220;
	private static readonly COLLAPSE_WIDTH = 4;
	private readonly floating = this._register(new MutableDisposable<FloatingDetails>());

	private readonly sideSash: Sash;
	private readonly horizontalSash: Sash;
	private width = 0;
	private top = 0;
	private left = 0;
	private height = 0;
	private topInset = 0;
	private position: SessionsDetailsPosition = 'right';
	private layingOut = false;
	private collapse: (() => void) | undefined;

	constructor(private editor: HTMLElement, private readonly host: IDockedAuxiliaryBarHost) {
		super();
		this.sideSash = this.createSash(Orientation.VERTICAL, {
			getVerticalSashLeft: () => this.position === 'left' ? this.width : this.left,
			getVerticalSashTop: () => this.topInset,
			getVerticalSashHeight: () => this.height,
		});
		this.horizontalSash = this.createSash(Orientation.HORIZONTAL, {
			getHorizontalSashTop: () => this.position === 'top' ? this.top + this.height : this.top,
			getHorizontalSashWidth: () => this.width,
		});
	}

	private createSash(orientation: Orientation, provider: IVerticalSashLayoutProvider | IHorizontalSashLayoutProvider): Sash {
		const sash = this._register(new Sash(this.editor, provider, { orientation }));
		sash.element.classList.add('ash-editor-docked-auxiliarybar-sash');
		sash.state = SashState.Disabled;
		sash.element.hidden = true;
		const vertical = orientation === Orientation.HORIZONTAL;
		let startSize = 0;
		let collapsed = false;
		let startPosition = this.position;
		this._register(sash.onDidStart(() => {
			startSize = vertical ? this.height : this.width;
			startPosition = this.position;
			collapsed = false;
		}));
		this._register(sash.onDidChange(event => {
			if (collapsed || startPosition !== this.position) return;
			const delta = vertical ? event.currentY - event.startY : event.currentX - event.startX;
			const requestedSize = startSize + (startPosition === 'top' || startPosition === 'left' ? delta : -delta);
			if (this.collapse && requestedSize < DockedAuxiliaryBarController.COLLAPSE_WIDTH) {
				collapsed = true;
				this.collapse();
			} else {
				this.host.setSize(requestedSize, vertical);
			}
		}));
		this._register(sash.onDidEnd(() => {
			const size = vertical ? this.height : this.width;
			if (!collapsed && startPosition === this.position && !sash.element.hidden && size > 0) this.host.commitSize(size, vertical);
		}));
		this._register(sash.onDidReset(() => this.host.resetSize(vertical)));
		return sash;
	}

	public get size(): IDimension { return { width: this.width, height: this.height }; }

	public setContainer(editor: HTMLElement, part: DesktopAuxiliaryBarPart): void {
		if (this.editor === editor) return;
		const focused = part.domNode.ownerDocument.activeElement as HTMLElement | null;
		const restoreFocus = part.domNode.contains(focused);
		this.floating.clear();
		this.editor = editor;
		editor.append(this.sideSash.element, this.horizontalSash.element, part.domNode);
		if (restoreFocus) focused?.focus({ preventScroll: true });
	}

	public dock(part: DesktopAuxiliaryBarPart, home: HTMLElement): IDisposable {
		const { domNode } = part;
		this.editor.append(domNode);
		return toDisposable(() => {
			domNode.classList.remove('ash-editor-docked-auxiliarybar');
			delete domNode.dataset.detailsPosition;
			for (const property of ['top', 'left', 'width', 'height']) domNode.style.removeProperty(property);
			home.append(domNode);
		});
	}

	public layout(dimension: IDimension, options: DockedAuxiliaryBarLayout): void {
		// Applying the content inset can synchronously cause another editor layout.
		if (this.layingOut) return;
		this.layingOut = true;
		try {
			const { part, requestedSize, editorVisible, minimumSize, minimumEditorSize, hideWhenConstrained, position } = options;
			this.collapse = options.collapse;
			this.position = position;
			const floating = editorVisible && position === 'floating';
			this.topInset = Math.min(this.host.getTopInset(), dimension.height);
			const bodyHeight = dimension.height - this.topInset;
			const vertical = position === 'top' || position === 'bottom';
			const bodySize = vertical ? bodyHeight : dimension.width;
			if (floating && requestedSize !== undefined && dimension.width > 16 && bodyHeight > 48) {
				for (const sash of [this.sideSash, this.horizontalSash]) {
					sash.element.hidden = true;
					sash.state = SashState.Disabled;
				}
				this.host.setEditorContentInsets(NO_GRID_EDGE_INSETS);
				this.host.setEditorContentVisible(true);
				const overlay = this.floating.value ??= new FloatingDetails(this.editor, {
					domNode: part.domNode,
					minimumWidth: part.minimumWidth,
					getTitle: () => part.getActiveComposite()?.getTitle() ?? localize('sessions.details.title', 'Details'),
					onDidChangeTitle: part.onDidCompositeOpen,
					layout: size => part.layout(size),
				});
				part.domNode.classList.add('ash-editor-docked-auxiliarybar');
				part.domNode.dataset.detailsPosition = 'floating';
				part.setVisible(true);
				const size = overlay.layout(dimension, this.topInset, requestedSize);
				this.width = size.width;
				this.height = size.height;
				return;
			}
			if (this.floating.value) {
				this.floating.clear();
				this.editor.append(part.domNode);
			}
			const available = Math.max(0, bodySize - minimumEditorSize);
			let size = 0;
			if (!floating && requestedSize !== undefined) {
				if (!editorVisible) size = bodySize;
				else if (!hideWhenConstrained || available >= minimumSize) size = Math.min(Math.max(minimumSize, requestedSize), available);
			}
			this.width = vertical ? dimension.width : size;
			this.height = vertical ? size : bodyHeight;
			this.left = position === 'right' ? dimension.width - this.width : 0;
			this.top = position === 'bottom' ? dimension.height - this.height : this.topInset;
			const visible = this.width > 0 && this.height > 0;
			const split = visible && editorVisible && position !== 'floating';
			part.domNode.classList.add('ash-editor-docked-auxiliarybar');
			if (visible && editorVisible) part.domNode.dataset.detailsPosition = position;
			else delete part.domNode.dataset.detailsPosition;
			Object.assign(part.domNode.style, {
				top: `${this.top}px`, left: `${this.left}px`, width: `${this.width}px`, height: `${this.height}px`,
			});
			part.setVisible(visible);
			if (visible) part.layout(this.size);
			this.host.setEditorContentInsets(split ? { ...NO_GRID_EDGE_INSETS, [position]: size } : NO_GRID_EDGE_INSETS);
			this.host.setEditorContentVisible(!visible || editorVisible);
			for (const [sash, enabled] of [[this.sideSash, split && !vertical], [this.horizontalSash, split && vertical]] as const) {
				sash.element.hidden = !enabled;
				sash.state = enabled ? SashState.Enabled : SashState.Disabled;
				if (enabled) {
					sash.element.dataset.detailsPosition = position;
					sash.layout();
				}
			}
		} finally {
			this.layingOut = false;
		}
	}
}
