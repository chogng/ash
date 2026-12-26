import { Disposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { observableValue } from '../../../../../base/common/observable.js';
import { isCancellationError, onUnexpectedError } from '../../../../../base/common/errors.js';
import { IChatService, type AgentResponse, type ChatInteractionOfferChange } from '../../../../services/chat/common/chatService.js';

type Offer = NonNullable<ChatInteractionOfferChange['offer']>;
const history = { type: 'latest', turnLimit: 1, previewToolResults: true } as const;

/** Only a live, connection-owned offer authorizes an inline response. A catalog status never does. */
export class AgentSessionApprovalModel extends Disposable {
	readonly offer = observableValue<Offer | undefined>(this, undefined);
	private submitting: Offer | undefined;

	constructor(private readonly sessionId: string, private readonly threadId: string, turnId: string | undefined, @IChatService private readonly chat: IChatService) {
		super();
		const refresh = () => {
			if (this.isDisposed) return;
			const offer = chat.getInteractionOffer(sessionId, threadId);
			this.offer.set(offer?.sessionId === sessionId && offer.threadId === threadId && (!turnId || offer.turnId === turnId) && offer.interaction.request.type === 'approval' ? offer : undefined, undefined);
		};
		this._register(chat.onDidChangeInteractionOffer(event => {
			if (event.sessionId === sessionId && event.threadId === threadId) refresh();
		}));
		this._register(toDisposable(() => {
			void chat.unsubscribeThread(sessionId, threadId, this).catch(onUnexpectedError);
		}));
		// Background threads may have no open editor. Release this owner with the row.
		void chat.subscribeThread(sessionId, threadId, 0, this, history).then(refresh, error => {
			if (!this.isDisposed && !isCancellationError(error)) onUnexpectedError(error);
		});
	}

	async respond(offer: Offer, response: AgentResponse): Promise<void> {
		const { chat, sessionId, threadId } = this;
		const current = () => !this.isDisposed && this.offer.get() === offer && chat.getInteractionOffer(sessionId, threadId) === offer;
		if (this.submitting === offer || response.type !== 'approval' || !current()) return;
		if (response.response.decision !== 'approveOnce' && response.response.decision !== 'decline') return;
		const { request, requestId } = offer.interaction;
		if (request.type !== 'approval' || !(request.request.allowedDecisions ?? ['approveOnce', 'decline']).includes(response.response.decision)) return;
		this.submitting = offer;
		try {
			const { thread } = await chat.readThread(sessionId, threadId, history);
			if (!current()) return;
			const turn = thread.turns.find(turn => turn.turnId === offer.turnId);
			if (thread.status !== 'active' || thread.sessionId !== sessionId || thread.threadId !== threadId ||
				turn?.status !== 'waitingForApproval' || turn.pendingInteraction?.kind !== 'approval' || turn.pendingInteraction.requestId !== requestId) {
				this.offer.set(undefined, undefined);
				return;
			}
			await chat.resolveInteraction({ sessionId, threadId, turnId: offer.turnId, requestId, expectedSequence: thread.sequence, response });
			// A successful response may already have retired the service offer without a notification.
			if (!this.isDisposed && this.offer.get() === offer) this.offer.set(undefined, undefined);
		} finally {
			if (this.submitting === offer) this.submitting = undefined;
		}
	}
}
