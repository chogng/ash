import { isCancellationError } from '../../../../base/common/errors.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { throwIfCancelled } from '../../../../base/common/cancellation.js';
import { raceCancellationError } from '../../../../base/common/async.js';
import { equals } from '../../../../base/common/objects.js';
import { canPreviewTurnChange, type IChatService } from '../../../services/chat/common/chatService.js';
import type { TurnChangeFile, TurnChangeFileContents, TurnChangeSetSummary, TurnCommitPreview } from '../../../../platform/agentHost/common/agentTurnChanges.js';
import { createMultiDiffEditorInput, type MultiDiffEditorInput, type MultiDiffEditorInputItem } from '../../multiDiffEditor/browser/multiDiffEditorInput.js';
import { type IActiveSessionThread, type ISessionFileChange, createSessionFileChange } from '../../../services/sessions/common/session.js';
import { getTurnChangesSummary } from '../common/changes.js';

export type TurnMultiDiffScope = 'currentTurn' | 'throughCurrentTurn' | 'previousTurn';

/** Resolves immutable Turn change sets into one composed review input. */
export async function createTurnMultiDiffEditorInput(
	chatService: IChatService,
	active: { readonly session: Pick<IActiveSessionThread['session'], 'sessionId'>; readonly threadId: string; },
	scope: TurnMultiDiffScope | { readonly turnId: string; },
	changeSetIds?: readonly string[],
	signal?: AbortSignal,
): Promise<MultiDiffEditorInput> {
	const { session: { sessionId }, threadId } = active;
	if (typeof scope !== 'string') {
		const result = await readTurnChangesComparison(chatService, { sessionId, threadId, turnId: scope.turnId }, signal);
		if (!result) throw new Error(localize('chat.turnChanges.unavailable', 'This turn’s file changes are no longer available.'));
		return result.input;
	}
	const changeSets = await listTurnChanges(chatService, sessionId, threadId, signal);
	const selected = changeSetIds === undefined ? selectChangeSets(changeSets, scope) : changeSetIds.map(id => {
		const changeSet = changeSets.find(candidate => candidate.changeSetId === id);
		if (!changeSet) throw new Error(`Turn change set '${id}' is no longer available.`);
		return changeSet;
	});
	const latest = selected.at(-1);
	if (!latest) throw new Error('No Turn changes are available for this selection.');
	const repositoryChangeSets = selected.filter(changeSet => changeSet.repositoryId === latest.repositoryId);
	const composed = await readComposedTurnFiles(chatService, repositoryChangeSets, signal);
	const items = composed.map(turnFileInput);
	const ids = repositoryChangeSets.map(changeSet => changeSet.changeSetId);
	const source = URI.parse(`ash-multi-diff:/turn/${scope}?session=${encodeURIComponent(sessionId)}&thread=${encodeURIComponent(threadId)}&changes=${encodeURIComponent(ids.join(','))}`);
	return createMultiDiffEditorInput(source, items, turnScopeLabel(scope), {
		kind: 'external',
		providerId: 'sessions.turn',
		label: turnScopeLabel(scope),
		repositoryId: latest.repositoryId,
		branchName: latest.targetBranch,
	});
}

async function listTurnChanges(chat: IChatService, sessionId: string, threadId: string, signal?: AbortSignal) {
	if (signal) throwIfCancelled(signal);
	const pending = chat.listTurnChanges(sessionId, threadId);
	const changes = await (signal ? raceCancellationError(pending, signal) : pending);
	if (signal) throwIfCancelled(signal);
	return changes;
}

/** Keep the review counts and repository identities paired with the validated file snapshots. */
export async function readTurnChangesComparison(chat: IChatService, target: TurnCaptureTarget, signal?: AbortSignal) {
	const { sessionId, threadId, turnId } = target;
	const summary = getTurnChangesSummary(await listTurnChanges(chat, sessionId, threadId, signal), turnId, true);
	if (!summary) return undefined;
	const composed = await readComposedTurnFiles(chat, summary.captures, signal);
	const current = getTurnChangesSummary(await listTurnChanges(chat, sessionId, threadId, signal), turnId, true);
	assertCaptureRevisions(summary.captures, current?.captures ?? []);
	const label = localize('chat.turnChanges.title', 'Turn File Changes');
	const source = URI.from({
		scheme: 'ash-multi-diff', path: `/turn/${turnId}`, query: new URLSearchParams({
			session: sessionId, thread: threadId, captures: JSON.stringify(summary.captures.map(({ changeSetId, revision }) => [changeSetId, revision])),
		}).toString()
	});
	const repositories = [...new Set(summary.captures.map(changeSet => changeSet.repositoryId))];
	const items = composed.map(file => {
		const item = turnFileInput(file);
		const repositoryId = file.latestSummary.repositoryId;
		return {
			...item, label: repositories.length > 1 ? `${repositoryId}: ${item.label}` : item.label, contextKeys: undefined,
			fileList: { ...item.fileList!, group: turnFileListGroup(repositories, repositoryId) },
		};
	});
	return { input: createMultiDiffEditorInput(source, items, label, { kind: 'snapshot', label }), summary };
}

async function readComposedTurnFiles(chatService: IChatService, captures: readonly TurnChangeSetSummary[], signal?: AbortSignal) {
	const composed = new Map<string, ComposedTurnFile>();
	for (const changeSet of captures) {
		const snapshot = await readTurnChangeSnapshot(chatService, changeSet, { signal });
		if (signal) throwIfCancelled(signal);
		for (const { change, contents } of snapshot.files) {
			const identity = JSON.stringify([changeSet.repositoryId, change.file.path]);
			const existing = composed.get(identity);
			if (existing) {
				existing.modified = turnSnapshotSide(change.modifiedUri, contents.after, existing.modified.label);
				existing.deleted = change.file.kind === 'deleted';
				existing.binary ||= contents.binary;
				existing.composed = true;
				existing.latestSummary = snapshot.summary;
				continue;
			}
			composed.set(identity, {
				file: change.file,
				deleted: change.file.kind === 'deleted',
				binary: contents.binary,
				composed: false,
				original: turnSnapshotSide(change.originalUri, contents.before, `${basename(change.file.previousPath ?? change.file.path)} (Before)`),
				modified: turnSnapshotSide(change.modifiedUri, contents.after, `${basename(change.file.path)} (After)`),
				latestSummary: snapshot.summary,
			});
		}
		await assertTurnCaptureCurrent(chatService, snapshot.summary, signal);
	}
	return [...composed.values()];
}

function turnChangeItem(change: ISessionFileChange, canReview: boolean, repositories: readonly string[], contents?: TurnChangeFileContents): MultiDiffEditorInputItem {
	const binary = contents?.binary ?? change.file.binary;
	return {
		label: change.file.previousPath ? `${change.file.previousPath} → ${change.file.path}` : change.file.path, binary,
		fileList: {
			path: change.file.path, originalPath: change.file.previousPath,
			status: change.file.kind === 'typeChanged' ? 'modified' : change.file.kind,
			group: turnFileListGroup(repositories, change.summary.repositoryId),
			statistics: binary ? undefined : { additions: change.file.additions, deletions: change.file.deletions },
		},
		contextKeys: turnReviewContextKeys(change.summary, change.file.path, canReview),
		original: contents ? turnSnapshotSide(change.originalUri, contents.before) : { resource: change.originalUri, readOnly: true },
		modified: contents ? turnSnapshotSide(change.modifiedUri, contents.after) : { resource: change.modifiedUri, readOnly: true },
	};
}

/** Associate normalized items with their captures without persisting file contents or session objects. */
export function createDeferredTurnChangesInput(resource: URI, label: string, changes: readonly ISessionFileChange[], deferred: WeakMap<MultiDiffEditorInputItem, ISessionFileChange>): MultiDiffEditorInput {
	const repositories = [...new Set(changes.map(change => change.summary.repositoryId))];
	const items = changes.map(change => turnChangeItem(change, false, repositories));
	const input = createMultiDiffEditorInput(resource, items, label, { kind: 'snapshot', label });
	input.items.forEach((item, index) => deferred.set(item, changes[index]));
	return input;
}

/** Opens a selection from the Changes editor with that selection's review capabilities. */
export async function createTurnChangesSelectionInput(
	chat: IChatService,
	resource: URI,
	label: string,
	changes: readonly { readonly change: ISessionFileChange; readonly canReview: boolean; }[],
	signal: AbortSignal,
	onRepositoryError?: (id: string, error: unknown) => void,
): Promise<MultiDiffEditorInput> {
	const repositories = [...new Set(changes.map(({ change }) => change.summary.repositoryId))];
	const groups = new Map<string, (typeof changes)[number][]>();
	for (const entry of changes) {
		const id = entry.change.summary.repositoryId;
		const group = groups.get(id) ?? [];
		group.push(entry);
		groups.set(id, group);
	}
	const results = await Promise.all([...groups].map(async ([id, group]) => {
		try {
			const items = await Promise.all(group.map(async ({ change, canReview }): Promise<MultiDiffEditorInputItem> => {
				const contents = await readTurnFileContents(chat, change, signal);
				return turnChangeItem(change, canReview, repositories, contents);
			}));
			const captures = new Map(group.map(({ change }) => [JSON.stringify([change.summary.sessionId, change.summary.threadId, change.summary.changeSetId]), change.summary]));
			await Promise.all([...captures.values()].map(summary => assertTurnCaptureCurrent(chat, summary, signal)));
			return items;
		} catch (error) {
			if (!onRepositoryError || signal.aborted || isCancellationError(error)) throw error;
			onRepositoryError(id, error);
			return [];
		}
	}));
	const items = results.flat();
	return createMultiDiffEditorInput(resource, items, label, { kind: 'snapshot', label });
}

function turnFileListGroup(repositories: readonly string[], repositoryId: string) {
	if (repositories.length <= 1) return undefined;
	return { id: JSON.stringify([repositoryId]), label: localize('sessions.changes.repository', 'Repository {0}', repositories.indexOf(repositoryId) + 1) };
}

async function readTurnChangeSnapshot(
	chat: IChatService,
	capture: TurnChangeSetSummary,
	{ signal, expectedRevision }: { readonly signal?: AbortSignal; readonly expectedRevision?: number; },
) {
	const { sessionId, threadId, changeSetId } = capture;
	const read = <T>(promise: Promise<T>): Promise<T> => signal ? raceCancellationError(promise, signal) : promise;
	if (signal) throwIfCancelled(signal);
	const details = await read(chat.readTurnChange(sessionId, threadId, changeSetId));
	if (details.summary.captureState === 'discarded' || expectedRevision !== undefined && details.summary.revision !== expectedRevision) {
		throw captureChanged();
	}
	const files: { change: ISessionFileChange; contents: TurnChangeFileContents; }[] = [];
	for (const file of details.files) {
		const change = createSessionFileChange(details.summary, file);
		files.push({ change, contents: await readTurnFileContents(chat, change, signal) });
	}
	return { summary: details.summary, files };
}

async function readTurnFileContents(chat: IChatService, change: ISessionFileChange, signal?: AbortSignal): Promise<TurnChangeFileContents> {
	if (signal) throwIfCancelled(signal);
	const { sessionId, threadId, changeSetId } = change.summary;
	const pending = chat.readTurnChangeFile(sessionId, threadId, changeSetId, change.file.path);
	const contents = await (signal ? raceCancellationError(pending, signal) : pending);
	if (signal) throwIfCancelled(signal);
	if (contents.truncated && !contents.binary) throw new Error(localize('sessions.changes.truncated', 'This change is too large to compare in full.'));
	return contents;
}

/** Reads one file and verifies it still belongs to the displayed capture. */
export async function readCapturedTurnFile(chat: IChatService, change: ISessionFileChange, signal: AbortSignal): Promise<TurnChangeFileContents> {
	const contents = await readTurnFileContents(chat, change, signal);
	await assertTurnCaptureCurrent(chat, change.summary, signal);
	return contents;
}

async function assertTurnCaptureCurrent(chat: IChatService, summary: TurnChangeSetSummary, signal?: AbortSignal): Promise<void> {
	if (signal) throwIfCancelled(signal);
	const pending = chat.readTurnChange(summary.sessionId, summary.threadId, summary.changeSetId);
	const current = await (signal ? raceCancellationError(pending, signal) : pending);
	if (signal) throwIfCancelled(signal);
	// File reads target a live capture. Keep their contents paired with the selected revision.
	if (current.summary.revision !== summary.revision || current.summary.captureState === 'discarded') throw captureChanged();
}

function turnSnapshotSide(resource: URI, text: string | undefined, label?: string) {
	return { resource, ...(label === undefined ? {} : { label }), readOnly: true, initialText: text ?? '' };
}

function captureRevisions(changes: readonly TurnChangeSetSummary[]) {
	return changes.map(change => [change.changeSetId, change.revision]).sort();
}

function assertCaptureRevisions(expected: readonly TurnChangeSetSummary[], current: readonly TurnChangeSetSummary[]): void {
	if (!equals(captureRevisions(expected), captureRevisions(current))) throw captureChanged();
}

function captureChanged(): Error {
	return new Error(localize('sessions.changes.captureChanged', 'This Turn capture changed while loading. Reopen its changes to review the latest revision.'));
}

interface ComposedTurnFile {
	readonly file: TurnChangeFile;
	deleted: boolean;
	binary: boolean;
	composed: boolean;
	readonly original: ReturnType<typeof turnSnapshotSide>;
	modified: ReturnType<typeof turnSnapshotSide>;
	latestSummary: TurnChangeSetSummary;
}

function selectChangeSets(changeSets: readonly TurnChangeSetSummary[], scope: TurnMultiDiffScope): readonly TurnChangeSetSummary[] {
	const visible = changeSets.filter(changeSet => changeSet.captureState !== 'discarded' && changeSet.statistics.files > 0);
	if (scope === 'currentTurn') return visible.slice(-1);
	if (scope === 'previousTurn') return visible.slice(-2, -1);
	return visible;
}

function turnFileInput(file: ComposedTurnFile): MultiDiffEditorInputItem {
	return {
		binary: file.binary,
		label: file.file.previousPath ? `${file.file.previousPath} → ${file.file.path}` : file.file.path,
		fileList: {
			path: file.file.path,
			originalPath: file.file.previousPath,
			status: file.deleted ? 'deleted' : file.file.kind === 'added' || file.file.kind === 'renamed' ? file.file.kind : 'modified',
			statistics: file.binary || file.composed ? undefined : { additions: file.file.additions, deletions: file.file.deletions },
		},
		original: file.original,
		modified: file.modified,
		goToFile: file.modified,
		contextKeys: turnReviewContextKeys(file.latestSummary, file.file.path, file.latestSummary.captureState !== 'discarded'),
	};
}

function turnReviewContextKeys(summary: TurnChangeSetSummary, path: string, canReview: boolean): Readonly<Record<string, boolean>> {
	return {
		'sessions.changesCanReview': canReview,
		'sessions.changesCanPreview': canPreviewTurnChange(summary, path),
	};
}

function turnScopeLabel(scope: TurnMultiDiffScope): string {
	if (scope === 'currentTurn') return 'Current Turn';
	if (scope === 'previousTurn') return 'Previous Turn';
	return 'Changes Through Current Turn';
}

function basename(path: string): string {
	return path.replaceAll('\\', '/').split('/').at(-1) ?? path;
}

/** Reviews the exact tree prepared by the backend, including binary and mode-only changes. */
export async function createTurnCommitPreviewInput(chat: IChatService, sessionId: string, threadId: string, preview: TurnCommitPreview): Promise<MultiDiffEditorInput> {
	const items = await Promise.all(preview.files.map(async file => {
		const contents = await chat.readTurnCommitFile(sessionId, threadId, preview.commitId, file.path);
		if (contents.truncated && !contents.binary) { throw new Error(localize('sessions.changes.truncated', 'This change is too large to compare in full.')); }
		const path = file.path.split('/').map(encodeURIComponent).join('/');
		const resource = URI.parse(`ash-turn-commit:/${encodeURIComponent(preview.commitId)}/${path}`);
		const original = { resource: resource.with({ query: 'target' }), initialText: contents.before ?? '', readOnly: true };
		const modified = { resource: resource.with({ query: 'commit' }), initialText: contents.after ?? '', readOnly: true };
		let label = file.previousPath ? `${file.previousPath} → ${file.path}` : file.path;
		if (contents.binary) { label = localize('sessions.changes.binaryLabel', '{0} (binary)', label); }
		if (file.beforeMode && file.afterMode && file.beforeMode !== file.afterMode) {
			label = localize('sessions.changes.modeLabel', '{0} (mode {1} → {2})', label, file.beforeMode, file.afterMode);
		}
		return { label, original, modified, binary: contents.binary, goToFile: modified, fileList: { path: file.path, originalPath: file.previousPath } };
	}));
	const resource = URI.parse(`ash-multi-diff:/turn-commit/${encodeURIComponent(preview.commitId)}?session=${encodeURIComponent(sessionId)}&thread=${encodeURIComponent(threadId)}`);
	const title = localize('sessions.changes.commitPreview', '{0} files to commit to {1}: {2}', preview.files.length, preview.targetBranch, preview.message);
	const label = preview.warnings.length ? localize('sessions.changes.previewWarnings', '{0} — Review: {1}', title, preview.warnings.join('; ')) : title;
	return createMultiDiffEditorInput(resource, items, label, { kind: 'external', providerId: 'sessions.turnCommit', label, branchName: preview.targetBranch });
}

export interface TurnCaptureTarget {
	readonly sessionId: string;
	readonly threadId: string;
	readonly turnId: string;
}

export function completedTurnChangeSets(changes: readonly TurnChangeSetSummary[], target: TurnCaptureTarget): readonly TurnChangeSetSummary[] {
	const selected = changes.filter(change => change.sessionId === target.sessionId && change.threadId === target.threadId && change.turnId === target.turnId);
	return selected.every(change => change.captureState === 'sealed' && change.terminalState === 'completed') ? selected : [];
}

async function readCompletedTurnChanges(chat: IChatService, target: TurnCaptureTarget) {
	return completedTurnChangeSets(await chat.listTurnChanges(target.sessionId, target.threadId), target);
}

/** Both results need a completed capture of the same set of repositories, including unchanged repositories. */
export async function readComparableTurnChanges(chat: IChatService, original: TurnCaptureTarget, alternate: TurnCaptureTarget) {
	const captures = await Promise.all([readCompletedTurnChanges(chat, original), readCompletedTurnChanges(chat, alternate)]);
	const [before, after] = captures;
	const repositories = new Set(before.map(change => change.repositoryId));
	if (repositories.size > 0 && repositories.size === before.length && after.length === before.length
		&& after.every(change => repositories.delete(change.repositoryId))) return captures;
	return undefined;
}

interface FileSnapshot {
	readonly resource: URI;
	readonly text: string | undefined;
	readonly mode: string | undefined;
	readonly binary: boolean;
}

interface VersionFile {
	readonly path: string;
	readonly repositoryId: string;
	before?: FileSnapshot;
	after?: FileSnapshot;
}

/** Compares the final file snapshots of two Turns that ran from the same checkpoint. */
export async function createTurnResultComparisonInput(
	chat: IChatService,
	pair: { readonly original: TurnCaptureTarget; readonly alternate: TurnCaptureTarget; },
): Promise<MultiDiffEditorInput> {
	const captures = await readComparableTurnChanges(chat, pair.original, pair.alternate);
	if (!captures) throw captureChanged();
	const [original, alternate] = captures;
	const [leftFiles, rightFiles] = await Promise.all([readResultFiles(chat, original), readResultFiles(chat, alternate)]);
	const current = await Promise.all([readCompletedTurnChanges(chat, pair.original), readCompletedTurnChanges(chat, pair.alternate)]);
	assertCaptureRevisions(original, current[0]);
	assertCaptureRevisions(alternate, current[1]);

	const items: MultiDiffEditorInputItem[] = [];
	const title = localize('sessions.requestVersions.compare', 'Compare results');
	const originalLabel = localize('sessions.requestVersions.original', 'Original run');
	const alternateLabel = localize('sessions.requestVersions.alternate', 'Another version');
	const resource = URI.from({
		scheme: 'ash-multi-diff',
		path: '/request-versions',
		query: JSON.stringify([pair.original, pair.alternate, captureRevisions(original), captureRevisions(alternate)]),
	});
	for (const id of new Set([...leftFiles.keys(), ...rightFiles.keys()])) {
		const left = leftFiles.get(id);
		const right = rightFiles.get(id);
		const file = (left ?? right)!;
		// A path untouched by one run keeps the common checkpoint's content.
		const before = left ? left.after : right?.before;
		const after = right ? right.after : left?.before;
		if (!before && !after) continue;
		const binary = before?.binary === true || after?.binary === true;
		if (before && after && !binary && before.mode === after.mode && before.text === after.text) continue;
		const label = original.length > 1 ? `${file.repositoryId}: ${file.path}` : file.path;
		const missing = resource.with({ path: `/request-versions/${file.path}`, fragment: id });
		items.push({
			id, label: before && after && before.mode && after.mode && before.mode !== after.mode
				? localize('sessions.changes.modeLabel', '{0} (mode {1} → {2})', label, before.mode, after.mode) : label,
			binary,
			original: turnSnapshotSide(before?.resource ?? missing, before?.text, originalLabel),
			modified: turnSnapshotSide(after?.resource ?? missing, after?.text, alternateLabel),
		});
	}
	return createMultiDiffEditorInput(resource, items, title, { kind: 'snapshot', label: title });
}

async function readResultFiles(chat: IChatService, captures: readonly TurnChangeSetSummary[]): Promise<Map<string, VersionFile>> {
	const result = new Map<string, VersionFile>();
	for (const capture of captures) {
		const { repositoryId } = capture;
		const snapshot = await readTurnChangeSnapshot(chat, capture, { expectedRevision: capture.revision });
		const entry = (path: string): VersionFile => {
			const key = JSON.stringify([repositoryId, path]);
			let file = result.get(key);
			if (!file) result.set(key, file = { path, repositoryId });
			return file;
		};
		for (const { change: { file, originalUri, modifiedUri }, contents } of snapshot.files) {
			if (file.kind !== 'added') {
				entry(file.previousPath ?? file.path).before = { resource: originalUri, text: contents.before, mode: file.beforeMode, binary: contents.binary };
			}
			if (file.kind !== 'deleted') {
				entry(file.path).after = { resource: modifiedUri, text: contents.after, mode: file.afterMode, binary: contents.binary };
			}
		}
	}
	return result;
}
