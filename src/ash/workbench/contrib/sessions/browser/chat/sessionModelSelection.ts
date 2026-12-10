import { findLast } from '../../../../../base/common/arraysFind.js';
import { observableValue } from '../../../../../base/common/observable.js';
import type { Thread } from '../../../../services/chat/common/chatService.js';
import type { IActiveSessionThread, ModelRef, ThreadId } from '../../../../services/sessions/common/session.js';

/** Owns unsent model choices for one composer as it switches between durable threads. */
export class SessionModelSelection {
	// An entry with no model is explicit Auto. An absent entry restores the durable choice.
	private readonly choices = observableValue<ReadonlyMap<ThreadId, ModelRef | undefined>>(this, new Map());

	select(threadId: ThreadId, model: ModelRef | undefined): void {
		this.choices.set(new Map(this.choices.get()).set(threadId, model));
	}

	clear(threadId: ThreadId): void {
		const choices = new Map(this.choices.get());
		if (choices.delete(threadId)) this.choices.set(choices);
	}

	isAutomatic(threadId: ThreadId, thread: Thread | undefined): boolean {
		const choices = this.choices.get();
		if (choices.has(threadId)) return choices.get(threadId) === undefined;
		if (thread?.threadId !== threadId) return false;
		return lastConversationTurn(thread)?.modelRouting !== undefined;
	}

	resolveModel(active: IActiveSessionThread, thread: Thread | undefined): ModelRef | undefined {
		const lastTurn = thread?.threadId === active.threadId ? lastConversationTurn(thread) : undefined;
		return this.choices.get().get(active.threadId) ?? lastTurn?.model ?? active.session.model ?? undefined;
	}
}

function lastConversationTurn(thread: Thread) {
	return findLast(thread.turns, turn => turn.kind === undefined || turn.kind === 'coding');
}
