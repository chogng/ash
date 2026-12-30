import { closestAcrossShadowRoots, getActiveElement } from '../../../../base/browser/dom.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { observableValue, type IObservable } from '../../../../base/common/observable.js';
import { createServiceIdentifier, type ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import type { CanvasEditorWidget } from './widget/canvasEditorWidget.js';

export const ARTIFACT_CANVAS_LAYERS_CONTAINER_ID = 'workbench.sessions.sidebar.designLayers';

export const ICanvasEditorService = createServiceIdentifier<ICanvasEditorService>('artifactCanvasEditorService');

// The Layers tree can be hosted outside the editor, including in a detached window.
const targets = new WeakMap<Element, CanvasEditorWidget>();

export function registerCanvasEditorTarget(element: HTMLElement, editor: CanvasEditorWidget) {
	targets.set(element, editor);
	return toDisposable(() => targets.delete(element));
}

export function getCanvasEditor(element: Element | null): CanvasEditorWidget | undefined {
	const root = closestAcrossShadowRoots(element, '.ash-sessions-design-view, .ash-design-layers-tree');
	return root ? targets.get(root) : undefined;
}

export function getFocusedCanvasEditor(accessor: ServicesAccessor): CanvasEditorWidget | undefined {
	return getCanvasEditor(getActiveElement(accessor.get(ILayoutService).activeContainer.ownerDocument));
}

/** Layers and properties follow the most recently focused visible editor in the window. */
export interface ICanvasEditorService {
	readonly _serviceBrand: undefined;
	readonly activeEditor: IObservable<CanvasEditorWidget | undefined>;
	setActiveEditor(editor: CanvasEditorWidget): void;
	removeEditor(editor: CanvasEditorWidget): void;
}

export class CanvasEditorService extends Disposable implements ICanvasEditorService {
	declare readonly _serviceBrand: undefined;
	private readonly visible = new Set<CanvasEditorWidget>();
	private readonly active = observableValue<CanvasEditorWidget | undefined>(this, undefined);
	public readonly activeEditor: IObservable<CanvasEditorWidget | undefined> = this.active;

	public setActiveEditor(editor: CanvasEditorWidget): void {
		this.visible.delete(editor);
		this.visible.add(editor);
		this.active.set(editor);
	}

	public removeEditor(editor: CanvasEditorWidget): void {
		if (this.visible.delete(editor) && this.active.get() === editor) {
			this.active.set([...this.visible].at(-1));
		}
	}

	protected override disposeCore(): void {
		this.visible.clear();
		this.active.set(undefined);
		super.disposeCore();
	}
}
