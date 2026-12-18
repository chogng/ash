import type { IDisposable } from '../../../../base/common/lifecycle.js';
import type { IObservable } from '../../../../base/common/observable.js';
import type { URI } from '../../../../base/common/uri.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import type { SerializedEditorInput } from '../../../../workbench/services/editor/common/editorInputSerializer.js';
import type { IResourceEditorInput } from '../../../../workbench/common/editor.js';

export interface ISessionEditorWorkingSetRestoreState {
	readonly owner: { readonly sessionResource: URI; readonly chatResource: URI | undefined; } | undefined;
	readonly restoring: boolean;
	readonly applying: boolean;
}

/** Browser-only snapshots written before Code browser tabs joined editor working sets. */
export const LEGACY_CODE_BROWSER_STATE_KEY = 'sessions.browser.editorState';

export const conversationWorkingSetKey = (id: string): string => 'chat:' + id;
export const isConversationWorkingSet = (key: string | undefined): boolean => key?.startsWith('chat:') === true;

/** Both entry types supply an owner to the same restoration queue. */
export interface ISessionEditorWorkingSetHost {
	readonly restoreEnabled: IObservable<boolean>;
	readonly conversation?: IObservable<{ readonly id: string; readonly draftId?: string; } | undefined>;
	/** These editors stay with their owner when a new draft adopts the other tabs. */
	readonly isSessionScopedEditor: (input: IResourceEditorInput | SerializedEditorInput) => boolean;
	canCapture(): boolean;
	isDocumentEntry(): boolean;
	/** Updates entry-specific editor inputs after the document working set is ready. */
	onRestored(signal: AbortSignal): Promise<void>;
	onEmptyDraftReleased(draftId: string): void;
}

export const ISessionEditorWorkingSetService = createServiceIdentifier<ISessionEditorWorkingSetService>('sessionEditorWorkingSetService');

export interface ISessionEditorWorkingSetService {
	readonly restoreState: IObservable<ISessionEditorWorkingSetRestoreState>;
	readonly isRestoringEditors: boolean;
	readonly activeWorkingSetId?: string;
	start(host: ISessionEditorWorkingSetHost): void;
	whenSettled(): Promise<void>;
	captureOutgoingEditors(): Promise<void>;
	/** Checkpoint restored Browser and Terminal tabs when startup completes. */
	checkpoint(): Promise<void>;
	checkpointEntry(): Promise<void>;
	/** Retain a live editor while its Part is hidden. Its owner still handles session switches. */
	registerEditorToRetain(input: IResourceEditorInput): IDisposable;
	shouldRetainEditor(input: IResourceEditorInput): boolean;
	hasDraftEditors(draftId: string): boolean;
}
