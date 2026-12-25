import { observableValue, type ITransaction } from '../../../../base/common/observable.js';
import type { ISession } from '../common/session.js';
import { SessionPaneTabs, type IPaneViewState } from '../common/sessionPane.js';
import type { SessionsViewSelection } from './visibleSessions.js';
import { SessionBinding, type ISessionBinding } from './sessionHost.js';

export const enum SessionGridPaneKind {
	Slot = 'slot',
	Detached = 'detached',
}

export interface ISessionGridPane extends ISessionBinding, IPaneViewState {
	readonly chatSource?: string;
	readonly kind: SessionGridPaneKind;
	toggleSticky(): void;
}

export class SessionGridPane extends SessionBinding implements ISessionGridPane {
	readonly sticky = observableValue(this, false);
	readonly tabs: SessionPaneTabs;
	get isDetached() { return this.kind === SessionGridPaneKind.Detached; }
	toggleSticky(): void { this.sticky.set(!this.sticky.get()); }

	override show(selection: SessionsViewSelection | undefined, tx?: ITransaction): void {
		super.show(selection, tx);
		this.tabs.reveal(this.chat.get(), tx);
	}

	constructor(readonly kind: SessionGridPaneKind, draft: (id: string) => ISession | undefined, readonly chatSource?: string) {
		super(draft);
		this.tabs = new SessionPaneTabs(this.session, this.chat, this.isDetached);
	}
}
