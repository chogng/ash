import { ExtensionChatListSource } from './extensionChatListSource.js';
import { getActiveElement, isHTMLElement } from '../../../../base/browser/dom.js';
import { canceled, onUnexpectedError } from '../../../../base/common/errors.js';
import { autorun, derived, type IReader } from '../../../../base/common/observable.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { OPEN_SESSION_LINK_SCHEME, parseOpenSessionLinkUri } from '../../../../platform/agentHost/common/openSessionLink.js';
import { AccessibleContentProvider, AccessibleViewProviderId, AccessibleViewType, AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import type { ModelRef, ModelReasoningEffort } from '../../../../platform/models/common/agentModels.js';
import { modelRefIdentity } from '../../../../workbench/services/chat/common/modelCatalog.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { IChatWidgetService } from '../../../../workbench/contrib/chat/browser/chat.js';
import { getChatCodeBlockCardAccessibilityHelp, getChatRequestAccessibilityHelp, getChatTableAccessibilityHelp } from '../../../../workbench/contrib/chat/browser/actions/chatAccessibilityHelp.js';
import { getAshShareAccessibilityHelp } from '../browser/sessionsChatAccessibilityHelp.js';
import { getSessionsListAttentionHelp, getSessionsListGroupingHelp } from '../../sessions/browser/views/sessionsListActions.js';
import type { IChatListItem } from '../../../../workbench/contrib/chat/common/model/chatViewModel.js';
import { IChatViewFactory, getChatBrowserAccessibilityHelp, type ChatDraftModelSource, type ICompactChatModel, type IChatViewSource } from '../browser/chatViewFactory.js';
import { Disposable, DisposableStore, type IDisposable } from '../../../../base/common/lifecycle.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { registerWorkbenchContribution, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { ViewContainerLocation } from '../../../../workbench/common/views.js';
import { SessionsViewRegistry } from '../../../common/views.js';
import { ISessionPrimaryProviderServices, type SessionProviderServices } from '../../../../workbench/contrib/sessions/providers/agentHost/browser/sessionProviderScopeService.js';
import { AshChatModel } from '../browser/ashChatModel.js';
import { registerChatEntityDetails } from '../browser/chatEntityDetails.js';
import { getChatParagraphSourcesAccessibilityHelp, registerChatParagraphSources } from '../browser/chatParagraphSources.js';
import { AshChatComposerFooter } from '../browser/ashChatComposerFooter.js';
import { getChatDraftProjectPickerHelp } from '../browser/chatDraftProjectPicker.js';
import { ASH_CHAT_SELECTED_CONTEXT, CHAT_WORKSPACE_ENTRY_REQUEST, CHAT_WORKSPACE_LAST_BACKEND_KEY, CHAT_WORKSPACE_NAVIGATION_ID, SHOW_ASH_CHAT_COMMAND, SHOW_CHAT_WORKSPACE_COMMAND } from '../../../common/chatWorkspace.js';
import { ChatListCatalog, IChatListCatalog, NativeChatCatalogSource, type ChatListSource } from '../browser/chatListModel.js';
import { SessionsView } from '../../sessions/browser/views/sessionsView.js';
import { IAgentWindowService, type IAgentWindowEntry } from '../../../services/agentWindow/common/agentWindowService.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { ashDocumentConversationStorageKey, DocumentConversation } from '../browser/documentConversation.js';
import { INativeChatModelPreferencesService } from '../browser/nativeChatModelPreferencesService.js';
import '../browser/chat.contribution.js';

const newAshChatCommand = 'sessions.chat.newAshChat';

export interface ChatWorkspaceAdapter {
	readonly contributionIds: readonly string[];
	readonly catalogs: readonly SyncDescriptor<ChatListSource>[];
	readonly draftModels?: SyncDescriptor<ChatDraftModelSource>;
	readonly resumeCommands: ReadonlyMap<string, string>;
	readonly newDraftPreference?: { readonly setting: string; readonly command: string; };
}

const ashChatViewSource = {
	id: 'sessions.editor.ashChat',
	rootClass: 'ash-native-chat-widget',
	title: () => localize('sessions.chat.ashTitle', 'Ash Chat'),
	inputLabel: () => localize('sessions.chat.inputPlaceholder', 'Describe a task or ask a question'),
	persistentDraftScope: 'ash-chat',
	advanceWelcomePhrase: false,
	useWorkbenchModelManagement: true,
	explicitModelSelection: true,
	createDraftPicker: (instantiation, footer, visible, model) => instantiation.createInstance(AshChatComposerFooter, footer, visible, model),
	accessibility: {
		focusContext: 'ashNativeChatFocused',
		verbositySetting: AccessibilityVerbositySettingId.Chat,
		hint: () => localize('sessions.chat.ashAccessibilityHint', 'Press Alt+F1 for Ash Chat accessibility help.'),
	},
} satisfies Omit<IChatViewSource, 'model'>;

/** Binds the compact Chat view to the native selection and contributes cross-source draft choices. */
class NativeChatWorkspaceModel extends AshChatModel implements ICompactChatModel {
	private readonly draftModels: ChatDraftModelSource | undefined;

	constructor(
		modelSource: SyncDescriptor<ChatDraftModelSource> | undefined,
		@ISessionsService private readonly view: ISessionsService,
		@ISessionsManagementService private readonly management: ISessionsManagementService,
		@ISessionPrimaryProviderServices primary: SessionProviderServices,
		@ICommandService private readonly commands: ICommandService,
		@IConfigurationService configuration: IConfigurationService,
		@IStorageService storage: IStorageService,
		@IContextKeyService contexts: IContextKeyService,
		@IInstantiationService instantiation: IInstantiationService,
		@INativeChatModelPreferencesService modelPreferences: INativeChatModelPreferencesService,
	) {
		const initial = view.getChatSelection();
		if (!initial) throw new Error('The compact Chat view needs a restored Sessions selection');
		super(initial, 'compact', management, primary.chat, primary.prompts, primary.models, primary.execution, configuration, storage, commands, contexts, modelPreferences);
		this.draftModels = modelSource && instantiation.createInstance(modelSource);
		let previous: ReturnType<typeof view.chatSelection.get>;
		this._register(autorun(reader => {
			const selection = view.getChatSelection(reader);
			const reference = view.chatSelection.read(reader);
			if (selection) this.bindSelection(selection);
			if (reference !== previous && reference?.kind === 'thread' && this.threadId === reference.threadId) {
				this.restoreThreadModel(reference.model, reference.effort);
			}
			if (reference?.kind === 'draft' && this.draftModels) {
				this.draftModels.models.read(reader);
				if (previous?.kind !== 'draft' || previous.id !== reference.id) this.draftModels.initialize();
			}
			previous = reference;
			this.notifyModelChoicesChanged();
		}));
	}

	override get inputState() {
		const state = super.inputState;
		return this.draftModels && this.canSwitchDraftSource ? { ...state, models: [...state.models, ...this.draftModels.models.get()] } : state;
	}

	private get canSwitchDraftSource(): boolean {
		const selection = this.view.getChatSelection();
		return !!this.untitledSessionId && selection?.kind === 'untitled' && !selection.session.projectId;
	}

	override async selectModel(model: ModelRef): Promise<void> {
		if (this.draftModels && this.canSwitchDraftSource && this.draftModels.models.get().some(entry => modelRefIdentity(entry.model) === modelRefIdentity(model))) {
			return this.draftModels.selectModel(model, this);
		}
		const generation = this.composerGeneration;
		await super.selectModel(model);
		if (generation === this.composerGeneration) this.view.setChatModelPreference({ model });
	}

	override async selectReasoningEffort(effort: ModelReasoningEffort | undefined): Promise<void> {
		const generation = this.composerGeneration;
		await super.selectReasoningEffort(effort);
		if (generation === this.composerGeneration) this.view.setChatModelPreference({ model: this.selectedModel, effort });
	}

	async submitRequestEdit(item: IChatListItem, text: string, commandId: string): Promise<void> {
		const source = item.requestSource;
		if (!source || source.sessionId !== this.sessionId || source.threadId !== this.threadId) throw canceled();
		const generation = this.composerGeneration;
		const revision = this.view.navigationRevision;
		const isCurrent = () => !this.isDisposed && generation === this.composerGeneration && revision === this.view.navigationRevision;
		const target = await this.chatService.rewriteRequest({ ...source, text, commandId, commandInterpretation: this.commandInterpretation });
		if (!isCurrent()) return;
		await this.management.prepareThread(target.sessionId, target.threadId);
		if (isCurrent()) this.view.selectChatThread(target.sessionId, target.threadId);
	}

	newChat(): void { void this.commands.executeCommand(newAshChatCommand).catch(onUnexpectedError); }

	readWelcomeDraft(reader: IReader) {
		const reference = this.view.chatSelection.read(reader);
		const id = reference?.kind === 'draft' ? reference.id : reference?.threadId === this.threadId ? this.welcomeDraftId : undefined;
		return id ? { id, revision: 0 } : undefined;
	}
}

export function registerChatWorkspace(adapter?: ChatWorkspaceAdapter): readonly string[] {
	registerSingleton(IChatListCatalog, new SyncDescriptor(ChatListCatalog, [[
		new SyncDescriptor(NativeChatCatalogSource),
		new SyncDescriptor(ExtensionChatListSource),
		...(adapter?.catalogs ?? []),
	]], true));

	registerAshChatAccessibility(!!adapter?.draftModels);
	registerChatEntityDetails();
	registerChatParagraphSources();
	registerChatWorkspaceNavigation();
	CommandsRegistry.register('sessions.open.new', (accessor, origin) => {
		const preference = adapter?.newDraftPreference;
		let command = newAshChatCommand;
		if (preference && CommandsRegistry.hasCommand(preference.command)) {
			const { applicationValue, userValue, memoryValue, policyValue } = accessor.get(IConfigurationService).inspect(preference.setting);
			if ((policyValue ?? memoryValue ?? userValue ?? applicationValue) !== undefined) command = preference.command;
		}
		return accessor.get(ICommandService).executeCommand(command, origin);
	});

	registerWorkbenchContribution(ChatWorkspaceContribution.ID, WorkbenchPhase.BlockRestore,
		accessor => accessor.get(IInstantiationService).createInstance(ChatWorkspaceContribution, adapter));
	return [...(adapter?.contributionIds ?? []), ChatWorkspaceContribution.ID];
}

export function registerChatWorkspaceNavigation(): IDisposable {
	const registrations = new DisposableStore();
	const title = 'Chat';
	const localizationKey = { bundle: 'ash', key: 'sessions.activity.chat' };
	registrations.add(SessionsViewRegistry.registerViewContainer({
		id: CHAT_WORKSPACE_NAVIGATION_ID, title, localizationKey, location: ViewContainerLocation.Sidebar, isDefault: true, order: 2,
	}));
	registrations.add(SessionsViewRegistry.registerViews(CHAT_WORKSPACE_NAVIGATION_ID, [{
		id: CHAT_WORKSPACE_NAVIGATION_ID + '.view',
		title, localizationKey, canToggleVisibility: false,
		ctorDescriptor: new SyncDescriptor(SessionsView, [{
			chatAccessibility: {
				verbositySetting: AccessibilityVerbositySettingId.Chat,
				hint: () => localize('sessions.chat.sidebarAccessibilityHint', 'Press Alt+F1 for Chat sidebar accessibility help.'),
			},
		}]),
	}]));
	registrations.add(AccessibleViewRegistry.register({
		type: AccessibleViewType.Help,
		priority: 100,
		name: CHAT_WORKSPACE_NAVIGATION_ID,
		getProvider: (_accessor, target) => {
			if (!isHTMLElement(target) || !target.closest('.ash-chat-navigation-list')) return undefined;
			return new AccessibleContentProvider(AccessibleViewProviderId.SessionsChat, { type: AccessibleViewType.Help },
				() => [
					localize('sessions.chat.sidebarAccessibilityHelp', 'Use Up and Down Arrow to move through the Chat sidebar. Press Enter to open a conversation. Use Right and Left Arrow to expand and collapse projects. On a project row, press Tab to reach New chat in this project. Press Shift+F10 to open row actions. Use New to start a draft, or open Projects from the navigation to manage projects.'),
					getSessionsListGroupingHelp(),
					getSessionsListAttentionHelp(),
				].join('\n\n'),
				() => target.focus(), AccessibilityVerbositySettingId.Chat);
		},
	}));
	return registrations;
}

export class ChatWorkspaceContribution extends Disposable {
	static readonly ID = 'sessions.chatWorkspace';

	constructor(
		adapter: ChatWorkspaceAdapter | undefined,
		@IAgentWindowService agentWindow: IAgentWindowService,
		@IStorageService storage: IStorageService,
		@ISessionsService view: ISessionsService,
		@ISessionsManagementService sessions: ISessionsManagementService,
		@IOpenerService opener: IOpenerService,
		@IChatViewFactory chatViews: IChatViewFactory,
	) {
		super();
		const chatSource = 'ashChat';
		const promotedDraftId = (sessionId: string, threadId: string, reader: IReader) => [...sessions.materializedSessions.read(reader)]
			.find(([, session]) => session.sessionId === sessionId && session.threadId === threadId)?.[0];
		const documents = this._register(new DocumentConversation(ashDocumentConversationStorageKey, derived(reader => {
			const selection = view.chatSelection.read(reader);
			if (!selection) return undefined;
			const draftId = selection.kind === 'thread'
				? promotedDraftId(selection.sessionId, selection.threadId, reader) : selection.id;
			return {
				scope: 'ash', identity: draftId ?? (selection.kind === 'thread' ? JSON.stringify([selection.sessionId, selection.threadId]) : selection.id),
				reference: selection.kind === 'draft' ? { kind: 'draft' as const, id: selection.id }
					: { kind: 'conversation' as const, id: selection.sessionId, threadId: selection.threadId },
			};
		}), async (reference, signal) => {
			signal.throwIfAborted();
			if (!reference) {
				view.openChatDraft();
			} else if (reference.kind === 'draft') {
				await view.restoreChatSelection({ kind: 'draft', id: reference.id });
			} else {
				const session = await sessions.readCatalog(reference.id);
				signal.throwIfAborted();
				if (!reference.threadId || session?.kind !== 'chat' || session.status !== 'active'
					|| !session.chats.some(chat => chat.threadId === reference.threadId && chat.status === 'active')) return false;
				await sessions.prepareThread(reference.id, reference.threadId);
				signal.throwIfAborted();
				view.selectChatThread(reference.id, reference.threadId);
			}
			return true;
		}, storage));
		this._register(chatViews.registerSource(chatSource, { ...ashChatViewSource, model: new SyncDescriptor(NativeChatWorkspaceModel, [adapter?.draftModels]) }));
		const newDraft = view.chatSelection.map(current => current?.kind === 'draft');
		const entry: IAgentWindowEntry = {
			id: chatSource, activityContext: ASH_CHAT_SELECTED_CONTEXT,
			content: 'conversation', sidebarContainerId: CHAT_WORKSPACE_NAVIGATION_ID, chatSource,
			browserContext: derived(reader => {
				const selection = view.chatSelection.read(reader);
				return selection?.kind === 'thread' ? {
					id: JSON.stringify([selection.sessionId, selection.threadId]),
					draftId: promotedDraftId(selection.sessionId, selection.threadId, reader),
				} : { id: selection?.id ?? 'draft' };
			}),
			openDocumentConversation: (resource, signal) => documents.open(resource, signal),
			restoreCommand: SHOW_ASH_CHAT_COMMAND, newSessionCommand: newAshChatCommand, newDraft,
		};
		const openAshChat = async (source?: unknown): Promise<void> => {
			if (this.isDisposed) throw canceled();
			await agentWindow.openEntry(entry, undefined, source === 'restore' || source === 'startup' ? { source } : undefined);
			storage.store(CHAT_WORKSPACE_LAST_BACKEND_KEY, 'ash', StorageScope.WORKSPACE, StorageTarget.MACHINE);
		};
		this._register(CommandsRegistry.register(SHOW_ASH_CHAT_COMMAND, async (_accessor, source) => {
			await view.restoreChatSelection();
			if (source === CHAT_WORKSPACE_ENTRY_REQUEST) return entry;
			await openAshChat(source);
		}));
		this._register(CommandsRegistry.register(newAshChatCommand, async (_accessor, source) => {
			if (source === 'restore') await view.restoreChatSelection();
			else view.openChatDraft();
			await openAshChat(source);
		}));
		this._register(CommandsRegistry.register(SHOW_CHAT_WORKSPACE_COMMAND, (accessor, source) => {
			const lastBackend = storage.get(CHAT_WORKSPACE_LAST_BACKEND_KEY, StorageScope.WORKSPACE);
			const contributed = lastBackend && adapter?.resumeCommands.get(lastBackend);
			const command = contributed && CommandsRegistry.hasCommand(contributed) ? contributed : SHOW_ASH_CHAT_COMMAND;
			return accessor.get(ICommandService).executeCommand(command, source);
		}));
		// The desktop contribution registers after the shared opener, which handles Code and other hosts.
		this._register(opener.registerOpener({
			open: async target => {
				const resource = typeof target === 'string' ? URI.parse(target) : target;
				if (resource.scheme !== OPEN_SESSION_LINK_SCHEME || resource.authority !== 'local') return false;
				let address;
				try { address = parseOpenSessionLinkUri(resource); }
				catch { return false; }
				const previous = view.chatSelection.get();
				const entryCommand = agentWindow.newSessionCommand;
				const session = await sessions.readCatalog(address.sessionId);
				if (session?.kind !== 'chat' || session.backendSessionId !== undefined) return false;
				if (this.isDisposed || previous !== view.chatSelection.get() || entryCommand !== agentWindow.newSessionCommand) throw canceled();
				if (session.status !== 'active' || !session.chats.some(thread => thread.threadId === address.threadId && thread.status === 'active')) {
					throw new Error(localize('chat.sessionLink.missing', 'This conversation is unavailable on this connection.'));
				}
				if (!sessions.sessions.some(candidate => candidate.sessionId === address.sessionId
					&& candidate.status === 'active' && candidate.chats.some(thread => thread.threadId === address.threadId && thread.status === 'active'))) {
					await sessions.prepareThread(address.sessionId, address.threadId);
					if (this.isDisposed || previous !== view.chatSelection.get() || entryCommand !== agentWindow.newSessionCommand) throw canceled();
				}
				// The Chat view needs a selection during construction. An explicit link supplies its own.
				view.selectChatThread(address.sessionId, address.threadId);
				await openAshChat();
				return true;
			},
		}));
	}
}

function registerAshChatAccessibility(hasAdditionalModels: boolean): void {
	for (const type of [AccessibleViewType.Help, AccessibleViewType.View]) {
		AccessibleViewRegistry.register({
			type, priority: 100, name: `sessionsAshChat${type}`, when: ContextKeyExpr.has(ashChatViewSource.accessibility.focusContext),
			getProvider: accessor => {
				const focused = getActiveElement(accessor.get(ILayoutService).activeContainer.ownerDocument) as HTMLElement;
				const widget = accessor.get(IChatWidgetService).getAllWidgets().find(candidate => candidate.visible && candidate.domNode.contains(focused));
				if (!widget?.model) return undefined;
				const model = widget.model;
				return new AccessibleContentProvider(AccessibleViewProviderId.SessionsChat, { type },
					() => type === AccessibleViewType.Help
						? localize('sessions.chat.ashAccessibilityHelp', 'Ash Chat has its own conversation history and drafts. Use Tab to reach the model picker and Enter to open it. Enter sends a message, Shift+Enter inserts a line break, and Stop interrupts a reply. Open Accessible View to read the transcript. The Chat sidebar opens saved conversations. New Chat starts a draft.')
						+ (hasAdditionalModels ? '\n\n' + localize('sessions.chat.additionalModelsHelp', 'In an unsent draft without a project, selecting a model from another source opens a draft in that source.') : '')
						+ '\n\n' + localize({ bundle: 'ash.sessions', key: 'sessions.workspace.chatMenuHelp' }, 'For a saved conversation without a workspace, focus it in the sidebar and press Shift+F10, then choose Set Workspace. The input footer shows the bound folder. Once a folder is set, choose Continue in Code from the same menu to open the conversation and its history in Code.')
						+ '\n\n' + getChatDraftProjectPickerHelp()
						+ '\n\n' + getSessionsListGroupingHelp()
						+ '\n\n' + getChatRequestAccessibilityHelp(true)
						+ '\n\n' + localize('sessions.chat.ashResponseActionsHelp', 'Use Tab to reach the response toolbar, then use the arrow keys to move between actions. Copy Conversation Link copies an address that opens the saved conversation in Ash. Fork starts a new Ash conversation through this response.')
						+ '\n\n' + getChatCodeBlockCardAccessibilityHelp()
						+ '\n\n' + getChatTableAccessibilityHelp()
						+ '\n\n' + getChatParagraphSourcesAccessibilityHelp()
						+ '\n\n' + getChatBrowserAccessibilityHelp()
						+ '\n\n' + localize('sessions.chat.versionsHelp', 'For a conversation with edits, open More actions on its sidebar row and choose Conversation versions. Use Right Arrow to open the submenu and Enter to open a version.')
						+ '\n\n' + localize('sessions.list.forkSidebarHelp', 'In the sidebar, Tab to the Fork icon and press Enter to open its source conversation. Focus Conversation branches and press Enter to expand or collapse that conversation’s branches. On a conversation row, Right Arrow expands it or moves to its first branch. Left Arrow collapses it or moves to its parent.')
						+ '\n\n' + localize('sessions.titlebar.ashChatHelp', 'For a saved chat, focus More chat actions in the title bar and press Enter or Down Arrow to open the menu. Choose Rename or double-click the title to edit it in place. Press Enter to save or Escape to cancel. The menu also offers pin, archive, and delete actions when available.')
						+ '\n\n' + getAshShareAccessibilityHelp()
						: model.items.filter(item => !item.transient).map(item => item.text).filter(Boolean).join('\n\n'),
					() => focused.isConnected ? focused.focus() : widget.focusInput(), AccessibilityVerbositySettingId.Chat);
			},
		});
	}
}
