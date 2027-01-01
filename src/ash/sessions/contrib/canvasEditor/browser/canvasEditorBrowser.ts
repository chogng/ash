import type { CanvasShapeDefinition } from './canvasShapeDefinitions.js';
import type { Constructor } from '../../../../platform/instantiation/common/descriptors.js';
import { registerCanvasModeAction, type CanvasModeAction } from './canvasEditorActions.js';
import type { CanvasComments } from './canvasComments.js';
import type { CanvasTextEditor } from './widget/canvasTextEditor.js';
import type { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import type { FloatingToolbar, IFloatingToolbarOptions } from '../../../../platform/actions/browser/floatingToolbar.js';
import type { MenuId } from '../../../../platform/actions/common/actions.js';
import type { CanvasTextShape } from '../../canvas/common/model/canvasText.js';
import type { Event } from '../../../../base/common/event.js';
import type { IDisposable } from '../../../../base/common/lifecycle.js';
import type { DocumentCommands } from '../../canvas/common/commands/documentCommands.js';
import type { CanvasKind } from '../../canvas/common/canvasKinds.js';
import type { CanvasEditorMode, CanvasTool } from '../common/canvasEditorModes.js';
import type { CanvasBounds, CanvasPoint, CanvasViewport } from '../../canvas/common/canvasGeometry.js';
import type { CanvasShape } from '../../canvas/common/model/canvasDocument.js';
import type { ShapeEntry } from '../../canvas/common/model/canvasShapes.js';
import type { CanvasSelection } from '../common/canvasSelection.js';
import type { CanvasImageSource } from '../../canvas/browser/rendering/canvasMedia.js';
import type { CanvasWorkingCopy } from './workingCopy/canvasWorkingCopy.js';

/** A sampled scene carries presentation geometry without changing the editable document. */
export interface CanvasScene {
	readonly shapes: readonly CanvasShape[];
	readonly opacity: ReadonlyMap<string, number>;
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

/** Local and world geometry for this paint, including transient drag previews. */
export interface CanvasRenderContext {
	readonly scale: number;
	readonly shapes: readonly CanvasShape[];
	readonly entries: readonly ShapeEntry[];
	readonly selected: readonly ShapeEntry[];
	readonly blockedByAncestor: boolean;
}

/** A fixed scene exposes one editable frame and its tools. */
export interface IFixedSceneEditor {
	readonly playbackMode: CanvasEditorMode;
	readonly sceneToolbarMenu: MenuId;
	readonly sceneLabel: string;
	readonly currentFrame: Extract<CanvasShape, { kind: 'frame'; }> | undefined;
	readonly sceneRoots: readonly CanvasShape[];
}

/** Optional capabilities are owned by a single editor instance and released with it. */
export interface ICanvasEditorContribution extends IDisposable {
	readonly fixedScene?: IFixedSceneEditor;
	/** A dedicated menu presentation replaces the shared canvas controls. */
	readonly toolMenu?: Pick<IFloatingToolbarOptions, 'actionViewItemProvider'>;
	createText?(draft: CanvasTextShape): CanvasTextShape;
	readonly layer?: HTMLElement;
	readonly overlay?: HTMLElement;
	readonly propertySection?: HTMLElement;
	readonly sectionHelp?: string;
	readonly modeProperties?: ICanvasModeProperties;
	readonly onDidChangeScene?: Event<void>;
	getScene?(): CanvasScene;
	/** A presentation can anchor review to its current frame independently of the design selection. */
	readonly presentedFrame?: {
		/** A finite player replaces the board, including its tools, for the duration of playback. */
		readonly view: HTMLElement;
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
	afterRender?(state: CanvasRenderContext): void;
	updateSelection?(shape: CanvasShape | undefined, busy: boolean): void;
	getAccessibleContent?(): string | undefined;
	describeShape?(shape: CanvasShape): string | undefined;
}

export interface CanvasSelectionArea {
	readonly left: number;
	readonly right: number;
	readonly top: number;
	readonly bottom: number;
	readonly avoid?: { readonly top: number; readonly bottom: number; };
}

export interface ICanvasEditor {
	readonly contextKeys: IContextKeyService;
	getSelectionArea(): CanvasSelectionArea | undefined;
	readonly toolbar: FloatingToolbar;
	readonly ownerDocument: Document;
	readonly domNode: HTMLElement;
	readonly canvasDomNode: HTMLElement;
	previewLayers(): IDisposable;
	readonly viewport: Readonly<Pick<CanvasViewport, 'panX' | 'panY' | 'scale'>>;
	readonly overlayDomNode: SVGGElement;
	hitTest(point: CanvasPoint, deep?: boolean): CanvasShape | undefined;
	toDesignPoint(point: { readonly clientX: number; readonly clientY: number; }): CanvasPoint;
	readonly workingCopy: CanvasWorkingCopy;
	readonly imageSources: ReadonlyMap<string, CanvasImageSource>;
	readonly commands: DocumentCommands;
	readonly selection: CanvasSelection;
	captureSelection(): () => boolean;
	readonly currentTool: CanvasTool;
	readonly shapes: readonly CanvasShapeDefinition[];
	readonly preferredShape: CanvasShapeDefinition | undefined;
	startShape(id: string): void;
	setTool(tool: CanvasTool): void;
	readonly text: CanvasTextEditor;
	showTextMenu(anchor: HTMLElement | MouseEvent): void;
	ensureVisible(bounds: CanvasBounds): void;
	readonly currentMode: CanvasEditorMode;
	setMode(mode: CanvasEditorMode): void;
	revealShape(id: string): void;
	readonly comments: CanvasComments;
	readonly interaction: CanvasInteraction;
	finishEditing(): void;
	importMedia(kind: 'image' | 'video'): Promise<void>;
	selectShape(id: string): void;
	renderShapes(): void;
	focus(): void;
	runFileOperation(operation: () => Promise<void>): Promise<void>;
}

interface CanvasContributionOptions {
	readonly kind?: CanvasKind;
	readonly mode?: CanvasModeAction & { readonly id: CanvasEditorMode; };
}

const contributions = new Map<Constructor<ICanvasEditorContribution>, CanvasContributionOptions>();

export function registerCanvasEditorContribution(ctor: Constructor<ICanvasEditorContribution>, options: CanvasContributionOptions = {}): void {
	if (contributions.has(ctor)) throw new Error('Duplicate canvas editor contribution: ' + ctor.name);
	if (options.mode) registerCanvasModeAction(options.mode.id, { ...options.mode, contribution: ctor });
	contributions.set(ctor, options);
}

export function getCanvasEditorContributions(): ReadonlyMap<Constructor<ICanvasEditorContribution>, CanvasContributionOptions> {
	return contributions;
}
