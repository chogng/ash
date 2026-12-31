import type { Direction } from '../../../base/browser/ui/grid/grid.js';
import { onUnexpectedError } from '../../../base/common/errors.js';
import { Disposable, type DisposableStore, toDisposable } from '../../../base/common/lifecycle.js';
import { observableFromEvent } from '../../../base/common/observable.js';
import { CommandsRegistry } from '../../../platform/commands/common/commands.js';
import { InstantiationType, registerSingleton } from '../../../platform/instantiation/common/extensions.js';
import { IInstantiationService, refineServiceDecorator } from '../../../platform/instantiation/common/instantiation.js';
import type { InstantiationService } from '../../../platform/instantiation/common/instantiationService.js';
import { ILayoutService } from '../../../platform/layout/browser/layoutService.js';
import { SessionsPart } from '../../../workbench/browser/parts/sessions/sessionsPart.js';
import { SessionActivityBar } from '../../../workbench/contrib/sessions/browser/parts/sessionActivityBar.js';
import { ISessionsGridDelegate, SessionsGridContent } from '../../../workbench/contrib/sessions/browser/parts/sessionsGridContent.js';
import { ISessionsService, type SessionsService } from '../../../workbench/contrib/sessions/browser/sessionsService.js';
import type { ISessionGridPane } from '../../../workbench/services/sessions/browser/sessionGridPane.js';
import { ISessionsPartService, type ISessionView } from '../../../workbench/services/sessions/browser/sessionsPartService.js';
import { SHOW_ASH_CHAT_COMMAND } from '../../../workbench/services/sessions/common/chatWorkspace.js';
import { getSessionWindowMode } from '../../../workbench/services/sessions/common/session.js';
import { ISessionsConversationService } from '../../../workbench/services/sessions/common/sessionsConversation.js';
import { IWindowContributions } from '../windowContributions.js';
import type { IAgentWorkbenchLayoutService } from '../workbench.js';

const IWindowSessionsService = refineServiceDecorator<ISessionsService, SessionsService>(ISessionsService);

/** Owns the main window's Sessions frame, its content scope and the pane binding. */
export class SessionsParts extends Disposable implements ISessionsPartService {
	declare readonly _serviceBrand: undefined;
	readonly mainPart: SessionsPart;
	readonly mainContent: SessionsGridContent;

	constructor(
		@IInstantiationService instantiation: IInstantiationService,
		@ILayoutService layout: IAgentWorkbenchLayoutService,
		@IWindowSessionsService private readonly view: SessionsService,
		@IWindowContributions contributions: IWindowContributions,
	) {
		super();
		try {
			const scope = instantiation.createChild(undefined, this._store);
			const visible = observableFromEvent(this, layout.onDidChangePartVisibility, () => layout.isPartVisible('sessions'));
			scope.registerInstance(ISessionsGridDelegate, {
				_serviceBrand: undefined,
				singlePane: layout.isPhoneLayout,
				...contributions.createPanes(scope, this._store, () => view.openNewSession()),
				createSessionActivityBar: container => scope.createInstance(
					SessionActivityBar, container, layout.sessionActivityBarColumn, visible, () => this.mainPart.focus(),
				),
				returnToGrid: selection => {
					if (selection.kind === 'session' && getSessionWindowMode(selection.active.session) === 'chat'
						&& selection.active.session.backendSessionId === undefined && CommandsRegistry.hasCommand(SHOW_ASH_CHAT_COMMAND)) {
						void view.openAshChat(selection.active.session.sessionId, selection.active.threadId).catch(onUnexpectedError);
					} else {
						view.activateSelection(selection);
					}
				},
			});
			this.mainPart = this._register(scope.createInstance(SessionsPart, layout.mainContainer, SessionsGridContent.ID));
			const content = this.mainPart.getContent(SessionsGridContent);
			if (!content) throw new Error(`Expected SessionsGridContent for '${SessionsGridContent.ID}'`);
			this.mainContent = content;
		} catch (error) {
			this.dispose();
			throw error;
		}
	}

	attach(): void {
		this._register(this.view.attachPart(this));
	}

	get onDidFocusPane() { return this.mainContent.onDidFocusPane; }
	get onDidToggleMaximizeSession() { return this.mainContent.onDidToggleMaximizeSession; }

	prepareChatSource(pane: ISessionGridPane): void { this.mainContent.prepareChatSource(pane); }

	updatePanes(panes: readonly ISessionGridPane[], activePane: ISessionGridPane | undefined): void {
		this.mainContent.updatePanes(panes, activePane);
	}

	getViewOfPane(pane: ISessionGridPane): ISessionView | undefined { return this.mainContent.getViewOfPane(pane); }
	getActiveSessionView(): ISessionView | undefined { return this.mainContent.getActiveSessionView(); }
	getFocusedSessionView(): ISessionView | undefined { return this.mainContent.getFocusedSessionView(); }
	getNeighborPane(pane: ISessionGridPane, direction: Direction): ISessionGridPane | undefined { return this.mainContent.getNeighborPane(pane, direction); }
	focusPane(pane: ISessionGridPane): void { this.mainContent.focusPane(pane); }
	toggleMaximizePane(pane: ISessionGridPane): void { this.mainContent.toggleMaximizePane(pane); }
	setContentVisible(visible: boolean): void { this.mainPart.setContentVisible(visible); }
}

registerSingleton(ISessionsPartService, SessionsParts, InstantiationType.Eager);

/** Publish both services before attaching the model can synchronously create a conversation. */
export function registerSessionsParts(services: InstantiationService, lifetime: DisposableStore): SessionsParts {
	const parts = services.get(ISessionsPartService);
	if (!(parts instanceof SessionsParts)) throw new Error('The Agent Window requires SessionsParts');
	// The window service container outlives the layout and the session model.
	lifetime.add(toDisposable(() => parts.dispose()));
	services.registerInstance(ISessionsConversationService, parts.mainContent);
	parts.attach();
	return parts;
}
