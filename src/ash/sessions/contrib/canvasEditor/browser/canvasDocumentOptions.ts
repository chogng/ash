import type { IAction } from '../../../../base/common/actions.js';
import type { IDisposable } from '../../../../base/common/lifecycle.js';
import type { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import type { Constructor } from '../../../../platform/instantiation/common/descriptors.js';
import type { CanvasWorkspace } from './canvasWorkspace.js';
import type { CanvasWorkingCopy } from './canvasWorkingCopy.js';
import { localize, type ILocalizedString } from '../../../../nls.js';
import { getArtifactTitle } from '../../../../workbench/contrib/sessions/browser/artifact/artifactKindPresentation.js';
import type { CanvasKind, CanvasEditorMode } from '../common/canvasKinds.js';
import type { CanvasAsset, CanvasDocument, CanvasShape } from '../common/model/canvasDocument.js';
import { canvasLinkFrames } from '../common/model/canvasInteractions.js';
import type { CanvasImageSource } from './rendering/canvasMedia.js';

export type CanvasShareLayout = 'pages' | 'presentation' | 'board' | 'motion';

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

export interface CanvasPageExportFormat {
	readonly id: string;
	readonly extension: string;
	readonly title: ILocalizedString;
	run(document: CanvasWorkingCopy, pageId?: string): Promise<void>;
}

export interface CanvasDocumentOptions {
	/** Omitted when this kind uses the workspace of another mode, as Motion does with Design. */
	readonly workspace?: CanvasWorkspaceDescriptor;
	/** A page workspace owns its tools and edits one frame at a time. */
	readonly pageView?: {
		readonly exportFormats: readonly CanvasPageExportFormat[];
		createPageReader?(services: IInstantiationService, id: string): Promise<CanvasPageReader>;
		readonly textPresets: readonly { readonly label: string; readonly fontSize: number; readonly fontWeight: number; }[];
		backgroundLabels(): { color: string; value: string; opacity: string; };
		propertiesHelp(): string;
	};
	/** Offer linked text styles from this document alongside font sizes. */
	readonly textStyles?: boolean;
	/** Object hyperlinks are optional even when the workspace supports rich text. */
	readonly objectLinks?: 'objects' | 'images';
	/** Return the paintable body when a compound object has a separate text label. */
	labeledShapeBody?(shape: CanvasShape): CanvasShape | undefined;
	readonly standaloneFileAction?: 'open' | 'saveCopy';
	readonly openTitle?: ILocalizedString;
	readonly saveTitle?: ILocalizedString;
	readonly packageRequiredMessage?: ILocalizedString;
	readonly untitled?: ILocalizedString;
	readonly initialMode?: CanvasEditorMode;
	readonly copyFilename?: string;
	readonly share?: CanvasShareLayout;
	/** A sequence can project a film or cover without exposing the surrounding board. */
	readonly sequence?: {
		frames(document: CanvasDocument): readonly CanvasShape[] | undefined;
		render(frames: readonly CanvasShape[], images: ReadonlyMap<string, CanvasImageSource>, animate: boolean): string;
	};
	toolView?(document: CanvasDocument): { format: string; inspect(objectId?: string): string; } | undefined;
	exportActions?(document: CanvasWorkingCopy, defaults: readonly IAction[]): readonly IAction[];
	toolsHelp?(): string;
	suggestTitle?(document: CanvasDocument): string | undefined;
}

const documentOptions = new Map<CanvasKind, CanvasDocumentOptions>();

export function registerCanvasDocumentOptions(kind: CanvasKind, options: CanvasDocumentOptions): void {
	if (documentOptions.has(kind)) throw new Error(`Duplicate canvas document options: ${kind}`);
	documentOptions.set(kind, options);
}

export function getCanvasDocumentOptions(kind: CanvasKind): CanvasDocumentOptions | undefined {
	return documentOptions.get(kind);
}

export function canvasDocumentName(document: CanvasDocument, kind?: CanvasKind, filename?: string): string {
	const options = kind && getCanvasDocumentOptions(kind);
	return document.title || options?.suggestTitle?.(document) || options?.untitled?.value || filename
		|| getCanvasDocumentOptions(document.mode)?.untitled?.value
		|| localize('sessions.artifacts.untitled', 'Untitled {0}', getArtifactTitle(document.mode));
}

export function canvasFillTarget(kind: CanvasKind, shape: CanvasShape): CanvasShape {
	return getCanvasDocumentOptions(kind)?.labeledShapeBody?.(shape) ?? shape;
}

export function offersCanvasCopy(document: CanvasWorkingCopy): boolean {
	return document.artifactKind !== undefined || getCanvasDocumentOptions(document.mode)?.standaloneFileAction === 'saveCopy';
}

/** Exports belong to the selected document, even when no editor is open. */
export function getCanvasExportActions(document: CanvasWorkingCopy, currentPage?: () => string | undefined): readonly IAction[] {
	const formats = document.pageViewOptions?.exportFormats;
	if (formats) return formats.map(format => ({
		id: format.id, label: format.title.value, tooltip: '',
		get enabled() { return !document.isBusy && !document.isDisposed && canvasLinkFrames(document.model.value.shapes).length > 0; },
		run: () => format.run(document, currentPage?.()),
	}));
	const defaults: IAction[] = [];
	if (offersCanvasCopy(document)) defaults.push({
		id: 'sessions.artifacts.canvas.exportCopy', label: document.copyTitle.value, tooltip: '',
		get enabled() { return !document.isDisposed && !document.isFileBusy; }, run: async () => { await document.saveCopy(); },
	});
	defaults.push({
		id: 'sessions.artifacts.canvas.exportSvg', label: localize('sessions.design.export', 'Export SVG'), tooltip: '',
		get enabled() { return !document.isBusy; }, run: () => document.exportDocument(),
	});
	return getCanvasDocumentOptions(document.kind)?.exportActions?.(document, defaults) ?? defaults;
}
