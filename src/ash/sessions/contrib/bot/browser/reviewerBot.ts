import { addDisposableListener, Dimension, h, type IDimension } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import type { CancellationToken } from '../../../../base/common/cancellation.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { canceled, isCancellationError } from '../../../../base/common/errors.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { autorun, derived, observableFromEvent, observableSignalFromEvent, observableValue, type IObservable, type IReader } from '../../../../base/common/observable.js';
import { posix } from '../../../../base/common/path.js';
import type { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { ChatAIDisabledSettingId } from '../../../../platform/chat/common/chatSettings.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { registerWorkbenchContribution, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import type { ChatMessagePresentation } from '../../../../workbench/contrib/chat/browser/chat.js';
import type { IActiveSessionThread } from '../../../../workbench/services/sessions/common/session.js';
import type { Thread } from '../../../../workbench/services/chat/common/chatService.js';
import type { IChatWidgetRequest, IChatWidgetRequestHandler } from '../../../browser/chatWidgetModel.js';
import { BotAgentRole } from '../../../services/bot/common/agentBot.js';
import { ISessionsManagementService } from '../../../services/sessions/common/sessionsManagement.js';
import { NewChatView } from '../../chat/browser/chatView.js';
import { codeReviewRequestPrefix, ICodeReviewService, type CodeReviewTarget, type CodeReviewService } from '../../codeReview/browser/codeReviewService.js';
import { BotRegistry, botsResource, type IBotEditorContent, type IBotEditorOptions, type IBotNavigation, type IBotThread } from './botRegistry.js';
import { activeCodeThread, botUserName, createBotHeader, getBotTranscript } from './botWidgets.js';
import { ReviewComparisonEditor } from './reviewComparisonEditor.js';
import { reviewComparisonResource } from './reviewComparisonInput.js';
import './media/reviewerBot.css';

const reviewerName = localize('sessions.bots.reviewer', 'Reviewer');
const reviewerId = 'reviewer';
const reviewFocusKey = 'sessions.bots.reviewFocus';

function validateReviewerRequest({ contexts, skills }: Pick<IChatWidgetRequest, 'contexts' | 'skills'>, thread?: Thread): void {
	if (contexts?.length || skills?.length) {
		throw new Error(localize('sessions.bots.reviewerTextOnly', 'Send a text message to Reviewer without attachments or skills.'));
	}
	if (thread?.turns.some(turn => turn.status !== 'completed' && turn.status !== 'failed' && turn.status !== 'interrupted')) {
		throw new Error(localize('sessions.bots.reviewerBusy', 'Wait for Reviewer to finish before sending another message.'));
	}
}

class ReviewerBotNavigation extends Disposable implements IBotNavigation {
	private readonly selected = observableValue<CodeReviewTarget | undefined>(this, undefined);
	private readonly catalogChanges;
	readonly threads = derived(reader => {
		this.catalogChanges.read(reader);
		const sessions = new Map(this.sessions.sessions.map(session => [session.sessionId, session]));
		return this.reviews.conversations.read(reader).flatMap(conversation => {
			const session = sessions.get(conversation.source.sessionId);
			if (!session) return [];
			const thread = session.chats.find(chat => chat.threadId === conversation.threadId);
			return [{
				session, threadId: conversation.threadId,
				createdAt: conversation.createdAt ?? thread?.updatedAt?.getTime(),
				label: thread?.title || conversation.title || session.title,
				detail: session.workspace?.root.split(/[\\/]/).filter(Boolean).at(-1) || session.title,
			}];
		}).sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
	});
	readonly selection = derived(reader => {
		const selected = this.selected.read(reader);
		const threads = this.threads.read(reader);
		return threads.find(thread => thread.session.sessionId === selected?.sessionId && thread.threadId === selected.threadId) ?? threads[0];
	});
	readonly preview = derived(reader => {
		let latest: IBotThread | undefined;
		let latestActivity = -Infinity;
		for (const entry of this.threads.read(reader)) {
			const thread = entry.session.chats.find(chat => chat.threadId === entry.threadId);
			const activity = thread?.updatedAt?.getTime() ?? entry.createdAt ?? 0;
			if (thread?.status === 'active' && activity > latestActivity) {
				latest = entry;
				latestActivity = activity;
			}
		}
		return latest;
	});

	constructor(
		@ICodeReviewService private readonly reviews: CodeReviewService,
		@ISessionsManagementService private readonly sessions: ISessionsManagementService,
	) {
		super();
		this.catalogChanges = observableSignalFromEvent(this, sessions.onDidChange);
		this._register(reviews.onDidSubmitReview(target => this.selected.set(target, undefined)));
	}

	select({ session, threadId }: IActiveSessionThread): void {
		this.selected.set({ sessionId: session.sessionId, threadId }, undefined);
	}
}

class ReviewerBotEditor extends Disposable implements IBotEditorContent {
	private readonly chat = this._register(new MutableDisposable<NewChatView>());
	private readonly comparison = this._register(new MutableDisposable<DisposableStore>());
	private readonly comparisonLoad = this._register(new MutableDisposable());
	private readonly active = observableValue(this, false);
	private readonly reviewRequests: IChatWidgetRequestHandler = {
		validate: validateReviewerRequest,
		submitFirstRequest: ({ text, signal }) => this.sendReviewMessage(text, signal),
		submitFollowUp: (thread, { text, commandId }) => this.reviews.continueReview(thread, text, commandId),
	};
	private visible = false;
	private comparisonEditor: ReviewComparisonEditor | undefined;
	private returnFocus: HTMLElement | undefined;
	private readonly conversation: HTMLElement;
	private readonly detail: HTMLElement;
	private readonly comparisonHost: HTMLElement;
	private readonly comparisonError: HTMLElement;
	private readonly closeButton: Button;
	private standaloneReview: { readonly creationId: string; readonly title: string; active?: IActiveSessionThread; } | undefined;
	private chatKey: string | undefined;

	constructor(
		private readonly options: IBotEditorOptions,
		@ICodeReviewService private readonly reviews: CodeReviewService,
		@ISessionsManagementService private readonly sessions: ISessionsManagementService,
		@IQuickInputService private readonly quickInput: IQuickInputService,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IStorageService private readonly storage: IStorageService,
		@IConfigurationService configuration: IConfigurationService,
	) {
		super();
		const { parent, busy } = options;
		const document = parent.ownerDocument;
		const { header, title, context } = createBotHeader(document, reviewerName);
		const review = this._register(new Button(header, {
			...defaultButtonStyles, label: localize('sessions.codeReview.reviewChanges', 'Review Changes'),
			icon: Lxicon.codeReview, presentation: 'secondary',
			onClick: () => {
				const active = activeCodeThread(this.sessions);
				if (!active) return;
				void this.openComparison(reviewComparisonResource({ sessionId: active.session.sessionId, threadId: active.threadId }), review.domNode);
			},
		}));
		const findIssues = this._register(new Button(header, {
			...defaultButtonStyles, label: localize('sessions.bots.findIssues', 'Find Issues'), presentation: 'secondary',
			onClick: () => this.options.runAction((isCurrent, token) => this.runReviewer(isCurrent, token)),
		}));
		this.conversation = h(document, 'div', { className: 'ash-bots-conversation ash-chat-content-layout' });
		const detailHeader = h(document, 'header', { className: 'ash-bots-detail-header' }, h(document, 'h2', localize('sessions.bots.comparison', 'Comparison')));
		this.closeButton = this._register(new Button(detailHeader, {
			...defaultButtonStyles, label: localize('sessions.bots.closeComparison', 'Close Comparison'),
			icon: Lxicon.close, iconOnly: true, presentation: 'quiet',
			onClick: () => this.closeComparison(true),
		}));
		this.comparisonHost = h(document, 'div', { className: 'ash-bots-comparison' });
		this.comparisonError = h(document, 'p', {
			className: 'ash-bots-comparison-error', properties: { hidden: true }, attributes: { role: 'status' },
		});
		this.detail = h(document, 'section', {
			className: 'ash-bots-detail', properties: { hidden: true },
			attributes: { 'aria-label': localize('sessions.bots.comparison', 'Comparison') },
		}, detailHeader, this.comparisonError, this.comparisonHost);
		parent.append(header, h(document, 'div', { className: 'ash-bots-body' }, this.conversation, this.detail));
		this._register(addDisposableListener(this.detail, 'keydown', event => {
			if (event.key === 'Escape' && !event.defaultPrevented) {
				event.preventDefault();
				event.stopPropagation();
				this.closeComparison(true);
			}
		}));

		const sessionsChanged = observableSignalFromEvent(this, this.sessions.onDidChange);
		const configurationChanged = observableSignalFromEvent(this, configuration.onDidChangeConfiguration);
		let reviewDraftSubmitting: IObservable<boolean> | undefined;
		this._register(autorun(reader => {
			if (!this.active.read(reader)) {
				reviewDraftSubmitting = undefined;
				return;
			}
			sessionsChanged.read(reader);
			configurationChanged.read(reader);
			const active = activeCodeThread(this.sessions);
			const entry = options.navigation.selection.read(reader);
			review.enabled = !!active;
			findIssues.enabled = !!active && !busy.read(reader) && !configuration.getValue<boolean>(ChatAIDisabledSettingId);
			title.textContent = entry?.label ?? reviewerName;
			context.textContent = entry ? localize('sessions.bots.threadContext', 'Reviewer · {0}', entry.detail) : '';
			const key = entry ? JSON.stringify([entry.session.sessionId, entry.threadId]) : '';
			const submitting = reviewDraftSubmitting?.read(reader);
			if (key === this.chatKey) return;
			// The catalog can publish an accepted review before the shared composer binds its Thread.
			if (entry && submitting) return;
			const current = this.chat.value?.model;
			if (entry && current?.threadId === entry.threadId && current.sessionId === entry.session.sessionId) {
				this.chatKey = key;
				return;
			}

			this.clearConversation();
			this.chatKey = key;
			reviewDraftSubmitting = undefined;
			// A saved line comparison keeps the normal agent conversation that addressed its comments.
			const conversation = entry && this.reviews.conversations.read(reader).find(item =>
				item.source.sessionId === entry.session.sessionId && item.threadId === entry.threadId);
			const usesReviewer = !entry || conversation?.reviewer === true;
			const view = this.chat.value = this.instantiation.createInstance(NewChatView, this.conversation, {
				panelId: 'ash-bots-chat',
				selection: entry ? {
					kind: 'session', active: entry,
					firstRequestClientId: conversation?.firstRequestClientId,
				} : {
					kind: 'untitled',
					session: {
						untitledSessionId: botsResource.toString(), kind: 'code', title: reviewerName,
						workspace: { type: 'current' }, model: undefined, agent: undefined,
					},
				},
				requestHandler: usesReviewer ? this.reviewRequests : undefined,
				input: usesReviewer ? { replyOnly: true, inputLabel: localize('sessions.bots.messageReviewer', 'Message Reviewer') } : undefined,
				createNewSession: () => { if (review.enabled) review.domNode.click(); },
				onDidChangeInfo: () => { },
				messagePresentation: this.messagePresentation(entry && { sessionId: entry.session.sessionId, threadId: entry.threadId }),
			});
			if (!entry) {
				reviewDraftSubmitting = observableFromEvent('Review draft submission', view.model.onDidChange,
					() => view.model.selectedSession.kind === 'untitled' && view.model.state === 'submitting');
				reviewDraftSubmitting.read(reader);
			}
			view.setVisible(this.visible);
		}));
	}

	private async runReviewer(isCurrent: () => boolean, token: CancellationToken): Promise<void> {
		const active = activeCodeThread(this.sessions);
		if (!active) return;
		const focus = await this.quickInput.input({
			title: localize('sessions.bots.reviewFocus', 'Review Focus'),
			placeHolder: localize('sessions.bots.reviewFocusPlaceholder', 'Optional focus for this and future reviews'),
			value: this.storage.get(reviewFocusKey, StorageScope.WORKSPACE, ''),
		}, token);
		if (focus === undefined || !isCurrent()) return;
		const instructions = focus.trim();
		this.storage.store(reviewFocusKey, instructions, StorageScope.WORKSPACE, StorageTarget.USER);
		await this.reviews.runReview({ sessionId: active.session.sessionId, threadId: active.threadId }, undefined, { focus: instructions }, isCurrent);
	}

	private async sendReviewMessage(message: string, signal?: AbortSignal): Promise<{ readonly active: IActiveSessionThread; readonly firstRequestClientId: string; }> {
		message = message.trim();
		const result = await this.options.runAction(async (isCurrent, token) => {
			const title = Array.from(message.replace(/\s+/g, ' ')).slice(0, 80).join('');
			const source = activeCodeThread(this.sessions);
			// A failed first send can retry the same session and request identities.
			const standalone = source ? undefined : this.standaloneReview ??= { creationId: generateUuid(), title };
			if (standalone && !standalone.active) {
				const target = await this.sessions.resolveNewSessionTarget();
				if (!isCurrent()) return;
				standalone.active = await this.sessions.startNewSession(standalone.title, {
					providerId: target.providerId, workspace: target.workspace,
					creation: { kind: 'code', token },
					creationId: standalone.creationId,
				});
			}
			const active = source ?? standalone?.active;
			if (!active || !isCurrent()) return;
			const sent = await this.reviews.runReview({ sessionId: active.session.sessionId, threadId: active.threadId },
				title, standalone ? { message, useSourceThread: true } : { message }, isCurrent);
			if (sent && standalone && this.standaloneReview === standalone) this.standaloneReview = undefined;
			if (!sent || !isCurrent()) return;
			const session = this.sessions.sessions.find(session => session.sessionId === sent.sessionId) ?? active.session;
			return { active: { session, threadId: sent.threadId }, firstRequestClientId: sent.firstRequestClientId };
		}, { signal });
		if (!result) throw canceled();
		return result;
	}

	private messagePresentation(target?: CodeReviewTarget): ChatMessagePresentation {
		return {
			user: { name: botUserName, icon: Lxicon.account },
			assistant: { name: reviewerName, icon: Lxicon.bot },
			getReferences: item => {
				const id = item.requestClientId;
				if (item.type !== 'userMessage' || !id?.startsWith(codeReviewRequestPrefix)) return [];
				const { sessionId, threadId } = target ?? this.chat.value?.model ?? {};
				const snapshot = sessionId && threadId && this.reviews.snapshotForMessage({ sessionId, threadId }, id);
				if (!snapshot) return [];
				return snapshot.batch.comments.map(comment => {
					const file = snapshot.batch.files.find(file => file.key === comment.file)!;
					const name = posix.basename(file.path);
					const label = comment.endLine
						? localize('sessions.bots.fileRange', '{0} · Lines {1}–{2}', name, comment.line, comment.endLine)
						: localize('sessions.bots.fileLine', '{0} · Line {1}', name, comment.line);
					const resource = reviewComparisonResource(snapshot.source, id).with({ fragment: comment.id });
					return { id: comment.id, label, open: trigger => void this.openComparison(resource, trigger) };
				});
			},
		};
	}

	private async openComparison(resource: URI, trigger?: HTMLElement): Promise<void> {
		if (trigger) this.returnFocus = trigger;
		if (!this.comparison.value) {
			const lifetime = this.comparison.value = new DisposableStore();
			const editor = this.comparisonEditor = lifetime.add(this.instantiation.createInstance(ReviewComparisonEditor,
				(next: URI) => this.openComparison(next)));
			this.detail.hidden = false;
			editor.create(this.comparisonHost);
			editor.setVisible(true);
		}
		const editor = this.comparisonEditor!;
		this.comparisonError.hidden = true;
		const controller = new AbortController();
		const load = this.comparisonLoad.value = toDisposable(() => controller.abort());
		try {
			await editor.setInput({ resource }, controller.signal);
			if (this.comparisonLoad.value === load && this.visible) {
				if (trigger) this.closeButton.focus();
				else editor.focus();
			}
		} catch (error) {
			if (!isCancellationError(error) && !controller.signal.aborted) {
				editor.clearInput();
				this.comparisonError.textContent = localize('sessions.codeReview.loadFailed', 'Could not load this comparison: {0}', toErrorMessage(error));
				this.comparisonError.hidden = false;
			}
		}
	}

	private closeComparison(restoreFocus: boolean): void {
		this.comparisonLoad.clear();
		this.comparison.clear();
		this.comparisonEditor = undefined;
		this.detail.hidden = true;
		if (restoreFocus) {
			const trigger = this.returnFocus;
			const referenceId = trigger?.dataset.chatReferenceId;
			const replacement = referenceId && Array.from(this.conversation.querySelectorAll<HTMLElement>('[data-chat-reference-id]'))
				.find(button => button.dataset.chatReferenceId === referenceId);
			if (trigger?.isConnected) trigger.focus();
			else if (replacement) replacement.focus();
			else this.focus();
		}
		this.returnFocus = undefined;
	}

	private clearConversation(): void {
		this.chat.value?.setVisible(false);
		this.chat.clear();
		this.chatKey = undefined;
		this.closeComparison(false);
	}

	setActive(active: boolean): void {
		this.options.parent.hidden = !active;
		if (!active) this.clearConversation();
		this.active.set(active, undefined);
	}

	setVisible(visible: boolean): void {
		this.visible = visible;
		this.chat.value?.setVisible(visible);
		this.comparisonEditor?.setVisible(visible);
	}

	layout(dimension: IDimension): void {
		this.comparisonEditor?.layout(new Dimension(this.comparisonHost.clientWidth, dimension.height));
	}

	clearInput(): void {
		this.closeComparison(false);
	}

	focus(): void {
		if (this.chat.value) this.chat.value.focus();
		else this.options.parent.focus();
	}

	getAccessibleContent(focused: Element | null): string {
		if (focused && this.detail.contains(focused)) return this.comparisonEditor?.getAccessibleContent() ?? '';
		return getBotTranscript(this.chat.value, reviewerName) || this.options.parent.innerText;
	}

	getActiveConversation(reader?: IReader): IActiveSessionThread | undefined {
		const entry = this.options.navigation.selection.read(reader);
		return this.chat.value ? entry : undefined;
	}
}

BotRegistry.register({
	id: reviewerId,
	title: reviewerName,
	icon: Lxicon.codeReview,
	help: localize('sessions.bots.reviewerHelp', 'In Reviewer, use the message input at the bottom to start or continue a conversation. Press Enter to send or Shift+Enter for a new line. Choose Find Issues to review saved changes or Review Changes to leave line comments. Choose Send to Code Review to create a thread with those comments. Open a file reference to read the saved comparison. Press Escape or choose Close Comparison to return to the conversation.'),
	navigation: ReviewerBotNavigation,
	editor: ReviewerBotEditor,
});

registerWorkbenchContribution('sessions.contrib.bots.reviewer', WorkbenchPhase.BlockRestore, accessor => {
	const reviews = accessor.get(ICodeReviewService);
	return accessor.get(ISessionsManagementService).registerAgentBotRequestHandler(BotAgentRole.Reviewer, {
		ownsThread: thread => reviews.isReviewerThread(thread),
		validate: (request, thread) => validateReviewerRequest(request, reviews.isReviewerThread(thread) ? thread : undefined),
		submit: async (thread, { text, commandId, requireCurrent }) => {
			if (reviews.isReviewerThread(thread)) {
				await reviews.continueReview(thread, text, commandId);
				return;
			}
			const message = localize('sessions.projectBots.reviewRequest', 'Review the saved changes in this task. Focus on: {0}', text.trim());
			const sent = await reviews.runReview(thread, undefined, { message, commandId }, () => {
				requireCurrent();
				return true;
			});
			if (!sent) throw canceled();
		},
	});
});
