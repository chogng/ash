import { MultiDiffEditorFileIsBinaryContext, MultiDiffEditorFileListContextMenu } from '../../multiDiffEditor/common/multiDiffEditor.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { URI } from '../../../../base/common/uri.js';
import { isRecord } from '../../../../base/common/types.js';
import { localize2 } from '../../../../nls.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { registerDiffEditorViewMenu } from '../../../browser/parts/editor/diffEditorCommands.js';
import { IEditorPart } from '../../../browser/parts/editor/editorPart.js';
import { ActiveEditorContext, ResourceContext, SessionsCodeEditorContext } from '../../../common/contextkeys.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { sessionWorkspaceUri, SessionChangesetOperationStatus } from '../../../services/sessions/common/session.js';
import { getSessionById, ISessionsManagementService } from '../../sessions/common/sessionsManagement.js';
import { ISessionChangesService } from '../../../services/sessions/common/sessionChangesService.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { IChangesViewService } from '../../sessions/common/changesViewService.js';
import { CHANGESET_REVIEW_ACTION_ID, OPEN_CHANGED_FILE_ACTION_ID } from '../../sessions/common/changes.js';
import { ChangesFileContext, ChangesFileHeader } from './changesFileActions.js';
import { ChangesScopeContext, SessionChangesEditor } from './sessionChangesEditor.js';

registerDiffEditorViewMenu(ContextKeyExpr.and(ActiveEditorContext.isEqualTo(SessionChangesEditor.ID), ContextKeyExpr.not(SessionsCodeEditorContext.key))!);

const editorFile = ContextKeyExpr.and(ActiveEditorContext.isEqualTo(SessionChangesEditor.ID), ContextKeyExpr.not(ChangesFileHeader.key));
const captureFile = ContextKeyExpr.and(editorFile, ContextKeyExpr.not('sessions.changesGitFile'));

class OpenChangedFileAction extends Action2 {
	constructor() {
		super({
			id: OPEN_CHANGED_FILE_ACTION_ID, title: localize2('sessions.changes.openFile', 'Open File'),
			icon: Lxicon.goToFile,
			menu: { id: MenuId.MultiDiffEditorFileToolbar, when: captureFile, group: 'navigation', order: 22 },
		});
	}
	public async run(accessor: ServicesAccessor, ...args: unknown[]): Promise<void> {
		const argument = args[0];
		if (argument instanceof ChangesFileContext) return argument.open(accessor);
		const resource = argument instanceof URI ? argument : isRecord(argument) ? argument.resource : undefined;
		if (!(resource instanceof URI)) { return; }
		const pane = accessor.get(IEditorPart).activePane;
		if (!(pane instanceof SessionChangesEditor)) { return; }
		const sessions = accessor.get(ISessionsManagementService);
		const editors = accessor.get(IEditorService);
		const change = await pane.getFileChange(resource);
		if (!change) { return; }
		const owner = 'summary' in change ? change.summary : change;
		const session = getSessionById(sessions, owner.sessionId);
		const workspace = session?.getChat(owner.threadId)?.workspace.get() ?? session?.workspace.get();
		if (!workspace) { return; }
		const root = sessionWorkspaceUri(workspace);
		const fileResource = root.with({ path: `${root.path.replace(/\/$/u, '')}/${change.file.path}` });
		await editors.openEditor({ resource: fileResource }, { pinned: true });
	}
}

registerAction2(OpenChangedFileAction);

async function setUnchangedRegions(accessor: ServicesAccessor, resource: unknown, enabled: boolean): Promise<void> {
	if (!(resource instanceof URI) && isRecord(resource)) { resource = resource.resource; }
	if (!(resource instanceof URI)) { return; }
	const pane = accessor.get(IEditorPart).activePane;
	if (!(pane instanceof SessionChangesEditor)) { return; }
	const change = await pane.getFileChange(resource);
	if (!change) { return; }
	// The shared comparison owns region folding; select the row receiving this action.
	pane.restoreViewState({ revealData: { resource: { original: change.originalUri, modified: change.modifiedUri } } });
	pane.getControl()?.updateOptions({ hideUnchangedRegions: { enabled } });
}

class ExpandFullFileAction extends Action2 {
	constructor() {
		super({
			id: 'workbench.agentSessions.changes.expandFullFile',
			title: localize2('sessions.changes.expandFullFile', 'Expand Full File'),
			icon: Lxicon.unfold,
			menu: {
				id: MenuId.MultiDiffEditorFileToolbar,
				when: ContextKeyExpr.and(captureFile, MultiDiffEditorFileIsBinaryContext.isEqualTo(false)),
				group: 'navigation', order: 23,
			},
		});
	}
	public async run(accessor: ServicesAccessor, ...args: unknown[]): Promise<void> {
		await setUnchangedRegions(accessor, args[0], false);
	}
}

class CollapseUnchangedRegionsAction extends Action2 {
	constructor() {
		super({
			id: 'workbench.agentSessions.changes.collapseUnchangedRegions',
			title: localize2('sessions.changes.collapseUnchanged', 'Collapse Unchanged Regions'),
			icon: Lxicon.fold,
			menu: {
				id: MenuId.MultiDiffEditorFileToolbar,
				when: ContextKeyExpr.and(captureFile, MultiDiffEditorFileIsBinaryContext.isEqualTo(false)),
				group: 'navigation', order: 24,
			},
		});
	}
	public async run(accessor: ServicesAccessor, ...args: unknown[]): Promise<void> {
		await setUnchangedRegions(accessor, args[0], true);
	}
}

registerAction2(ExpandFullFileAction);
registerAction2(CollapseUnchangedRegionsAction);

class PreviewChangesetFileAction extends Action2 {
	constructor() {
		super({
			id: 'workbench.agentSessions.changes.previewFile',
			title: localize2('sessions.changes.previewCommit', 'Preview commit…'),
			icon: Lxicon.gitCommit,
			precondition: ContextKeyExpr.has('sessions.changesCanPreview'),
			menu: {
				id: MenuId.MultiDiffEditorFileToolbar,
				when: editorFile,
				group: 'navigation', order: 30,
			},
		});
	}
	public async run(accessor: ServicesAccessor, ...args: unknown[]): Promise<void> {
		const argument = args[0];
		const resource = argument instanceof URI ? argument : isRecord(argument) ? argument.resource : undefined;
		if (!(resource instanceof URI)) { return; }
		const pane = accessor.get(IEditorPart).activePane;
		if (!(pane instanceof SessionChangesEditor)) { return; }
		const changes = accessor.get(ISessionChangesService);
		const change = await pane.getFileChange(resource);
		if (!change || !('summary' in change)) { return; }
		const sessionResource = URI.from({ scheme: 'ash-session', path: `/${change.summary.sessionId}`, query: new URLSearchParams({ thread: change.summary.threadId }).toString() });
		const changeset = await changes.resolveChangeset(sessionResource, change.summary.changeSetId);
		const operation = changeset.operations.get().find(operation => operation.id === 'preview');
		if (operation && operation.status !== SessionChangesetOperationStatus.Disabled && operation.status !== SessionChangesetOperationStatus.Running) {
			await changeset.invokeOperation(operation.id, { kind: 'resource', resource: change.uri });
		}
	}
}

registerAction2(PreviewChangesetFileAction);

export class ChangesetReviewAction extends Action2 {
	constructor() {
		super({
			id: CHANGESET_REVIEW_ACTION_ID, title: localize2('sessions.changes.viewed', 'Viewed'),
			icon: Lxicon.check,
			precondition: ContextKeyExpr.has('sessions.changesCanReview'),
			toggled: ContextKeyExpr.in(ResourceContext.key, 'sessions.changesReviewedFiles'),
			menu: { id: MenuId.MultiDiffEditorFileToolbar, when: editorFile, group: 'navigation', order: 1 },
		});
	}
	public async run(accessor: ServicesAccessor, ...args: unknown[]): Promise<void> {
		const argument = args[0];
		if (argument instanceof ChangesFileContext) return argument.toggleViewed();
		const resource = argument instanceof URI ? argument : isRecord(argument) ? argument.resource : undefined;
		if (resource instanceof URI) await updateReviewState(accessor, [resource]);
	}
}

async function updateReviewState(accessor: ServicesAccessor, resources: readonly URI[], reviewed?: boolean): Promise<void> {
	const editors = accessor.get(IEditorPart);
	const pane = editors.activePane;
	if (!(pane instanceof SessionChangesEditor) || !resources.length) return;
	const state = accessor.get(IChangesViewService);
	const reviewedAtStart = state.reviewedFilesObs.get();
	let previous = reviewedAtStart;
	const changedResources = new Set<string>();
	// A later edit supersedes the operation even if it returns a file to its original state.
	using reviewChanges = state.reviewedFilesObs.onDidChange(() => {
		const current = state.reviewedFilesObs.get();
		for (const uri of previous) { if (!current.has(uri)) changedResources.add(uri); }
		for (const uri of current) { if (!previous.has(uri)) changedResources.add(uri); }
		previous = current;
	});
	const changes = await Promise.all(resources.map(async resource => {
		const change = await pane.getFileChange(resource, { review: true }).catch(error => {
			if (isCancellationError(error) || editors.activePane !== pane) return undefined;
			throw error;
		});
		return change && { resource, uri: change.uri };
	}));
	if (editors.activePane !== pane) return;
	const applicable = changes.filter((change): change is NonNullable<typeof change> => !!change && !changedResources.has(change.uri.toString()));
	if (!applicable.length) return;
	const next = reviewed ?? !reviewedAtStart.has(applicable[0]!.uri.toString());
	state.setChangesetFilesReviewState(applicable.map(change => change.uri), next);
	for (const change of applicable) pane.setFileCollapsed(change.resource, next);
}

registerAction2(ChangesetReviewAction);

for (const [reviewed, id, title] of [
	[true, 'changeset.markReviewed', localize2('sessions.changes.markReviewed', 'Mark reviewed')],
	[false, 'changeset.markUnreviewed', localize2('sessions.changes.markUnread', 'Mark unreviewed')],
] as const) {
	registerAction2(class extends Action2 {
		constructor() {
			super({
				id, title, menu: {
					id: MultiDiffEditorFileListContextMenu, group: 'navigation',
					when: ContextKeyExpr.and(ActiveEditorContext.isEqualTo(SessionChangesEditor.ID),
						ContextKeyExpr.or(ChangesScopeContext.isEqualTo('all'), ChangesScopeContext.isEqualTo('turn'))),
				}
			});
		}
		async run(accessor: ServicesAccessor, items: unknown): Promise<void> {
			if (!Array.isArray(items)) return;
			const resources = items.flatMap(item => isRecord(item) && isRecord(item.modified) && item.modified.resource instanceof URI ? [item.modified.resource] : []);
			await updateReviewState(accessor, resources, reviewed);
		}
	});
}
