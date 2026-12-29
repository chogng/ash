import type { IFloatingToolbarOptions } from '../../../../platform/actions/browser/floatingToolbar.js';
import type { ArtifactCommentPin } from '../../artifact/browser/artifactCommentPin.js';
import type { CanvasTextShape, CanvasTextStyle, CanvasTextToggle } from '../common/model/canvasText.js';
import type { IAction } from '../../../../base/common/actions.js';
import type { Event } from '../../../../base/common/event.js';
import type { IDisposable } from '../../../../base/common/lifecycle.js';
import type { MenuId } from '../../../../platform/actions/common/actions.js';
import type { DocumentCommands } from '../common/commands/documentCommands.js';
import type { CanvasEditorMode, CanvasTool } from '../common/config/canvasEditorConfiguration.js';
import type { CanvasBounds, CanvasPoint } from '../../canvas/common/canvasGeometry.js';
import type { CanvasShape } from '../common/model/canvasDocument.js';
import type { ShapeEntry } from '../common/model/hitTest.js';
import type { CanvasSelection } from '../common/canvasSelection.js';
import type { CanvasViewport } from '../../canvas/common/canvasViewport.js';
import type { CanvasImageSource } from './rendering/canvasMedia.js';
import type { CanvasWorkingCopy } from './canvasWorkingCopy.js';

/** A sampled scene carries presentation geometry without changing the editable document. */
export interface CanvasScene {
	readonly shapes: readonly CanvasShape[];
	readonly opacity: ReadonlyMap<string, number>;
}

/** DOM events and pointer capture stay in browser input; drawing receives design coordinates. */
export interface CanvasDrawingParticipant {
	readonly preview: CanvasShape | undefined;
	begin(point: CanvasPoint, modifiers?: { shift: boolean; alt: boolean; tolerance: number; }): boolean;
	update(point: CanvasPoint, modifiers?: { shift: boolean; alt: boolean; }): void;
	end(): void;
	complete(): boolean;
	cancel(): void;
}

export interface ICanvasDrawingContribution extends CanvasDrawingParticipant {
	readonly onDidChange: Event<void>;
}

/** The editor retains ownership while a mode lends its controls to the active pane. */
export interface ICanvasModeProperties {
	readonly propertiesHelp: string;
	dockProperties(container: HTMLElement): IDisposable;
}

export type CanvasInteraction = 'edit' | 'select' | 'none';

export interface CanvasShapeDrag {
	readonly start: CanvasPoint;
	readonly end: CanvasPoint;
}

/** Optional capabilities are owned by a single editor instance and released with it. */
export interface ICanvasEditorContribution extends IDisposable {
	/** A dedicated menu presentation replaces the shared canvas controls. */
	readonly toolMenu?: Pick<IFloatingToolbarOptions, 'horizontalInset' | 'actionViewItemProvider'>;
	readonly registeredToolKeys?: ReadonlySet<string>;
	getDocumentActions?(): readonly IAction[];
	getSelectionActions?(shape: CanvasShape): readonly IAction[];
	createShape?(bounds: CanvasBounds, kind?: 'rectangle' | 'ellipse', drag?: CanvasShapeDrag): CanvasShape;
	createText?(draft: CanvasTextShape): CanvasTextShape;
	readonly layer?: HTMLElement;
	readonly overlay?: HTMLElement;
	readonly propertySection?: HTMLElement;
	readonly sectionHelp?: string;
	readonly modeProperties?: ICanvasModeProperties;
	readonly onDidChangeScene?: Event<void>;
	readonly exportFormats?: ReadonlyMap<string, () => Promise<void>>;
	getScene?(): CanvasScene;
	/** A presentation can anchor review to its current frame independently of the design selection. */
	readonly presentedFrame?: {
		readonly surface: HTMLElement;
		readonly reviewArea?: Element;
		pause(): void;
		readonly id: string | undefined;
		reveal(id: string): HTMLElement | undefined;
		insertionPoint(event?: DragEvent): CanvasPoint | undefined;
	};
	setActive?(active: boolean): void;
	setVisible?(visible: boolean): void;
	focus?(): boolean;
	/** Entries pair local shapes with their world coordinates, including drag previews. */
	afterRender?(scale: number, shapes: readonly CanvasShape[], entries: readonly ShapeEntry[]): void;
	updateSelection?(shape: CanvasShape | undefined, busy: boolean): void;
	getAccessibleContent?(): string | undefined;
	describeShape?(shape: CanvasShape): string | undefined;
}

export interface ICanvasPropertiesContribution {
	readonly page: HTMLElement;
	readonly components: HTMLElement;
	readonly resources: HTMLElement;
	readonly shapeSections: readonly HTMLElement[];
	createFillControl(presentation?: 'field' | 'swatch'): HTMLElement;
	readonly layoutGuide: HTMLElement;
	getExportSection(label?: string): HTMLElement;
	/** Explicit page color or its live preview. An untouched page has neither. */
	readonly background: string | undefined;
	readonly preview: CanvasShape | undefined;
	cancel(): void;
	focus(): void;
	readonly domNode: HTMLElement;
	update(shape: CanvasShape | undefined, isVisible: boolean, page?: CanvasShape): void;
	getActions(): readonly IAction[];
}

export interface ICanvasTextContribution {
	insertText(text: string, style?: CanvasTextStyle): boolean;
	focus(): void;
	readonly editingId: string | undefined;
	readonly typingStyleId: string | undefined;
	readonly typingStyle: CanvasTextStyle | undefined;
	readonly range: { start: number; end: number; } | undefined;
	readonly onDidChangeSelection: Event<void>;
	edit(id: string, returnTo?: string): void;
	finish(commit?: boolean): void;
	update(): void;
	format(style: CanvasTextStyle, styleId?: string): void;
	selectAll(): void;
	getAccessibleContent(): string;
	toggleFormat(format: CanvasTextToggle): void;
}

/** Each editor owns one contribution set; the set releases its feature instances together. */
export interface ICanvasEditorExtensions extends IDisposable {
	readonly tools?: ICanvasEditorContribution;
	readonly drawing: ICanvasDrawingContribution;
	readonly text: ICanvasTextContribution;
	readonly properties: ICanvasPropertiesContribution;
	readonly byId: ReadonlyMap<string, ICanvasEditorContribution>;
	readonly byMode: ReadonlyMap<CanvasEditorMode, ICanvasEditorContribution>;
}

export interface CanvasEditorContributionContext {
	getToolAnchor(id: string): HTMLElement | undefined;
	readonly ownerDocument: Document;
	readonly editorDomNode: HTMLElement;
	readonly canvasDomNode: HTMLElement;
	readonly viewport: Readonly<Pick<CanvasViewport, 'panX' | 'panY' | 'scale'>>;
	readonly overlayDomNode: SVGGElement;
	toDesignPoint(point: { readonly clientX: number; readonly clientY: number; }): CanvasPoint;
	readonly workingCopy: CanvasWorkingCopy;
	readonly commands: DocumentCommands;
	readonly selection: CanvasSelection;
	getTool(): CanvasTool;
	setTool(tool: CanvasTool): void;
	editText(id: string, returnTo?: string): void;
	ensureVisible(bounds: CanvasBounds): void;
	getMode(): CanvasEditorMode;
	setMode(mode: CanvasEditorMode): void;
	revealShape(id: string): void;
	comment(id: string, anchor: HTMLElement): void;
	createCommentPin(parent: HTMLElement, open: (anchor: HTMLElement) => void): ArtifactCommentPin;
	getInteraction(): CanvasInteraction;
	finishEditing(): void;
	importVideo(): Promise<void>;
	selectShape(id: string): void;
	renderCanvas(): void;
	focusCanvas(): void;
	runFileOperation(operation: () => Promise<void>): Promise<void>;
}

export interface CanvasRenderState {
	readonly shapes: readonly CanvasShape[];
	readonly images: ReadonlyMap<string, CanvasImageSource>;
	readonly selectedShapes: readonly CanvasShape[];
	readonly draft: CanvasShape | undefined;
	readonly showPathHandles: boolean;
	readonly showWidthHandles?: boolean;
	readonly gradient?: { paintId?: string; stopId?: string; };
	readonly blur?: { effectId?: string; handle: 'start' | 'end'; };
	readonly selectedWidthPoints?: ReadonlySet<string>;
	readonly selectionRect?: { x: number; y: number; width: number; height: number; };
	readonly activeContour?: number;
	readonly selectedNodes?: ReadonlySet<number>;
	readonly scale: number;
	readonly opacity: ReadonlyMap<string, number> | undefined;
}

export interface ICanvasEditorView extends IDisposable {
	readonly domNode: HTMLElement;
	readonly overlayDomNode: SVGGElement;
	setFocused(isFocused: boolean): void;
	setTool(tool: CanvasTool): void;
	applyTransform(viewport: CanvasViewport): void;
	render(state: CanvasRenderState): void;
}

export interface CanvasEditorContributionFactory {
	readonly floatingToolbarMenuId: MenuId;
	createCanvasView(ownerDocument: Document): ICanvasEditorView;
	createFeatures(context: CanvasEditorContributionContext): ICanvasEditorExtensions;
}
