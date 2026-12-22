import type { ILocalizedString } from '../../../../nls.js';
import type { ArtifactWorkspaceId } from '../../artifact/common/artifactWorkspace.js';
import type { CanvasKind } from '../common/canvasKinds.js';
import type { CanvasEditorMode } from '../common/config/canvasEditorConfiguration.js';
import type { CanvasDocument } from '../common/model/canvasDocument.js';

interface CanvasDocumentOptions {
	readonly menuClassName?: string;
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
