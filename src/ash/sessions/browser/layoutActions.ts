import { IAgentWindowService } from '../services/agentWindow/common/agentWindowService.js';
import type { ServicesAccessor } from '../../platform/instantiation/common/instantiation.js';
import { localize2 } from '../../nls.js';
import { Lxicon } from '../../base/common/lxicons.js';
import { DisposableStore, toDisposable, type IDisposable } from '../../base/common/lifecycle.js';
import { MenusRegistry, Action2, registerAction2 } from '../../platform/actions/common/actions.js';
import { ContextKeyExpr, RawContextKey, type IContextKeyService } from '../../platform/contextkey/common/contextkey.js';
import {
	EditorAreaVisibleContext,
	SideBarVisibleContext,
	SessionsCodeEditorContext,
	PanelVisibleContext,
} from '../../workbench/common/contextkeys.js';
import type { IAgentWorkbenchLayoutService } from './workbench.js';
import type { EditorParts } from './parts/editorParts.js';
import { Menus } from './menus.js';
import { ChatConversationPageContext, SessionsEditorPageHasConversationContext } from '../common/contextkeys.js';

const sessionsPartHidden = new RawContextKey<boolean>('sessions.sessionPartHidden', false);
const conversationCovered = new RawContextKey<boolean>('sessions.conversationCovered', false);

/** Registers window-local commands and derives menu state from Part visibility. */
export function registerLayoutActions(
	layout: IAgentWorkbenchLayoutService,
	contextKeys: IContextKeyService,
	editor: EditorParts,
): IDisposable {
	const disposables = new DisposableStore();
	const sidebarVisible = SideBarVisibleContext.bindTo(contextKeys);
	const codeTools = SessionsCodeEditorContext.isEqualTo(true);
	const panelVisible = PanelVisibleContext.bindTo(contextKeys);
	const covered = conversationCovered.bindTo(contextKeys);
	const sessionsHidden = sessionsPartHidden.bindTo(contextKeys);
	const sidePanePage = ContextKeyExpr.or(ChatConversationPageContext.isEqualTo(true), SessionsCodeEditorContext.isEqualTo(true));
	const editorPageWithConversation = SessionsEditorPageHasConversationContext.isEqualTo(true);
	const conversationTogglePage = ContextKeyExpr.or(editorPageWithConversation, sidePanePage);
	const updateContext = (): void =>
		contextKeys.bufferChangeEvents(() => {
			sidebarVisible.set(layout.isPartVisible('sidebar'));
			sessionsHidden.set(!layout.isPartAvailable('sessions'));
			panelVisible.set(layout.isPartVisible('panel'));
			covered.set(contextKeys.getValue(SessionsCodeEditorContext.key) === true
				&& layout.isPartAvailable('sessions') && !layout.isPartVisible('sessions') && layout.isPartVisible('editor'));
		});
	updateContext();
	disposables.add(layout.onDidChangePartVisibility(updateContext));
	disposables.add(editor.onDidChangeEditors(updateContext));
	disposables.add(layout.onDidLayoutMainContainer(updateContext));
	disposables.add(
		toDisposable(() =>
			contextKeys.bufferChangeEvents(() => {
				sidebarVisible.reset();
				sessionsHidden.reset();
				panelVisible.reset();
				covered.reset();
			}),
		),
	);
	disposables.add(registerAction2(class ToggleSidebarVisibilityAction extends Action2 {
		constructor() {
			super({
				id: 'ash.sessions.toggleSidebar',
				title: localize2({ bundle: 'ash', key: 'sessions.navigation.showSidebar' }, 'Show sidebar'),
				icon: Lxicon.layoutSidebarLeftOff,
				toggled: {
					condition: SideBarVisibleContext.isEqualTo(true),
					title: localize2({ bundle: 'ash', key: 'sessions.navigation.hideSidebar' }, 'Hide sidebar'),
					tooltip: localize2({ bundle: 'ash', key: 'sessions.navigation.hideSidebar' }, 'Hide sidebar'),
					icon: Lxicon.layoutSidebarLeft,
				},
				menu: [
					{ id: Menus.TitleBarLeftLayout, group: 'navigation', order: 0 },
					{ id: Menus.TitleBarContext, group: 'navigation', order: 0 },
				],
			});
		}

		override run(): void {
			if (layout.isPartVisible('sidebar')) {
				layout.hidePart('sidebar');
			} else {
				layout.showPart('sidebar');
			}
		}
	}));
	disposables.add(registerAction2(class ToggleSessionPartAction extends Action2 {
		constructor() {
			const restoreSplitView = localize2('sessions.layout.restoreSplitView', 'Restore split view');
			super({
				id: 'sessions.toggleSessionPart',
				title: localize2('sessions.layout.maximizeEditor', 'Maximize editor'),
				icon: Lxicon.maximize,
				toggled: {
					condition: sessionsPartHidden.isEqualTo(true),
					title: restoreSplitView,
					tooltip: restoreSplitView,
					icon: Lxicon.minimize,
				},
				menu: { id: Menus.EditorPartLayout, when: editorPageWithConversation, group: 'navigation', order: 1 },
			});
		}

		override run(accessor: ServicesAccessor): Promise<void> | undefined {
			if (!layout.isPartVisible('editor') || !contextKeys.contextMatchesRules(conversationTogglePage)) return;
			return accessor.get(IAgentWindowService).setConversationVisible(!layout.isPartAvailable('sessions'), { preserveFocus: true });
		}
	}));
	disposables.add(MenusRegistry.appendMenuItem(Menus.TitleBarSidePane, {
		command: {
			id: 'sessions.toggleSessionPart',
			title: localize2('sessions.layout.maximizeSidePane', 'Maximize Side Panel'),
			icon: Lxicon.maximize,
			toggled: {
				condition: sessionsPartHidden.isEqualTo(true),
				title: localize2('sessions.layout.restoreSidePane', 'Restore Side Panel Size'),
				icon: Lxicon.minimize,
			},
		},
		when: ContextKeyExpr.and(sidePanePage, EditorAreaVisibleContext.isEqualTo(true)),
		group: 'navigation',
		order: 1,
	}));
	disposables.add(registerAction2(class CloseEditorPartAction extends Action2 {
		constructor() {
			super({
				id: 'sessions.closeEditorPart',
				title: localize2('sessions.layout.closeEditor', 'Close editor'),
				tooltip: localize2('sessions.layout.closeEditorTooltip', 'Close'),
				icon: Lxicon.layoutSidebarRightOff,
				menu: { id: Menus.EditorPartLayout, group: 'navigation', order: 2 },
			});
		}

		override run(): void {
			if (!editor.area.hasProductPage || !layout.isPartVisible('editor')) return;
			layout.updateParts(() => {
				layout.setPartAvailable('sessions', true);
				layout.hidePart('editor');
			});
			layout.focus();
		}
	}));
	disposables.add(registerAction2(class ShowConversationAction extends Action2 {
		constructor() {
			super({
				id: 'ash.sessions.showConversation',
				title: localize2({ bundle: 'ash', key: 'sessions.layout.showConversation' }, 'Show main conversation'),
				icon: Lxicon.chat,
				f1: true,
				precondition: conversationCovered.isEqualTo(true),
				menu: { id: Menus.TitleBarRightLayout, when: conversationCovered.isEqualTo(true), group: 'navigation', order: 0 },
			});
		}

		override run(): void { if (covered.get()) layout.showPart('sessions'); }
	}));
	disposables.add(MenusRegistry.appendMenuItem(Menus.EditorAddTab, {
		// Keep this entry disabled until a simulator host can open and own its view.
		command: {
			id: 'ash.sessions.openIOSSimulator',
			title: localize2({ bundle: 'ash', key: 'sessions.layout.iosSimulator' }, 'iOS Simulator'),
			icon: Lxicon.deviceMobile,
			precondition: ContextKeyExpr.false(),
		},
		when: codeTools,
		group: 'navigation',
		order: 5,
	}));

	return disposables;
}
