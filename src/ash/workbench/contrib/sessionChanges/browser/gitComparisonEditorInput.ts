import { hash } from '../../../../base/common/hash.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import type { GitComparisonFile } from '../../../../platform/git/common/localGitService.js';
import { createMultiDiffEditorInput, type MultiDiffEditorInput, type MultiDiffEditorInputItem } from '../../multiDiffEditor/browser/multiDiffEditorInput.js';
import { buildAgentHostSessionWorkspace } from '../../sessions/common/agentHostSessionWorkspace.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../../sessions/common/agentHostSessionsProvider.js';
import { hasSelectedCodeWorkspace } from '../../sessions/common/sessionsManagement.js';
import type { ISessionComposerState } from '../../../services/sessions/common/session.js';

export function getDraftChangesTarget(draft: ISessionComposerState | undefined) {
	const source = draft?.workspace;
	if (!draft || !hasSelectedCodeWorkspace(draft) || !source || (source.type !== 'local' && source.type !== 'ssh' && source.type !== 'remote')) return undefined;
	const workspace = buildAgentHostSessionWorkspace(source);
	return workspace ? { draftId: draft.untitledSessionId, providerId: draft.providerId ?? LOCAL_AGENT_HOST_PROVIDER_ID, workspace } : undefined;
}

function gitFileStatus(file: GitComparisonFile) {
	if (file.originalPath && file.originalPath !== file.path) return 'renamed';
	// An omitted preview can have two missing sides, regardless of the actual change.
	if (file.omission) return undefined;
	if (file.original.kind === 'missing') return 'added';
	if (file.modified.kind === 'missing') return 'deleted';
	return 'modified';
}

/** Presents a Git snapshot with file links resolved against its authorized checkout. */
export function createGitComparisonEditorInput(source: URI, root: URI, files: readonly GitComparisonFile[], label: string): MultiDiffEditorInput {
	const items = files.map((file): MultiDiffEditorInputItem => {
		const originalPath = file.originalPath ?? file.path;
		const modifiedResource = URI.joinPath(root, file.path);
		const unavailableMessage = file.omission === 'fileSizeLimit'
			? localize({ bundle: 'ash.sessions', key: 'sessions.changes.fileSizeLimit' }, 'A version of this file exceeds the preview size limit.')
			: file.omission === 'comparisonSizeLimit'
				? localize({ bundle: 'ash.sessions', key: 'sessions.changes.comparisonSizeLimit' }, 'Partial comparison. This preview was omitted because of the total size limit.')
				: undefined;
		// Two groups can compare the same worktree before and after an external edit.
		const revision = file.revision ?? hash(file.omission ?? [file.original, file.modified]);
		return {
			id: file.path,
			patch: file.omission ? undefined : file.patch,
			alignment: file.alignment,
			label: file.originalPath ? `${file.originalPath} → ${file.path}` : file.path,
			fileList: { path: file.path, originalPath: file.originalPath ?? undefined, status: gitFileStatus(file) },
			binary: file.original.kind === 'binary' || file.modified.kind === 'binary',
			unavailableMessage,
			contextKeys: { 'sessions.changesGitFile': true },
			original: {
				resource: URI.joinPath(source, originalPath).with({ query: `side=before&revision=${revision}` }),
				preferredResource: URI.joinPath(root, originalPath), readOnly: true, initialText: file.original.kind === 'text' ? file.original.text : ''
			},
			modified: {
				resource: URI.joinPath(source, file.path).with({ query: `side=after&revision=${revision}` }),
				preferredResource: modifiedResource, readOnly: true, initialText: file.modified.kind === 'text' ? file.modified.text : ''
			},
			goToFile: file.modified.kind === 'missing' ? undefined : { resource: modifiedResource },
		};
	});
	return createMultiDiffEditorInput(source, items, label);
}
