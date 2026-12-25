import { buildAgentHostSessionWorkspace } from './agentHostSessionWorkspace.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from './agentHostSessionsProvider.js';
import { hasSelectedCodeWorkspace } from './sessionsManagement.js';
import type { ISessionComposerState, ISessionFileChange } from '../../../services/sessions/common/session.js';
import type { TurnChangeFile, TurnChangeSetSummary } from '../../../../platform/agentHost/common/agentTurnChanges.js';
import { StorageScope, type IStorageService } from '../../../../platform/storage/common/storage.js';
import { RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { getMultiDiffEditorFileListViewMode, setMultiDiffEditorFileListViewMode } from '../../multiDiffEditor/common/multiDiffEditor.js';

export const SESSION_CHANGES_EDITOR_ID = 'ash.sessions.changesEditor';
export const CHANGESET_REVIEW_ACTION_ID = 'changeset.review';
export const OPEN_CHANGED_FILE_ACTION_ID = 'workbench.agentSessions.changes.openFile';
export const VIEW_SESSION_CHANGES_COMMAND_ID = 'workbench.agentSessions.action.viewChanges';
export const CreatePullRequestFocusedContext = new RawContextKey<boolean>('sessions.createPullRequestFocused', false);

export function migrateChangesViewMode(storage: IStorageService): void {
	const shared = getMultiDiffEditorFileListViewMode(storage);
	if (shared !== undefined) return;
	const previous = storage.get('sessions.changes.viewMode', StorageScope.PROFILE);
	if (previous === 'list' || previous === 'tree') setMultiDiffEditorFileListViewMode(storage, previous);
}

export function getDraftChangesTarget(draft: ISessionComposerState | undefined) {
	const source = draft?.workspace;
	if (!draft || !hasSelectedCodeWorkspace(draft) || !source || (source.type !== 'local' && source.type !== 'ssh' && source.type !== 'remote')) return undefined;
	const workspace = buildAgentHostSessionWorkspace(source);
	return workspace ? { draftId: draft.untitledSessionId, providerId: draft.providerId ?? LOCAL_AGENT_HOST_PROVIDER_ID, workspace } : undefined;
}

/** A Turn can have a separate capture for each repository it changed. */
export function getCapturedTurnIds(captures: readonly TurnChangeSetSummary[]): string[] {
	return [...new Set(captures.filter(capture => capture.captureState !== 'discarded' && capture.statistics.files > 0).map(capture => capture.turnId))];
}

/** File actions and their counts must refer to the same captures across repositories. */
export function getTurnChangesSummary(changes: readonly TurnChangeSetSummary[], turnId: string, sealedOnly: boolean) {
	const captures: TurnChangeSetSummary[] = [];
	let files = 0, additions = 0, deletions = 0;
	for (const change of changes) {
		if (change.turnId !== turnId || change.statistics.files <= 0) continue;
		if (sealedOnly ? change.captureState !== 'sealed' : change.captureState === 'discarded') continue;
		captures.push(change);
		files += change.statistics.files;
		additions += change.statistics.additions;
		deletions += change.statistics.deletions;
	}
	return captures.length ? { captures, statistics: { files, additions, deletions } } : undefined;
}

/** Backend checkpoint files have no single Turn capture or commit selection. */
export interface IChangesThreadFileItem extends Pick<ISessionFileChange, 'uri' | 'originalUri' | 'modifiedUri' | 'insertions' | 'deletions'> {
	readonly type: 'file';
	readonly id: string;
	readonly sessionId: string;
	readonly threadId: string;
	readonly repositoryId: string;
	readonly revision: string;
	readonly file: TurnChangeFile;
	readonly warnings: readonly string[];
}
