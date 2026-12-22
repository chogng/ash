import { getNLSLanguage } from '../../nls.js';
import { groupChatTools } from '../../workbench/contrib/chat/browser/widget/chatContentParts/chatToolGroupSummary.js';
import type { IChatListItem, IChatToolGroup } from '../../workbench/contrib/chat/common/model/chatViewModel.js';
import type { IChatService, Thread } from '../../workbench/services/chat/common/chatService.js';

interface ActivityTitle {
	title?: { active: string; completed: string; };
	heading?: string;
	pending: boolean;
	refined: boolean;
}

/** Title generation only follows the live tail. Replaying history never starts inference. */
export class ChatActivityTitles {
	private readonly labels = new Map<string, ActivityTitle>();
	private currentTurn?: { readonly scope: string; requests: number; };

	present(
		items: readonly IChatListItem[],
		thread: Thread | undefined,
		service: Pick<IChatService, 'generateActivityTitle'>,
		changed: () => void,
		cardForTurn?: (turnId: string) => IChatToolGroup['card'],
	): readonly IChatListItem[] {
		const turn = thread?.turns.at(-1);
		const locale = getNLSLanguage();
		const scope = JSON.stringify([thread?.sessionId, thread?.threadId, turn?.turnId]);
		if (!turn || turn.status === 'interrupted' || turn.status === 'failed' || turn.status === 'cancelling') {
			this.currentTurn = undefined;
		} else if (this.currentTurn?.scope !== scope) {
			this.currentTurn = { scope, requests: 0 };
		}
		const owner = this.currentTurn;
		return groupChatTools(items, cardForTurn, (calls, latest, heading) => {
			const first = calls[0].call;
			const key = JSON.stringify([thread?.sessionId, thread?.threadId, first.turnId, first.itemId, locale]);
			const running = latest && turn?.turnId === first.turnId && turn.status === 'running';
			let entry = this.labels.get(key);
			if (thread && running && owner && service.generateActivityTitle && !entry?.pending && owner.requests < 16) {
				const ready = calls.filter(tool => !tool.streaming);
				// Revisit a tentative title once when inspection turns into editing.
				const edit = ready.find(tool => tool.call.binding?.activity?.type === 'fileEdit' || tool.call.binding?.activity?.type === 'edit');
				if (ready.length && (!entry || (edit && !entry.refined))) {
					const hints = ready.slice(0, 3);
					if (edit && !hints.includes(edit)) hints[2] = edit;
					const state: ActivityTitle = { title: entry?.title, heading, pending: true, refined: !!edit };
					this.labels.set(key, state);
					if (this.labels.size > 128) this.labels.delete(this.labels.keys().next().value!);
					entry = state;
					owner.requests++;
					void service.generateActivityTitle(thread.sessionId, thread.threadId, first.turnId, hints.map(tool => tool.call.itemId), locale).then(title => {
						state.pending = false;
						if (this.labels.get(key) !== state || this.currentTurn !== owner) return;
						state.title = title ?? state.title;
						changed();
					}, () => { state.pending = false; });
				}
			}
			if (!entry?.title || (running && heading && heading !== entry.heading)) return heading;
			const unfinished = running || calls.some(tool => !tool.result || tool.result.isError);
			return unfinished ? entry.title.active : entry.title.completed;
		});
	}
}
