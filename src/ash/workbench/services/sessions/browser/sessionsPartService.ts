import type { Direction } from '../../../../base/browser/ui/grid/grid.js';
import type { Event } from '../../../../base/common/event.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import type { ISession } from '../common/session.js';
import type { ISessionGridPane } from './sessionGridPane.js';

export interface ISessionView {
	readonly element: HTMLElement;
	focus(): void;
}

export const ISessionsPartService = createServiceIdentifier<ISessionsPartService>('sessionsPartService');

/** The window owns the views. SessionsService supplies the panes and owns activation. */
export interface ISessionsPartService {
	readonly _serviceBrand: undefined;
	/** Create the source view before navigation commits, so factory errors reach the caller. */
	prepareChatSource(pane: ISessionGridPane): void;
	readonly onDidFocusPane: Event<string>;
	readonly onDidToggleMaximizeSession: Event<{ readonly session: ISession; readonly maximized: boolean; }>;
	updatePanes(panes: readonly ISessionGridPane[], activePane: ISessionGridPane | undefined): void;
	getViewOfPane(pane: ISessionGridPane): ISessionView | undefined;
	getActiveSessionView(): ISessionView | undefined;
	getFocusedSessionView(): ISessionView | undefined;
	getNeighborPane(pane: ISessionGridPane, direction: Direction): ISessionGridPane | undefined;
	focusPane(pane: ISessionGridPane): void;
	toggleMaximizePane(pane: ISessionGridPane): void;
	setContentVisible(visible: boolean): void;
}
