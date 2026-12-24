import { CancellationToken } from '../../../base/common/cancellation.js';
import { VSBuffer } from '../../../base/common/buffer.js';
import { type IDisposable } from '../../../base/common/lifecycle.js';
import { type URI } from '../../../base/common/uri.js';
import { createServiceIdentifier } from '../../../platform/instantiation/common/instantiation.js';
import { type TextEdit, type WorkspaceEdit } from '../../common/languages.js';
import { type ICodeEditor } from '../editorBrowser.js';
import type { TextModelEditSource } from '../../common/textModelEditSource.js';

export const IBulkEditService = createServiceIdentifier<IBulkEditService>('bulkEditService');

export interface WorkspaceEditMetadata {
	readonly label?: string;
	readonly needsConfirmation?: boolean;
}

export interface WorkspaceFileEditOptions {
	readonly contents?: Promise<VSBuffer>;
	readonly overwrite?: boolean;
	readonly ignoreIfExists?: boolean;
	readonly ignoreIfNotExists?: boolean;
	readonly recursive?: boolean;
}

interface ResourceTextEditLike {
	readonly expectedText?: string;
	readonly resource: URI;
	readonly textEdit: TextEdit;
	readonly versionId?: number;
	readonly metadata?: WorkspaceEditMetadata;
}

interface ResourceFileEditLike {
	readonly oldResource?: URI;
	readonly newResource?: URI;
	readonly options?: WorkspaceFileEditOptions;
	readonly metadata?: WorkspaceEditMetadata;
}

export abstract class ResourceEdit {
	protected constructor(readonly metadata?: WorkspaceEditMetadata) { }

	static convert(edit: WorkspaceEdit): (ResourceTextEdit | ResourceFileEdit)[] {
		return edit.edits.map(entry => {
			if (ResourceTextEdit.is(entry)) {
				return ResourceTextEdit.lift(entry);
			}
			if (ResourceFileEdit.is(entry)) {
				return ResourceFileEdit.lift(entry);
			}
			throw new TypeError('Unsupported workspace edit');
		});
	}
}

export class ResourceTextEdit extends ResourceEdit {
	static is(candidate: unknown): candidate is ResourceTextEdit {
		const value = candidate as Partial<ResourceTextEdit> | undefined;
		return candidate instanceof ResourceTextEdit || Boolean(value?.resource && value.textEdit);
	}

	static lift(edit: ResourceTextEdit | ResourceTextEditLike): ResourceTextEdit {
		return edit instanceof ResourceTextEdit
			? edit
			: new ResourceTextEdit(edit.resource, edit.textEdit, edit.versionId, edit.metadata, undefined, edit.expectedText);
	}

	constructor(
		readonly resource: URI,
		readonly textEdit: TextEdit,
		readonly versionId: number | undefined = undefined,
		metadata?: WorkspaceEditMetadata,
		/** Ordered language edits capture the baseline of each document step. */
		readonly snapshot?: { readonly expectedText?: string; },
		readonly expectedText: string | undefined = snapshot?.expectedText,
	) {
		super(metadata);
	}
}

export class ResourceFileEdit extends ResourceEdit {
	static is(candidate: unknown): candidate is ResourceFileEdit {
		const value = candidate as Partial<ResourceFileEdit> | undefined;
		return candidate instanceof ResourceFileEdit || Boolean(value?.oldResource || value?.newResource);
	}

	static lift(edit: ResourceFileEdit | ResourceFileEditLike): ResourceFileEdit {
		return edit instanceof ResourceFileEdit
			? edit
			: new ResourceFileEdit(edit.oldResource, edit.newResource, edit.options ?? {}, edit.metadata);
	}

	constructor(
		readonly oldResource: URI | undefined,
		readonly newResource: URI | undefined,
		readonly options: WorkspaceFileEditOptions = {},
		metadata?: WorkspaceEditMetadata,
	) {
		super(metadata);
		if (!oldResource && !newResource) throw new TypeError('File edit requires a source or target resource');
	}
}

export interface IBulkEditOptions {
	readonly editor?: ICodeEditor;
	readonly progress?: { report(value: unknown): void; };
	readonly token?: CancellationToken;
	/** Checks application authority after preview and preflight, immediately before mutation. */
	readonly validateBeforeCommit?: () => Promise<void>;
	readonly showPreview?: boolean;
	readonly label?: string;
	readonly code?: string;
	readonly quotableLabel?: string;
	readonly undoRedoSource?: unknown;
	readonly undoRedoGroupId?: number;
	readonly confirmBeforeUndo?: boolean;
	readonly respectAutoSaveConfig?: boolean;
	/** The caller owns persistence of these resources, including rollback writes. */
	readonly skipSaveForResources?: readonly URI[];
	readonly reason?: TextModelEditSource;
}

export type IBulkEditResult = {
	readonly ariaSummary: string;
	readonly isApplied: false;
} | {
	readonly ariaSummary: string;
	readonly isApplied: true;
	readonly undo: () => Promise<void>;
	readonly resources: readonly URI[];
};

export type IBulkEditPreviewHandler = (edits: ResourceEdit[], options?: IBulkEditOptions) => Promise<ResourceEdit[]>;

export interface IBulkEditService {
	readonly _serviceBrand: undefined;
	hasPreviewHandler(): boolean;
	setPreviewHandler(handler: IBulkEditPreviewHandler): IDisposable;
	apply(edit: ResourceEdit[] | WorkspaceEdit, options?: IBulkEditOptions): Promise<IBulkEditResult>;
}

/** A captured document version or content no longer matches the shared model. */
export class WorkspaceEditConflictError extends Error { }
