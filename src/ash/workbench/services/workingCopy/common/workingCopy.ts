import type { Event } from '../../../../base/common/event.js';
import type { IDisposable } from '../../../../base/common/lifecycle.js';
import type { URI } from '../../../../base/common/uri.js';
import type { ISaveOptions } from '../../../common/editor.js';

/** The backing domain identifies a working copy independently from its editor pane. */
export interface IWorkingCopyIdentifier {
	readonly resource: URI;
	readonly typeId: string;
}

/** Code, custom text editors and Markdown views can share one file model. */
export const TEXT_FILE_WORKING_COPY_TYPE_ID = 'textFile';

/**
 * Format-neutral persistence lifecycle exposed by an editor domain to the Workbench.
 *
 * The implementation owns its editor model and serialization policy. The Workbench
 * uses this contract for dirty state, save/revert commands, and resource coordination.
 */
export interface IWorkingCopy extends IWorkingCopyIdentifier, IDisposable {
	readonly backupKind: 'text' | 'structuredDocument';
	readonly backupLanguageId?: string;
	readonly backupContentType?: string;
	readonly backupLabel?: string;
	readonly isDirty: boolean;
	readonly hasExternalChange: boolean;
	readonly onDidChangeDirty: Event<void>;
	readonly onDidChangeExternalChange: Event<void>;
	readonly onDidChangeContent: Event<void>;
	/** Current serialized editor-domain content used for crash recovery. */
	backup(): string;
	/** Replaces current content with a crash backup while retaining the persisted baseline. */
	restoreBackup(content: string): void | Promise<void>;
	save(signal: AbortSignal, options?: ISaveOptions): Promise<void>;
	saveAs(resource: URI, signal: AbortSignal): Promise<void>;
	revert(signal: AbortSignal): Promise<void>;
}
