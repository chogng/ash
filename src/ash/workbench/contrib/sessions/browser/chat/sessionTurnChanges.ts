import { canceled, isCancellationError } from '../../../../../base/common/errors.js';
import { URI } from '../../../../../base/common/uri.js';
import { derived, observableFromEvent, type IObservable } from '../../../../../base/common/observable.js';
import type { ChatChangedFileTarget } from '../../../chat/common/chat.js';
import type { IChatListItem } from '../../../chat/common/model/chatViewModel.js';
import { LocalChatSessionUri } from '../../../chat/common/model/chatUri.js';
import type { IEditSessionEntryDiff } from '../../../chat/common/editing/chatEditingService.js';
import type { ChatPromptChangeDetail, ChatTurnChanges, ChatTurnChangeSource, ChatTurnFileChange, ChatResponseFileChangesPresentation, IChatResponseFileChangesProvider } from '../../../chat/browser/chatResponseFileChangesService.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IChatService } from '../../../../services/chat/common/chatService.js';
import { ISessionsManagementService } from '../../common/sessionsManagement.js';
import { chatTurnChanges } from '../../common/sessionModel.js';
import type { ChatWidgetModel } from './chatWidgetModel.js';
import { readCapturedTurnFile } from '../turnMultiDiffSource.js';
import { getTurnChangesSummary } from '../../common/changes.js';
import { createSessionFileChange } from '../../../../services/sessions/common/session.js';
import { ISessionChangesService, type ISessionChangesEditorOptions } from '../../../../services/sessions/common/sessionChangesService.js';

function sessionResource(sessionId: string, threadId: string): URI {
	return URI.from({ scheme: 'ash-session', path: `/${sessionId}`, query: new URLSearchParams({ thread: threadId }).toString() });
}

export async function openThreadChanges(changes: ISessionChangesService, sessionId: string, threadId: string, revision?: string, file?: ChatChangedFileTarget): Promise<void> {
	await changes.openChangesEditor(sessionResource(sessionId, threadId), {
		changesetSelection: { kind: 'id', id: undefined, revision, ...file },
	});
}

interface CapturedFileDiff extends IEditSessionEntryDiff {
	readonly presentation: ChatTurnFileChange;
}

/** Borrows one conversation model; the backend remains the owner of its captures. */
export class SessionsChatResponseFileChangesProvider implements IChatResponseFileChangesProvider, ChatResponseFileChangesPresentation {
	constructor(
		private readonly model: Pick<ChatWidgetModel, 'composerGeneration' | 'isDisposed' | 'sessionId' | 'threadId' | 'onDidChange'>,
		@ISessionsManagementService private readonly sessions: ISessionsManagementService,
		@ISessionChangesService private readonly changes: ISessionChangesService,
		@INotificationService private readonly notifications: INotificationService,
		@IChatService private readonly chat: IChatService,
	) { }

	getChangesForRequest(sessionResource: URI, requestId: string): IObservable<readonly CapturedFileDiff[]> | undefined {
		const target = this.sessions.getSessionForChatResource(sessionResource);
		const owner = target && { sessionId: target.session.sessionId, threadId: target.chat.threadId };
		if (!target || !owner || this.model.isDisposed || owner.sessionId !== this.model.sessionId || owner.threadId !== this.model.threadId
			|| !chatTurnChanges(target.chat)?.summaries.some(capture => capture.turnId === requestId && capture.captureState !== 'discarded')) return undefined;
		const source = { ...owner, turnId: requestId };
		const generation = this.model.composerGeneration;
		const generationChanged = observableFromEvent(this, this.model.onDidChange, () => this.model.composerGeneration);
		return derived(reader => {
			if (this.sessions.getSessionForChatResource(sessionResource, reader)?.chat !== target.chat) return [];
			target.chat.changesets.read(reader);
			if (this.model.isDisposed || generationChanged.read(reader) !== generation) return [];
			return this.readChanges(source, false)?.readFiles() ?? [];
		});
	}

	getChangesForPrompt(request: IChatListItem, detail: ChatPromptChangeDetail): ChatTurnChanges | undefined {
		return request.requestSource && this.getChanges(request.requestSource, false, detail);
	}

	getChangesForResponse(source: ChatTurnChangeSource): ChatTurnChanges | undefined {
		return this.getChanges(source, true, 'files');
	}

	private getChanges(source: ChatTurnChangeSource, sealedOnly: boolean, detail: ChatPromptChangeDetail): ChatTurnChanges | undefined {
		const changes = this.readChanges(source, sealedOnly);
		if (!changes) return undefined;
		return {
			...changes.statistics,
			review: changes.review,
			fileDiffs: detail === 'files' ? changes.readFiles().map(diff => diff.presentation) : [],
		};
	}

	private readChanges(source: ChatTurnChangeSource, sealedOnly: boolean) {
		const generation = this.model.composerGeneration;
		if (this.model.isDisposed || source.sessionId !== this.model.sessionId || source.threadId !== this.model.threadId) return undefined;
		const uri = LocalChatSessionUri.forSession(source.sessionId, source.threadId);
		const chat = this.sessions.getSessionForChatResource(uri)?.chat;
		const capturesOwner = chatTurnChanges(chat);
		if (!chat || !capturesOwner) return undefined;
		const summary = getTurnChangesSummary(capturesOwner.summaries, source.turnId, sealedOnly);
		if (!summary) return undefined;
		const { captures, statistics } = summary;

		const isCurrent = () => this.sessions.getSessionForChatResource(uri)?.chat === chat && !this.model.isDisposed && this.model.composerGeneration === generation
			&& this.model.sessionId === source.sessionId && this.model.threadId === source.threadId;
		const open = async (options: ISessionChangesEditorOptions) => {
			const resource = sessionResource(source.sessionId, source.threadId);
			try {
				await this.changes.openChangesEditor(resource, options);
			} catch (error) {
				if (isCurrent() && !isCancellationError(error)) this.notifications.error(error instanceof Error ? error : String(error));
			}
		};

		return {
			statistics: { files: statistics.files, insertions: statistics.additions, deletions: statistics.deletions },
			review: () => isCurrent() ? open({ changesetSelection: { kind: 'turn', turnId: source.turnId } }) : undefined,
			readFiles: () => captures.flatMap((summary): CapturedFileDiff[] => {
				const details = capturesOwner.details(summary.changeSetId);
				if (!details) void capturesOwner.loadDetails(this.chat, summary);
				if (!details || details.summary.revision !== summary.revision) return [];
				const set = chat.changesets.get()?.find(candidate => candidate.id === summary.changeSetId);
				if (!set || set.isLoadingChanges.get()) return [];
				const changes = set.changes.get();
				return details.files.map((file, index) => {
					const change = changes[index];
					return {
						originalURI: change.originalUri,
						modifiedURI: change.uri,
						modifiedSnapshotURI: change.modifiedUri,
						isCreated: file.kind === 'added',
						isDeleted: file.kind === 'deleted',
						added: file.additions,
						removed: file.deletions,
						quitEarly: false,
						identical: false,
						isFinal: summary.captureState === 'sealed',
						isBusy: summary.captureState === 'open',
						presentation: {
							id: JSON.stringify([summary.changeSetId, file.path]),
							path: file.path,
							previousPath: file.previousPath,
							kind: file.kind,
							additions: file.additions,
							deletions: file.deletions,
							preview: summary.captureState === 'sealed' && !file.binary ? {
								revision: summary.revision,
								read: async (signal: AbortSignal) => {
									if (!isCurrent()) throw canceled();
									const contents = await readCapturedTurnFile(this.chat, change, signal);
									if (!isCurrent()) throw canceled();
									return { beforeContent: contents.before ?? '', afterContent: contents.after ?? '' };
								},
							} : undefined,
							review: () => {
								if (!isCurrent()) return;
								const currentSummary = capturesOwner.summaries.find(candidate => candidate.changeSetId === summary.changeSetId);
								const current = capturesOwner.details(summary.changeSetId);
								const currentFile = current?.files.find(candidate => candidate.path === file.path);
								if (!current || !currentFile || !currentSummary || currentSummary.captureState === 'discarded'
									|| summary.captureState === 'sealed' && (currentSummary.captureState !== 'sealed' || current.summary.revision !== summary.revision
										|| currentSummary.revision !== summary.revision)) return;
								const change = createSessionFileChange(current.summary, currentFile);
								return open({
									changesetSelection: { kind: 'id', id: current.summary.changeSetId },
									viewState: { revealData: { resource: { original: change.originalUri, modified: change.modifiedUri } } },
								});
							},
						},
					};
				});
			}),
		};
	}
}
