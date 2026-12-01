import { addDisposableListener, Dimension, h, type IDimension } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { canceled, isCancellationError } from '../../../../base/common/errors.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { autorun, derived, observableSignalFromEvent, observableValue, type IReader } from '../../../../base/common/observable.js';
import { posix } from '../../../../base/common/path.js';
import type { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { registerWorkbenchContribution, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import type { ChatMessagePresentation } from '../../../../workbench/contrib/chat/browser/chat.js';
import type { IActiveSessionThread } from '../../../../workbench/services/sessions/common/session.js';
import type { Thread } from '../../../../workbench/services/chat/common/chatService.js';
import type { IChatWidgetRequest, IChatWidgetRequestHandler } from '../../../browser/chatWidgetModel.js';
import { BotAgentRole } from '../../../services/bot/common/agentBot.js';
import { ISessionsManagementService } from '../../../services/sessions/common/sessionsManagement.js';
import { codeReviewRequestPrefix, ICodeReviewService, type CodeReviewTarget, type CodeReviewService } from '../../codeReview/browser/codeReviewService.js';
import { ReviewComparisonEditor } from '../../codeReview/browser/reviewComparisonEditor.js';
import { reviewComparisonResource } from '../../codeReview/browser/reviewComparisonInput.js';
import { BotRegistry, botsResource, type IBotBehavior, type IBotHost, type IBotPageState, type IBotNavigation, type IBotThread } from './botRegistry.js';
import { activeCodeThread } from './botsViewState.js';
import './media/reviewerBot.css';

const reviewerName = localize('sessions.bots.reviewer', 'Reviewer');
const reviewerId = 'reviewer';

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

class ReviewerBot extends Disposable implements IBotBehavior {
	private readonly comparison = this._register(new MutableDisposable<DisposableStore>());
	private readonly comparisonLoad = this._register(new MutableDisposable());
	private readonly reviewRequests: IChatWidgetRequestHandler = {
		validate: validateReviewerRequest,
		submitFirstRequest: ({ text, signal }) => this.sendReviewMessage(text, signal),
		submitFollowUp: (thread, { text, commandId }) => this.reviews.continueReview(thread, text, commandId),
	};
	private comparisonEditor: ReviewComparisonEditor | undefined;
	private returnFocus: HTMLElement | undefined;
	private readonly detail: HTMLElement;
	private readonly comparisonHost: HTMLElement;
	private readonly comparisonError: HTMLElement;
	private readonly closeButton: Button;
	private standaloneReview: { readonly creationId: string; readonly title: string; active?: IActiveSessionThread; } | undefined;

	constructor(
		private readonly host: IBotHost,
		@ICodeReviewService private readonly reviews: CodeReviewService,
		@ISessionsManagementService private readonly sessions: ISessionsManagementService,
		@IInstantiationService private readonly instantiation: IInstantiationService,
	) {
		super();
		const parent = host.body;
		const document = parent.ownerDocument;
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
		parent.append(this.detail);
		this._register(toDisposable(() => this.detail.remove()));
		this._register(autorun(reader => { const visible = host.visible.read(reader); this.comparisonEditor?.setVisible(visible); }));
		this._register(addDisposableListener(this.detail, 'keydown', event => {
			if (event.key === 'Escape' && !event.defaultPrevented) {
				event.preventDefault();
				event.stopPropagation();
				this.closeComparison(true);
			}
		}));

	}

	readState(reader: IReader): IBotPageState {
		const entry = this.host.navigation!.selection.read(reader);
		const conversation = entry && this.reviews.conversations.read(reader).find(item =>
			item.source.sessionId === entry.session.sessionId && item.threadId === entry.threadId);
		const usesReviewer = !entry || conversation?.reviewer === true;
		return {
			conversation: {
				selection: entry ? { kind: 'session', active: entry, firstRequestClientId: conversation?.firstRequestClientId } : {
					kind: 'untitled', session: {
						untitledSessionId: botsResource.toString(), kind: 'code', title: reviewerName,
						workspace: { type: 'current' }, model: undefined, agent: undefined,
					},
				},
				requestHandler: usesReviewer ? this.reviewRequests : undefined,
				input: usesReviewer ? { replyOnly: true, inputLabel: localize('sessions.bots.messageReviewer', 'Message Reviewer') } : undefined,
				createNewSession: () => {
					const active = activeCodeThread(this.sessions);
					if (active) void this.openComparison(reviewComparisonResource({ sessionId: active.session.sessionId, threadId: active.threadId }));
				},
				getReferences: this.references(entry && { sessionId: entry.session.sessionId, threadId: entry.threadId }),
			}
		};
	}

	private async sendReviewMessage(message: string, signal?: AbortSignal): Promise<{ readonly active: IActiveSessionThread; readonly firstRequestClientId: string; }> {
		message = message.trim();
		const result = await this.host.runAction(async (isCurrent, token) => {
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

	private references(target?: CodeReviewTarget): ChatMessagePresentation['getReferences'] {
		return item => {
			const id = item.requestClientId;
			if (item.type !== 'userMessage' || !id?.startsWith(codeReviewRequestPrefix)) return [];
			const { sessionId, threadId } = target ?? this.host.getChat()?.model ?? {};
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
			editor.setVisible(this.host.visible.get());
		}
		const editor = this.comparisonEditor!;
		this.comparisonError.hidden = true;
		const controller = new AbortController();
		const load = this.comparisonLoad.value = toDisposable(() => controller.abort());
		try {
			await editor.setInput({ resource }, controller.signal);
			if (this.comparisonLoad.value === load && this.host.visible.get()) {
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
			const replacement = referenceId && Array.from(this.host.conversation.querySelectorAll<HTMLElement>('[data-chat-reference-id]'))
				.find(button => button.dataset.chatReferenceId === referenceId);
			if (trigger?.isConnected) trigger.focus();
			else if (replacement) replacement.focus();
			else this.host.getChat()?.focus();
		}
		this.returnFocus = undefined;
	}

	clearDetail(): void { this.closeComparison(false); }

	layout(dimension: IDimension): void {
		this.comparisonEditor?.layout(new Dimension(this.comparisonHost.clientWidth, dimension.height));
	}

	getAccessibleDetail(focused: Element | null): string | undefined {
		return focused && this.detail.contains(focused) ? this.comparisonEditor?.getAccessibleContent() : undefined;
	}
}

BotRegistry.register({
	id: reviewerId,
	title: reviewerName,
	icon: Lxicon.codeReview,
	help: localize('sessions.bots.reviewerHelp', 'In Reviewer, use the message input at the bottom to start or continue a conversation. Press Enter to send or Shift+Enter for a new line. Describe what to review in your message. To leave line comments, run Review Changes from the Command Palette. Choose Send to Code Review to create a thread with those comments. Open a file reference to read the saved comparison. Press Escape or choose Close Comparison to return to the conversation.'),
	navigation: ReviewerBotNavigation,
	description: localize('sessions.bots.reviewDescription', 'Review code changes for risks and missing tests.'),
	avatar: '🦉',
	prompts: [
		{ label: localize('sessions.bots.reviewChanges', 'Review current changes'), text: localize('sessions.bots.reviewPrompt', 'Review the current changes for risks.') },
		{ label: localize('sessions.bots.reviewTests', 'Check test coverage'), text: localize('sessions.bots.reviewTestsPrompt', 'Which tests are missing for these changes?') },
	],
	behavior: ReviewerBot,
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
