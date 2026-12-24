import '../../advisor/browser/advisorActions.js';
import './roleActions.js';
import './userRoleActions.js';
import { getActiveElement, isHTMLElement } from '../../../../base/browser/dom.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { AccessibleContentProvider, AccessibleViewProviderId, AccessibleViewType, AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { Extensions, type IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IInstantiationService, type ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { registerEditorPane } from '../../../../workbench/browser/editor.js';
import { EditorPaneMatch } from '../../../../workbench/browser/parts/editor/editorPane.js';
import { IEditorPart } from '../../../../workbench/browser/parts/editor/editorPart.js';
import { SessionsCodeEditorContext } from '../../../../workbench/common/contextkeys.js';
import { registerWorkbenchContribution, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { CHANNELS_VIEW_ID } from '../../../../workbench/contrib/collab/common/collab.js';
import { EditorInputSerializers } from '../../../../workbench/services/editor/common/editorInputSerializer.js';
import { IViewsService } from '../../../../workbench/services/views/common/viewsService.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import type { EditorParts } from '../../../browser/parts/editorParts.js';
import { CodeConversationPageContext, DiscussionsPageContext, AgentWindowModeContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { IAgentWindowService, type IAgentWindowEntry } from '../../../../workbench/services/sessions/common/agentWindowService.js';
import { IChatViewFactory } from '../../../../workbench/contrib/sessions/browser/chat/chatViewFactory.js';
import type { SearchResult } from '../../search/browser/searchModel.js';
import { ISessionsSearchService } from '../../search/browser/searchService.js';
import { contactsTitle, discussionsTitle } from './bot.js';
import { BotConversation } from './botConversation.js';
import { botsFocusContext } from './botsAccessibility.js';
import { BotsViewState, IBotsViewState } from './botsViewState.js';
import { ContactsEditor, ContactsInput } from './contactsEditor.js';
import { DiscussionSessions } from './discussionSessions.js';
import { DiscussionTurns, IDiscussionTurns } from './discussionTurns.js';
import { Discussions, IDiscussions } from './discussions.js';
import './media/bots.css';

const selectedKey = 'sessions.discussions.selected';
const sourceId = 'discussions';

registerSingleton(IDiscussionTurns, DiscussionTurns, InstantiationType.Delayed);
registerSingleton(IDiscussions, Discussions, InstantiationType.Delayed);
registerSingleton(IBotsViewState, BotsViewState, InstantiationType.Delayed);

registerEditorPane({
	id: ContactsEditor.ID, name: contactsTitle.value,
	canOpen: input => input instanceof ContactsInput ? EditorPaneMatch.Default : EditorPaneMatch.None,
	create: options => options.instantiationService!.createInstance(ContactsEditor),
});
EditorInputSerializers.registerStatic({
	typeId: 'sessions.editorInput.contacts',
	canSerialize: input => input instanceof ContactsInput,
	serialize: () => ({}),
	deserialize: () => new ContactsInput(),
});

async function openContacts(accessor: ServicesAccessor, context?: unknown, space = false): Promise<void> {
	const contexts = accessor.get(IContextKeyService);
	const editors = accessor.get(IEditorPart) as EditorParts;
	if (space && !contexts.getValue(SessionsCodeEditorContext.key)) await accessor.get(ICommandService).executeCommand('sessions.open.code');
	if (!contexts.getValue(SessionsCodeEditorContext.key)) return;
	const pane = await editors.openEditor(new ContactsInput(), { pinned: true, revealIfOpened: true }, editors.resolveAddTabTarget(context));
	if (pane instanceof ContactsEditor && contexts.getValue(SessionsCodeEditorContext.key)) {
		if (space) pane.showSpace();
		else pane.showDirectory();
	}
}

registerAction2(class OpenContacts extends Action2 {
	constructor() {
		const code = SessionsCodeEditorContext.isEqualTo(true);
		super({
			id: 'sessions.discussions.contacts', title: contactsTitle, icon: Lxicon.collab, f1: true,
			precondition: code, menu: { id: Menus.EditorAddTab, group: 'navigation', order: 6, when: code },
		});
	}
	override run(accessor: ServicesAccessor, context?: unknown): Promise<void> { return openContacts(accessor, context); }
});

CommandsRegistry.register('sessions.discussions.showSpace', accessor => openContacts(accessor, undefined, true));

registerAction2(class OpenDiscussions extends Action2 {
	constructor() {
		super({
			id: 'sessions.open.discussions', title: discussionsTitle, icon: Lxicon.commentDiscussion, f1: true,
			precondition: AgentWindowModeContext.isEqualTo('code'),
			menu: { id: Menus.ActivityBar, group: 'navigation', order: 25, when: AgentWindowModeContext.isEqualTo('code') },
		});
	}
	override async run(accessor: ServicesAccessor, source?: unknown): Promise<void> {
		const contexts = accessor.get(IContextKeyService);
		const commands = accessor.get(ICommandService);
		if (source === 'restore') {
			const id = accessor.get(IStorageService).get(selectedKey, StorageScope.WORKSPACE);
			const discussions = accessor.get(IDiscussions);
			if (id && !discussions.find(id)) await discussions.roles.refreshRoles().catch(() => undefined);
			if (id && (discussions.find(id) || discussions.roles.entries.get().some(bot => bot.id === id))) {
				return commands.executeCommand('sessions.discussions.openBot', id, 'restore');
			}
			return commands.executeCommand('sessions.open.code', 'restore');
		}
		if (contexts.getValue(AgentWindowModeContext.key) !== 'code') return;
		if (!contexts.getValue(SessionsCodeEditorContext.key)) await commands.executeCommand('sessions.open.code');
		await commands.executeCommand('sessions.discussions.contacts');
	}
});

CommandsRegistry.register('sessions.discussions.openBot', (accessor, id: unknown, source?: unknown) => {
	if (typeof id !== 'string' || !id.trim()) throw new TypeError('Invalid bot identity');
	const agentWindow = accessor.get(IAgentWindowService);
	const storage = accessor.get(IStorageService);
	const discussions = accessor.get(IDiscussions);
	const bots = discussions.roles;
	const entry: IAgentWindowEntry = {
		id: JSON.stringify([sourceId, id]), agentWindowMode: 'code', activityContext: DiscussionsPageContext.key,
		content: 'documents', chatSource: sourceId, restoreCommand: 'sessions.open.discussions', focus: 'conversation',
	};
	return agentWindow.openEntry(entry, () => {
		const room = discussions.find(id);
		if (!room && !bots.entries.get().some(bot => bot.id === id)) {
			return { id: 'code', content: 'documents', activityContext: CodeConversationPageContext.key, restoreCommand: 'sessions.open.code', focus: 'conversation' };
		}
		if (source !== 'restore' && !room?.latest) discussions.update(id, { openedAt: Date.now() });
		bots.activeBot.set(id, undefined);
		storage.store(selectedKey, id, StorageScope.WORKSPACE, StorageTarget.MACHINE);
		return entry;
	}, source === 'restore' ? { source } : undefined);
});

registerWorkbenchContribution('sessions.contrib.discussions', WorkbenchPhase.BlockRestore, accessor => {
	const store = new DisposableStore();
	const instantiation = accessor.get(IInstantiationService);
	const commands = accessor.get(ICommandService);
	store.add(accessor.get(IChatViewFactory).registerSource(sourceId, parent => instantiation.createInstance(BotConversation, parent)));
	store.add(accessor.get(IViewsService).registerViewOpener(CHANNELS_VIEW_ID, () => commands.executeCommand<void>('sessions.discussions.showSpace')));
	store.add(instantiation.createInstance(DiscussionSessions));
	const bots = accessor.get(IBotsViewState);
	const log = accessor.get(ILogService);
	const results = bots.entries.map<readonly SearchResult[]>(entries => entries.map(bot => ({
		id: `bot:${bot.id}`, category: 'bots', title: bot.title, description: bot.id.startsWith('user:') ? bot.description : undefined, icon: bot.icon,
		target: {
			kind: 'contributed',
			open: () => commands.executeCommand('sessions.discussions.openBot', bot.id),
		},
	})));
	store.add(accessor.get(ISessionsSearchService).registerSource(results, () => bots.refreshRoles().catch(error => {
		if (!isCancellationError(error)) log.warn('Failed to load personal Bots for Search', error);
	})));
	return store;
});

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: AccessibilityVerbositySettingId.Bots,
	defaultValue: true,
	parse: value => {
		if (typeof value !== 'boolean') throw new TypeError(localize('sessions.bots.verbosityInvalid', 'Bots accessibility verbosity must be boolean.'));
		return value;
	},
	setting: {
		valueType: 'boolean',
		title: localize('sessions.bots.verbosityTitle', 'Discussions Accessibility Help'),
		description: localize('sessions.bots.verbosityDescription', 'Announce how to open accessibility help when Discussions receives focus.'),
	},
});

for (const type of [AccessibleViewType.Help, AccessibleViewType.View]) {
	AccessibleViewRegistry.register({
		type, priority: 130, name: `sessionsBots.${type}`, when: ContextKeyExpr.has(botsFocusContext),
		getProvider: accessor => {
			const focused = getActiveElement(accessor.get(ILayoutService).activeContainer.ownerDocument);
			const region = focused?.closest<HTMLElement>('.ash-bots-page, .ash-contacts-editor, .ash-contacts-toolbar');
			return new AccessibleContentProvider(AccessibleViewProviderId.Bots, { type }, () => {
				if (type === AccessibleViewType.Help) {
					return localize('sessions.bots.help', 'Open a conversation or choose Contacts to find people and Bots. In a group, mention a Bot with @ to request a reply. In a private Bot session, start a message with @ and choose a role to ask the current agent to delegate a task and report back here. Use Up and Down Arrow to move between roles and Enter to open one. Press Shift+F10 for role actions, or choose Create Bot in Contacts. Press Enter to send or Shift+Enter for a new line. <keybinding:editor.action.accessibleView> reads the current region.');
				}
				return region?.innerText ?? '';
			}, () => {
				if (isHTMLElement(focused) && focused.isConnected) focused.focus();
				else region?.focus();
			}, AccessibilityVerbositySettingId.Bots);
		},
	});
}
