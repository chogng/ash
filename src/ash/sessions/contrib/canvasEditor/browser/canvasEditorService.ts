import { Disposable } from '../../../../base/common/lifecycle.js';
import { observableValue, type IObservable } from '../../../../base/common/observable.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import type { CanvasEditorWidget } from './widget/canvasEditorWidget.js';

export const ARTIFACT_CANVAS_LAYERS_CONTAINER_ID = 'workbench.sessions.sidebar.designLayers';

export const ICanvasEditorService = createServiceIdentifier<ICanvasEditorService>('artifactCanvasEditorService');

/** Layers and properties follow the most recently focused visible editor in the window. */
export interface ICanvasEditorService {
	readonly activeEditor: IObservable<CanvasEditorWidget | undefined>;
	setActiveEditor(editor: CanvasEditorWidget): void;
	removeEditor(editor: CanvasEditorWidget): void;
}

export class CanvasEditorService extends Disposable implements ICanvasEditorService {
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
