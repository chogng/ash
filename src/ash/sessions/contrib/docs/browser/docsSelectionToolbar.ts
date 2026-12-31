import { addDisposableListener } from '../../../../base/browser/dom.js';
import { AnchorPosition } from '../../../../base/browser/ui/contextview/contextview.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { Separator } from '../../../../base/common/actions.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { ToolBarMenu } from '../../../../platform/actions/browser/toolbar.js';
import { ArtifactMenuSection, getArtifactMenuSectionItem } from '../../artifact/browser/artifactActionViewItems.js';
import { textToolbarOptions } from '../../artifact/browser/artifactToolbarActions.js';
import { FloatingToolbar } from '../../../../platform/actions/browser/floatingToolbar.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { localize } from '../../../../nls.js';
import type { ArkdownEditor } from '../../../../workbench/contrib/markdown/browser/arkdown/arkdownEditor.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { getDocsMenuActionViewItem, type DocsToolbar } from './docsToolbar.js';

/** Places shared toolbar controls beside the editor-owned selection without taking its focus. */
export class DocsSelectionToolbar extends Disposable {
	private readonly domNode: HTMLElement;
	private readonly toolbar: FloatingToolbar;
	private selecting = false;
	private dismissed = false;
	private renderedState: string | undefined;
	private renderedEditor: ArkdownEditor | undefined;
	private renderedImage: HTMLElement | undefined;
	private selectionIdentity: { anchor: Node | null; anchorOffset: number; focus: Node | null; focusOffset: number; } | undefined;

	constructor(
		private readonly container: HTMLElement,
		private readonly getEditor: () => ArkdownEditor | undefined,
		private readonly docsToolbar: DocsToolbar | undefined,
		@IContextMenuService contextMenus: IContextMenuService,
		@IInstantiationService instantiation: IInstantiationService,
	) {
		super();
		const document = container.ownerDocument;
		const menus = {
			showContextMenu: (delegate: Parameters<IContextMenuService['showContextMenu']>[0]) => {
				contextMenus.showContextMenu({
					...delegate,
					getMenuClassName: () => delegate.getActions?.().some(action => action instanceof ArtifactMenuSection)
						? 'ash-docs-format-menu ash-docs-palette-menu' : 'ash-docs-format-menu',
					iconPlacement: 'leading-with-trailing-check',
					getActionViewItem: (action, options) => {
						return getArtifactMenuSectionItem(action) ?? getDocsMenuActionViewItem(action, options) ?? delegate.getActionViewItem?.(action, options);
					},
					anchorPosition: AnchorPosition.Below,
					gap: 8,
					onHide: (cancelled, reason) => {
						delegate.onHide?.(cancelled, reason);
						this.update();
					},
				});
			},
		};
		this.toolbar = this._register(instantiation.createInstance(FloatingToolbar, container, {
			menuId: Menus.DocsSelectionToolbar,
			ariaLabel: localize({ bundle: 'ash.docs', key: 'selectionFormatting' }, 'Selection formatting'),
			...textToolbarOptions(menus, { docsToolbar }, menu => docsToolbar?.selectionControl(menu)),
		}));
		this.domNode = this.toolbar.element;
		this.domNode.classList.add('ash-docs-selection-toolbar');
		this.domNode.setAttribute('data-arkdown-selection-controls', '');
		this.domNode.hidden = true;
		container.append(this.domNode);
		// Pointer activation keeps the native selection painted. Keyboard focus still uses the shared toolbar.
		this._register(addDisposableListener(this.domNode, 'mousedown', event => event.preventDefault()));
		this._register(addDisposableListener(document, 'pointerdown', event => {
			if (this.domNode.contains(event.target as Node) || this.toolbar.actions.isDropdownVisible) return;
			this.selecting = event.button === 0 && !!this.getEditor()?.domNode.contains(event.target as Node);
			this.hide();
		}, true));
		this._register(addDisposableListener(document, 'pointerup', event => {
			if (event.button !== 0) return;
			this.selecting = false;
			this.dismissed = false;
			this.update();
		}));
		this._register(addDisposableListener(document, 'selectionchange', () => {
			const selection = document.defaultView?.getSelection();
			const previous = this.selectionIdentity;
			if (!selection || selection.anchorNode !== previous?.anchor || selection.anchorOffset !== previous?.anchorOffset
				|| selection.focusNode !== previous?.focus || selection.focusOffset !== previous?.focusOffset) {
				this.dismissed = false;
			}
			this.selectionIdentity = selection ? {
				anchor: selection.anchorNode, anchorOffset: selection.anchorOffset,
				focus: selection.focusNode, focusOffset: selection.focusOffset,
			} : undefined;
			this.update();
		}));
		this._register(addDisposableListener(document, 'focusin', () => this.update()));
		this._register(addDisposableListener(container, 'keydown', event => {
			if (event.key === 'Escape' && !this.domNode.hidden && !this.toolbar.actions.isDropdownVisible) {
				event.preventDefault();
				event.stopPropagation();
				this.dismissed = true;
				this.hide();
				if (!this.getEditor()?.hasFocus()) this.getEditor()?.focus();
			}
		}));
		this._register(addDisposableListener(document, 'scroll', () => this.update(), true));
		this._register(addDisposableListener(document.defaultView!, 'resize', () => this.update()));
	}

	update(): void {
		if (this.isDisposed || this.toolbar.actions.isDropdownVisible) return;
		const editor = this.getEditor();
		const active = this.container.ownerDocument.activeElement;
		const bounds = editor?.getSelectionBounds();
		if (this.dismissed || this.selecting || !bounds || (!editor?.hasFocus() && !this.domNode.contains(active))) {
			this.hide();
			return;
		}
		const image = editor?.selectedImage;
		const state = image ? String(editor?.isPageWide) : this.docsToolbar?.paletteState;
		const wasHidden = this.domNode.hidden;
		this.domNode.hidden = false;
		if (editor !== this.renderedEditor || image?.domNode !== this.renderedImage || state !== this.renderedState) {
			if (image && editor) {
				const actions = image.getActions(editor.isPageWide);
				this.toolbar.setActions([...actions.alignment, new Separator(), ...(actions.primary ? [actions.primary] : []), new ToolBarMenu('sessions.docs.imageMore',
					localize({ bundle: 'ash.docs', key: 'more' }, 'More'), actions.more, Lxicon.ellipsisLarge)]);
			} else if (this.renderedImage) {
				this.toolbar.setActions([]);
			} else {
				this.toolbar.actions.refresh();
			}
			this.renderedState = state;
			this.renderedEditor = editor;
			this.renderedImage = image?.domNode;
		} else if (wasHidden) {
			this.toolbar.actions.relayout();
		}
		const parent = this.container.getBoundingClientRect();
		const size = this.domNode.getBoundingClientRect();
		const left = Math.max(8, Math.min(bounds.left + bounds.width / 2 - parent.left - size.width / 2, parent.width - size.width - 8));
		const above = bounds.top - parent.top - size.height - 8;
		const top = above >= 8 ? above : Math.min(bounds.bottom - parent.top + 8, parent.height - size.height - 8);
		this.domNode.style.left = `${left}px`;
		this.domNode.style.top = `${Math.max(8, top)}px`;
	}

	private hide(): void {
		this.domNode.hidden = true;
	}

	close(): void {
		this.dismissed = true;
		this.selectionIdentity = undefined;
		this.toolbar.actions.hideDropdown();
		this.hide();
		this.toolbar.setActions([]);
		this.renderedState = undefined;
		this.renderedEditor = undefined;
		this.renderedImage = undefined;
	}
}
