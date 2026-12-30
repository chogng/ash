import type { IDisposable } from '../../../../base/common/lifecycle.js';
import type { IObservable, ISettableObservable } from '../../../../base/common/observable.js';
import type { ProjectScope, ProjectSummary } from '../../../../platform/projects/common/projectService.js';
import type { URI } from '../../../../base/common/uri.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import type { EditorWorkingSet } from '../../../../workbench/services/editor/common/editorWorkingSet.js';
import type { SerializedEditorInput } from '../../../../workbench/services/editor/common/editorInputSerializer.js';
import type { IResourceEditorInput } from '../../../../workbench/common/editor.js';
import type { IPageWorkingSet } from '../../../../workbench/services/sessions/common/agentWindowService.js';

export interface ISessionEditorWorkingSetRestoreState {
	readonly owner: { readonly sessionResource: URI; readonly chatResource: URI | undefined; } | undefined;
	readonly restoring: boolean;
	readonly applying: boolean;
}

/** Browser-only snapshots written before Code browser tabs joined editor working sets. */
export const LEGACY_CODE_BROWSER_STATE_KEY = 'sessions.browser.editorState';

export const conversationWorkingSetKey = (id: string): string => 'chat:' + id;
export const isConversationWorkingSet = (key: string | undefined): boolean => key?.startsWith('chat:') === true;
export const artifactWorkingSetKey = (owner?: string): string => 'artifacts:' + (owner ?? 'standalone');
export const isArtifactWorkingSet = (key: string): boolean => key.startsWith('artifacts:');
export const projectWorkingSetKey = (scope: ProjectScope | 'catalog', id: string): string => `project:${scope}:${id}`;
export const isProjectWorkingSet = (key: string | undefined): boolean => key?.startsWith('project:') === true;

/** Each entry supplies its owner to the same restoration queue. */
export interface ISessionEditorWorkingSetHost {
	readonly restoreEnabled: IObservable<boolean>;
	readonly pageWorkingSet?: IObservable<IPageWorkingSet | undefined>;
	readonly conversation?: IObservable<{ readonly id: string; readonly draftId?: string; } | undefined>;
	/** These editors stay with their owner when a new draft adopts the other tabs. */
	readonly isSessionScopedEditor: (input: IResourceEditorInput | SerializedEditorInput) => boolean;
	canCapture(): boolean;
	isDocumentEntry(): boolean;
	/** Updates entry-specific editor inputs after the document working set is ready. */
	onRestored(signal: AbortSignal): Promise<void>;
	onEmptyDraftReleased(draftId: string): void;
	/** Future captures of a live draft belong to the newly created thread. */
	onArtifactOwnerChanged?(from: string, to: string): void;
}

export const ISessionEditorWorkingSetService = createServiceIdentifier<ISessionEditorWorkingSetService>('sessionEditorWorkingSetService');

export interface ISessionEditorWorkingSetService {
	readonly _serviceBrand: undefined;
	readonly restoreState: IObservable<ISessionEditorWorkingSetRestoreState>;
	readonly isRestoringEditors: boolean;
	readonly activeWorkingSetId?: string;
	/** Product tabs share the editor host without replacing the document grid. */
	getArtifactWorkingSet(owner: string | undefined): EditorWorkingSet | undefined;
	saveArtifactWorkingSet(owner: string | undefined, state: EditorWorkingSet | undefined): void;
	/** A retained view binds to the selection saved with its working set. */
	getViewState(workingSetId: string, viewId: string): ISettableObservable<string | undefined>;
	/** Reconcile only the scope of a complete local project catalog, including archived projects. */
	pruneProjectWorkingSets(scope: ProjectScope, projects: readonly Pick<ProjectSummary, 'id'>[]): void;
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
