import type { IAction } from '../../../../base/common/actions.js';
import type { CanvasWorkingCopy } from './canvasWorkingCopy.js';
import { localize, type ILocalizedString } from '../../../../nls.js';
import type { ArtifactWorkspaceId } from '../../artifact/common/artifactWorkspace.js';
import type { CanvasKind } from '../common/canvasKinds.js';
import type { CanvasEditorMode } from '../common/config/canvasEditorConfiguration.js';
import type { CanvasDocument, CanvasShape } from '../common/model/canvasDocument.js';
import type { CanvasImageSource } from './rendering/canvasMedia.js';

export type CanvasShareLayout = 'pages' | 'presentation' | 'board' | 'motion';

interface CanvasDocumentOptions {
	/** A page workspace owns its tools and edits one frame at a time. */
	readonly pageView?: {
		readonly textPresets: readonly { readonly label: string; readonly fontSize: number; readonly fontWeight: number; }[];
		backgroundLabels(): { color: string; value: string; opacity: string; };
		propertiesHelp(): string;
	};
	readonly standaloneFileAction?: 'open' | 'saveCopy';
	readonly openTitle?: ILocalizedString;
	readonly saveTitle?: ILocalizedString;
	readonly packageRequiredMessage?: ILocalizedString;
	readonly untitled?: ILocalizedString;
	readonly initialMode?: CanvasEditorMode;
	readonly copy?: {
		readonly title: ILocalizedString;
		readonly filename: string;
		message(name: string): string;
	};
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

const documentOptions = new Map<ArtifactWorkspaceId | CanvasKind, CanvasDocumentOptions>();

export function registerCanvasDocumentOptions(kind: ArtifactWorkspaceId | CanvasKind, options: CanvasDocumentOptions): void {
	if (documentOptions.has(kind)) throw new Error(`Duplicate canvas document options: ${kind}`);
	documentOptions.set(kind, options);
}

export function getCanvasDocumentOptions(kind: ArtifactWorkspaceId | CanvasKind): CanvasDocumentOptions | undefined {
	return documentOptions.get(kind);
}

export function offersCanvasCopy(document: CanvasWorkingCopy): boolean {
	return document.artifactKind !== undefined || getCanvasDocumentOptions(document.mode)?.standaloneFileAction === 'saveCopy';
}

/** Exports belong to the selected document, even when no editor is open. */
export function getCanvasExportActions(document: CanvasWorkingCopy): readonly IAction[] {
	const defaults: IAction[] = [];
	if (offersCanvasCopy(document)) defaults.push({
		id: 'sessions.artifacts.canvas.exportCopy', label: document.copyTitle.value, tooltip: '',
		get enabled() { return !document.isBusy; }, run: () => document.saveCopy(),
	});
	defaults.push({
		id: 'sessions.artifacts.canvas.exportSvg', label: localize('sessions.design.export', 'Export SVG'), tooltip: '',
		get enabled() { return !document.isBusy; }, run: () => document.exportDocument(),
	});
	return getCanvasDocumentOptions(document.kind)?.exportActions?.(document, defaults) ?? defaults;
}
