import type { CanvasShapeDefinition } from './canvasShapeDefinitions.js';
import type { CanvasExportTarget } from './export/canvasExport.js';
import type { ArtifactExportFormat } from '../../artifact/browser/artifactExport.js';
import type { IDisposable } from '../../../../base/common/lifecycle.js';
import type { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import type { Constructor } from '../../../../platform/instantiation/common/descriptors.js';
import type { CanvasWorkspace } from './canvasWorkspace.js';
import type { CanvasEditorWidget } from './widget/canvasEditorWidget.js';
import type { CanvasWorkingCopy } from './workingCopy/canvasWorkingCopy.js';
import { localize, type ILocalizedString } from '../../../../nls.js';
import { getArtifactTitle } from '../../../../workbench/contrib/sessions/browser/artifact/artifactKindPresentation.js';
import type { CanvasKind } from '../../canvas/common/canvasKinds.js';
import type { CanvasAsset, CanvasDocument, CanvasShape } from '../../canvas/common/model/canvasDocument.js';
import type { canvasObjectLink } from '../../canvas/common/model/canvasInteractions.js';
import type { CanvasHtmlLayout } from '../../canvas/browser/export/canvasHtmlRenderer.js';
import type { CanvasImageSource } from '../../canvas/browser/rendering/canvasMedia.js';

export interface CanvasPageReader extends IDisposable {
	read(indices: readonly number[], signal: AbortSignal): Promise<{
		frames: readonly CanvasShape[];
		assets: readonly CanvasAsset[];
		media: ReadonlyMap<string, Uint8Array>;
	}>;
}

export interface CanvasWorkspaceDescriptor {
	readonly ctor: Constructor<CanvasWorkspace>;
	readonly help: string;
	readonly detail?: (document: CanvasWorkingCopy) => string;
}

export interface CanvasDocumentOptions {
	/** Ordered creation presets for this document kind. The first is the initial choice. */
	readonly shapes?: readonly CanvasShapeDefinition[];
	/** Standalone editor pane ID when this document kind does not mount CanvasEditor. */
	readonly editorId?: string;
	readonly workspace?: CanvasWorkspaceDescriptor;
	/** A page workspace owns its tools and edits one frame at a time. */
	readonly pageView?: {
		cover(shapes: readonly CanvasShape[], coverFrameId: string | undefined): CanvasShape | undefined;
		createPageReader?(services: IInstantiationService, id: string): Promise<CanvasPageReader>;
		readonly textPresets: readonly { readonly label: string; readonly fontSize: number; readonly fontWeight: number; }[];
		backgroundLabels(): { color: string; value: string; opacity: string; };
		propertiesHelp(): string;
	};
	/** Offer linked text styles from this document alongside font sizes. */
	readonly textStyles?: boolean;
	/** Optional toggleable background grid owned by the canvas editor. */
	readonly grid?: { readonly size: number; };
	/** Use the caller's approved design libraries when creating and editing a draft. */
	readonly designSystems?: boolean;
	/** Object hyperlinks are optional even when the workspace supports rich text. */
	readonly editableObjectLink?: typeof canvasObjectLink;
	/** Return the paintable body when a compound object has a separate text label. */
	labeledShapeBody?(shape: CanvasShape): CanvasShape | undefined;
	readonly untitled?: ILocalizedString;
	/** Opt into a public HTML snapshot independently of local export formats. */
	readonly publicHtmlLayout?: CanvasHtmlLayout;
	/** A sequence can project a film or cover without exposing the surrounding board. */
	readonly sequence?: {
		frames(document: CanvasDocument): readonly CanvasShape[] | undefined;
		preview(owner: Document, frames: readonly CanvasShape[], images: ReadonlyMap<string, CanvasImageSource>, signal: AbortSignal): Promise<string | undefined>;
		render(frames: readonly CanvasShape[], images: ReadonlyMap<string, CanvasImageSource>): string;
	};
	toolView?(document: CanvasDocument): { format: string; inspect(objectId?: string): string; } | undefined;
	provideExports(document: CanvasExportTarget, editor?: CanvasEditorWidget): readonly ArtifactExportFormat[];
	toolsHelp?(): string;
	suggestTitle?(document: CanvasDocument): string | undefined;
}

const documentOptions = new Map<CanvasKind, CanvasDocumentOptions>();

export function registerCanvasDocumentOptions(kind: CanvasKind, options: CanvasDocumentOptions): void {
	if (documentOptions.has(kind)) throw new Error(`Duplicate canvas document options: ${kind}`);
	const shapes = options.shapes ?? [];
	if (new Set(shapes.map(shape => shape.id)).size !== shapes.length) throw new Error(`Duplicate shape ID in ${kind}`);
	documentOptions.set(kind, options);
}

export function getCanvasDocumentOptions(kind: CanvasKind): CanvasDocumentOptions | undefined {
	return documentOptions.get(kind);
}

export function canvasPreviewScene(document: CanvasDocument): CanvasDocument {
	const pages = getCanvasDocumentOptions(document.mode)?.pageView;
	const frame = pages ? pages.cover(document.shapes, document.coverFrameId)
		: document.shapes.find(shape => shape.kind === 'frame' && shape.visible !== false);
	return frame ? { ...document, shapes: [frame] } : document;
}

export function canvasDocumentName(document: CanvasDocument, kind?: CanvasKind): string {
	const options = kind && getCanvasDocumentOptions(kind);
	return document.title || options?.suggestTitle?.(document) || options?.untitled?.value
		|| getCanvasDocumentOptions(document.mode)?.untitled?.value
		|| localize('sessions.artifacts.untitled', 'Untitled {0}', getArtifactTitle(document.mode));
}

export function canvasFillTarget(kind: CanvasKind, shape: CanvasShape): CanvasShape {
	return getCanvasDocumentOptions(kind)?.labeledShapeBody?.(shape) ?? shape;
}
