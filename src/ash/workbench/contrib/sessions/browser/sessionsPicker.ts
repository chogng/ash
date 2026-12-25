import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import type { IQuickInputService, IQuickPickItem } from '../../../../platform/quickinput/common/quickInput.js';
import { sessionManagementLabel } from './sessionManagementLabels.js';
import { getRecencyEntryKey, type SessionRecencyEntry } from '../../../services/sessions/browser/sessionsRecencyHistory.js';
import { SessionStatus, getMainChat, isInlineFollowUp, type ISession, type SessionId, type ThreadId } from '../../../services/sessions/common/session.js';

export interface ISessionPickItem extends IQuickPickItem {
	readonly sessionId: SessionId;
	readonly threadId: ThreadId;
}

export function groupSessionsForPicker(sessions: readonly ISession[], history: readonly SessionRecencyEntry[], getLastViewedAt: (entry: SessionRecencyEntry) => number | undefined, active?: SessionRecencyEntry) {
	const visits = new Map(history.map((entry, index) => [getRecencyEntryKey(entry), index]));
	const activeKey = active && getRecencyEntryKey(active);
	const items = sessions.flatMap(session => {
		if (session.isArchived.get() !== false) return [];
		const threads = session.chats.get().filter(thread => thread.isArchived.get() === false && !isInlineFollowUp(thread.origin.get()));
		const main = getMainChat(session, threads);
		return threads.map((thread, index) => {
			const management = thread.management.get() ?? (thread === main ? session.management.get() : undefined);
			const item: ISessionPickItem = {
				sessionId: session.sessionId,
				threadId: thread.threadId,
				label: session.title.get().trim() || localize('sessions.list.untitled', 'Untitled Session'),
				description: [
					session.application?.label ?? session.providerLabel.get(),
					threads.length > 1 ? localize('sessions.history.thread', 'Thread {0}', index + 1) : undefined,
					thread !== main && thread.title.get()?.trim() !== session.title.get().trim() ? thread.title.get()?.trim() : undefined,
					sessionManagementLabel(management),
				].filter(Boolean).join(' · ') || undefined,
				detail: management?.activity?.text ?? management?.summary ?? thread.workspace.get()?.root ?? session.workspace.get()?.root ?? undefined,
			};
			const key = getRecencyEntryKey(item);
			const rank = visits.get(key);
			const updatedAt = thread.updatedAt.get()?.getTime();
			const status = thread.status.get();
			const busy = status === SessionStatus.InProgress || status === SessionStatus.NeedsInput || management?.status === 'working';
			let unread = false;
			if (activeKey !== key && !busy && updatedAt !== undefined && Number.isFinite(updatedAt)) {
				const lastViewed = getLastViewedAt(item);
				unread = lastViewed === undefined ? rank === undefined && !thread.isRead.get() : updatedAt > lastViewed;
			}
			return { item, needsInput: status === SessionStatus.NeedsInput || management?.status === 'needsInput', unread, rank: rank ?? Infinity };
		});
	});
	const groups = { needsInput: [] as ISessionPickItem[], unread: [] as ISessionPickItem[], other: [] as ISessionPickItem[] };
	for (const entry of items.sort((left, right) => left.rank - right.rank)) {
		groups[entry.needsInput ? 'needsInput' : entry.unread ? 'unread' : 'other'].push(entry.item);
	}
	return groups;
}

export async function pickSessionDestination(input: IQuickInputService, title: string, items: readonly (IQuickPickItem & { id: string; create?: boolean; })[], activeId?: string) {
	using resources = new DisposableStore();
	const picker = resources.add(input.createQuickPick<(typeof items)[number]>());
	picker.ariaLabel = picker.placeholder = title;
	picker.items = items;
	const activeItem = items.find(item => item.id === activeId);
	if (activeItem) picker.activeItems = [activeItem];
	return await new Promise<(typeof items)[number] | undefined>(resolve => {
		resources.add(picker.onDidAccept(() => { const item = picker.selectedItems[0]; if (item) { resolve(item); picker.hide(); } }));
		resources.add(picker.onDidHide(() => resolve(undefined)));
		picker.show();
	});
}
