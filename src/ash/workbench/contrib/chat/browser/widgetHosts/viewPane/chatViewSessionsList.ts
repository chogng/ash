import type { Event } from '../../../../../../base/common/event.js';
import type { IDisposable } from '../../../../../../base/common/lifecycle.js';

/** The host owns layout and focus. The supplied list owns its tree and interactions. */
export interface IChatViewSessionsListControl extends IDisposable {
	readonly element: HTMLElement;
	readonly onDidRequestNewSession: Event<void>;
	readonly onDidRequestToggleLayout: Event<void>;
	readonly onDidOpenSession: Event<{ readonly preserveFocus: boolean; }>;
	layout(height: number, width: number): void;
	setVisible(visible: boolean): void;
	focus(): void;
}
