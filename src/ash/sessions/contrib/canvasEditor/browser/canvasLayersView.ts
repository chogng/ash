import { NativeBoard, NativeLeaf } from '../../canvas/common/model/canvasNativeBoard.js';
import { canvasShapeNames, layerName } from '../../canvas/common/model/canvasShapes.js';
import './canvasViews.css';
import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { autorunWithStore, type IObservable } from '../../../../base/common/observable.js';
import { localize } from '../../../../nls.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { WorkbenchObjectTree } from '../../../../platform/list/browser/listService.js';
import { ViewPane, type IViewPaneOptions } from '../../../../workbench/browser/parts/views/viewPane.js';
import type { CanvasShape } from '../../canvas/common/model/canvasDocument.js';
import { ICanvasEditorService, registerCanvasEditorTarget } from './canvasEditorService.js';
import type { CanvasEditorWidget } from './widget/canvasEditorWidget.js';

type LayerElement = CanvasShape | NativeLeaf;
interface CanvasLayer { readonly element: LayerElement; readonly children?: readonly CanvasLayer[]; }

function shapeLabel(shape: LayerElement): string {
	if (shape instanceof NativeLeaf) return canvasShapeNames[shape.kind].value;
	const label = layerName(shape);
	return shape.scrollPosition === 'fixed' ? localize('sessions.design.interactions.fixedLayer', '{0} (Fixed)', label) : shape.scrollPosition === 'sticky' ? localize('sessions.design.interactions.stickyLayer', '{0} (Sticky)', label) : label;
}

const layerIcons = {
	text: Lxicon.text, image: Lxicon.image, group: Lxicon.layers, frame: Lxicon.frame,
	rectangle: Lxicon.square, ellipse: Lxicon.circle, path: Lxicon.shape,
};

/** The sidebar and page inspector share paint order, selection and editing shortcuts. */
export class CanvasLayersWidget extends Disposable {
	private readonly tree: WorkbenchObjectTree<LayerElement>;

	constructor(
		container: HTMLElement,
		editorSource: IObservable<CanvasEditorWidget | undefined>,
		compact: boolean,
		@IConfigurationService configuration: IConfigurationService,
		@IContextKeyService contextKeys: IContextKeyService,
	) {
		super();
		container.classList.add('ash-design-layers');
		const empty = h(container.ownerDocument, 'p', { className: 'ash-design-panel-message' });
		empty.textContent = localize('sessions.design.layersEmpty', 'Draw an object to add a layer.');
		const treeContainer = h(container.ownerDocument, 'div', { className: 'ash-design-layers-tree' });
		container.append(empty, treeContainer);
		this._register(contextKeys.createScoped(treeContainer)).createKey('sessionsDesignLayersFocused', true);
		this.tree = this._register(new WorkbenchObjectTree(treeContainer, {
			configurationService: configuration,
			ariaLabel: localize('sessions.design.layers', 'Layers'),
			multipleSelectionSupport: true,
			modelOptions: { identityProvider: { getId: shape => shape.id } },
			keyboardNavigationLabelProvider: { getKeyboardNavigationLabel: shapeLabel },
			...(compact ? { getHeight: () => 28, indent: 18, indentGuides: 'none' as const, expandOnlyOnTwistieClick: true, selectionPresentation: 'subtle' as const } : {}),
			renderElement: shape => {
				const label = h(container.ownerDocument, 'span', { className: 'ash-design-layer-label' }, shapeLabel(shape));
				if (!compact) return label;
				const row = h(container.ownerDocument, 'span', { className: 'ash-design-layer-item' });
				appendIcon(layerIcons[shape.kind], row);
				row.append(label);
				return row;
			},
		}));
		this._register(addDisposableListener(treeContainer, 'keydown', event => {
			if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
				event.preventDefault(); event.stopPropagation();
				editorSource.get()?.objectContext.showContextMenu(treeContainer, () => this.focus());
			}
		}));
		this._register(this.tree.onDidChangeSelection(event => {
			if (event.browserEvent) editorSource.get()?.selectShapes(event.elements.map(shape => shape.id));
		}));
		this._register(autorunWithStore((reader, store) => {
			const editor = editorSource.read(reader);
			if (editor) store.add(registerCanvasEditorTarget(treeContainer, editor));
			let renderedShapes: readonly LayerElement[] | undefined = [];
			let active: string | undefined;
			let selectedIds: ReadonlySet<string> | undefined;
			const refresh = (): void => {
				const shapes = editor?.editableShapes;
				const board = shapes && NativeBoard.get(shapes);
				// A translation preserves the layer labels, order and selection IDs.
				const source = board?.leaves ?? shapes;
				const changed = source !== renderedShapes;
				if (changed) {
					renderedShapes = source;
					// Frontmost objects appear first, without changing the document's paint order.
					const layers = (items: readonly LayerElement[]): CanvasLayer[] => [...items].reverse().map(element => {
						if (element.kind === 'frame' || element.kind === 'group') return { element, children: layers(board?.leaves ?? element.children) };
						return { element };
					});
					this.tree.setChildren(layers(board && !board.frame ? board.leaves : shapes ?? []));
				}
				empty.hidden = !!shapes?.length;
				const selection = editor?.selection.ids;
				if (!changed && selection === selectedIds) return;
				selectedIds = selection;
				const ids = selection ? [...selection] : [];
				const selected = ids.at(-1);
				if (compact && active !== selected) {
					active = selected;
					if (selected && this.tree.isCollapsed(selected) !== undefined) {
						this.tree.expandTo(selected);
						this.tree.setFocus(selected);
						this.tree.reveal(selected);
					}
				}
				this.tree.setSelection(ids);
			};
			if (editor) store.add(editor.onDidChangeView(refresh));
			refresh();
		}));
	}
	public focus(): void { this.tree.domFocus(); }
}

export class CanvasLayersViewPane extends ViewPane {
	private readonly layers: CanvasLayersWidget;

	constructor(
		container: HTMLElement,
		options: IViewPaneOptions,
		@ICanvasEditorService editors: ICanvasEditorService,
		@IInstantiationService instantiation: IInstantiationService,
	) {
		super(container, options);
		this.layers = this._register(instantiation.createInstance(CanvasLayersWidget, this.contentElement, editors.activeEditor, false));
	}

	public override focus(): void { this.layers.focus(); }

	public override getOptimalWidth(): number {
		const left = this.contentElement.getBoundingClientRect().left;
		const range = this.contentElement.ownerDocument.createRange();
		let width = 0;
		for (const label of this.contentElement.querySelectorAll('.ash-design-layer-label')) {
			range.selectNodeContents(label);
			width = Math.max(width, label.getBoundingClientRect().left - left + range.getBoundingClientRect().width);
		}
		return Math.ceil(width);
	}
}
