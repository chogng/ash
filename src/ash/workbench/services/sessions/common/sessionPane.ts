import { derived, observableValue, type IObservable, type ITransaction } from '../../../../base/common/observable.js';
import { isInlineFollowUp, type IChat, type ISession } from './session.js';

export interface IPaneViewState {
	readonly sticky: IObservable<boolean>;
	readonly isDetached: boolean;
	readonly tabs: SessionPaneTabs;
}

/** Closed tabs belong to a pane. Closing a tab never archives its thread. */
export class SessionPaneTabs {
	private readonly closed = observableValue<readonly IChat[]>(this, []);
	private readonly available = derived(reader => {
		const active = this.active.read(reader);
		if (this.detached) return active ? [active] : [];
		return this.session.read(reader)?.chats.read(reader).filter(chat =>
			chat === active || (!chat.isArchived.read(reader) && !isInlineFollowUp(chat.origin.read(reader)))) ?? [];
	});
	readonly openChats = derived(reader => {
		const closed = this.closed.read(reader);
		return this.available.read(reader).filter(chat => !closed.includes(chat));
	});
	readonly closedChats = derived(reader => {
		const available = this.available.read(reader);
		return this.closed.read(reader).filter(chat => available.includes(chat));
	});
	get lastClosedChat() { return this.closedChats.get().at(-1); }
	readonly visibleChatTabs = derived(reader => this.openChats.read(reader).filter(chat =>
		chat === this.active.read(reader) || chat.origin.read(reader).type !== 'agentSpawn'));
	readonly shouldShowChatTabs = this.visibleChatTabs.map(chats => chats.length > 1);

	constructor(private readonly session: IObservable<ISession | undefined>,
		private readonly active: IObservable<IChat | undefined>, private readonly detached: boolean) { }

	close(chat: IChat): void {
		if (chat !== this.active.get() && this.openChats.get().includes(chat)) this.closed.set([...this.closedChats.get(), chat]);
	}

	reveal(chat: IChat | undefined, tx?: ITransaction): void {
		const closed = this.closed.get();
		if (closed.length) this.closed.set(chat ? this.closedChats.get().filter(item => item !== chat) : [], tx);
	}
}
