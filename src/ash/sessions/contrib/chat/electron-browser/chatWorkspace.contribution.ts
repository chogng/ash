import './chatVersionActions.js';
import { getSessionWindowMode } from '../../../../workbench/services/sessions/common/session.js';
import { PluginViews, type PluginViewSelectors } from '../browser/pluginViews.js';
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
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { IChatWidgetService } from '../../../../workbench/contrib/chat/browser/chat.js';
import { getChatCodeBlockCardAccessibilityHelp, getChatRequestAccessibilityHelp, getChatTableAccessibilityHelp } from '../../../../workbench/contrib/chat/browser/actions/chatAccessibilityHelp.js';
import { getSessionsChatInputLayoutHelp } from '../../../../workbench/contrib/sessions/browser/chat/chatPresentation.js';
import { getAshShareAccessibilityHelp, getChatBrowserAccessibilityHelp } from '../../../../workbench/contrib/sessions/browser/chat/sessionsChatAccessibilityHelp.js';
import { getSessionsListAttentionHelp, getSessionsListGroupingHelp, getSessionsListNavigationHelp } from '../../../../workbench/contrib/sessions/browser/views/sessionProjectActions.js';
import type { IChatListItem } from '../../../../workbench/contrib/chat/common/model/chatViewModel.js';
import { IChatViewFactory, type ICompactChatModel, type IChatViewSource } from '../../../../workbench/contrib/sessions/browser/chatViewFactory.js';
import { Disposable, DisposableStore, type IDisposable } from '../../../../base/common/lifecycle.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { registerWorkbenchContribution, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { ViewContainerLocation } from '../../../../workbench/common/views.js';
import { SessionsViewRegistry } from '../../../common/views.js';
import { ISessionPrimaryProviderServices, type ISessionProviderServices } from '../../../../workbench/contrib/sessions/browser/sessionProviderScope.js';
import { AshChatModel } from '../browser/ashChatModel.js';
import { getChatParagraphSourcesAccessibilityHelp, registerChatParagraphSources } from '../../../../workbench/contrib/sessions/browser/chat/chatParagraphSources.js';
import { AshChatComposerFooter } from '../browser/ashChatComposerFooter.js';
import { getChatDraftProjectPickerHelp } from '../browser/chatDraftProjectPicker.js';
import { ASH_CHAT_SOURCE, ASH_CHAT_SELECTED_CONTEXT, CHAT_WORKSPACE_ENTRY_REQUEST, CHAT_WORKSPACE_NAVIGATION_ID, SHOW_ASH_CHAT_COMMAND, SHOW_CHAT_WORKSPACE_COMMAND } from '../../../../workbench/services/sessions/common/chatWorkspace.js';
import { ChatListCatalog, IChatListCatalog, NativeChatCatalogSource } from '../../../../workbench/contrib/sessions/browser/chat/chatListModel.js';
import { SessionsView } from '../../sessions/browser/views/sessionsView.js';
import { IAgentWindowService, type IAgentWindowEntry } from '../../../../workbench/services/sessions/common/agentWindowService.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import type { WorkflowTarget } from '../../../../platform/workflows/common/workflowService.js';
import { ISymphonyService } from '../../symphony/browser/symphonyService.js';
import { WorkflowActions } from '../../workflows/browser/workflowActions.js';
import { withWorkflowInbox } from '../../workflows/browser/workflowInbox.js';
import { IWorkflowCatalog, mainWorkflow, WorkflowOverviewId } from '../../workflows/browser/workflowCatalog.js';
import { type ChatVersionPane, ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { ashDocumentConversationStorageKey, DocumentConversation } from '../browser/documentConversation.js';
import { INativeChatModelPreferencesService } from '../browser/nativeChatModelPreferencesService.js';

const newAshChatCommand = 'sessions.chat.newAshChat';

const ashChatViewSource = {
	id: 'sessions.editor.ashChat',
	rootClass: 'ash-native-chat-widget',
	title: () => localize('sessions.chat.ashTitle', 'Ash Chat'),
	inputLabel: () => localize('sessions.chat.inputPlaceholder', 'Describe a task or ask a question'),
	persistentDraftScope: 'ash-chat',
	advanceWelcomePhrase: false,
	useWorkbenchModelManagement: true,
	explicitModelSelection: true,
	createDraftPicker: (instantiation, hosts, visible, model) => instantiation.createInstance(AshChatComposerFooter, hosts, visible, model),
	accessibility: {
		focusContext: 'ashNativeChatFocused',
		verbositySetting: AccessibilityVerbositySettingId.Chat,
		hint: () => localize('sessions.chat.ashAccessibilityHint', 'Press Alt+F1 for Ash Chat accessibility help.'),
	},
} satisfies Omit<IChatViewSource, 'model'>;

/** Binds the compact Chat view to the native selection. */
class NativeChatWorkspaceModel extends AshChatModel implements ICompactChatModel {
	private transferringInput = false;

	get keepInputOnDraftRecovery(): boolean { return this.transferringInput; }

	constructor(
		private readonly pluginViewSkills: PluginViewSelectors,
		private readonly workflows: IWorkflowCatalog,
		private readonly pane: ChatVersionPane,
		@ISessionsService private readonly view: ISessionsService,
		@ISessionsManagementService private readonly management: ISessionsManagementService,
		@ISessionPrimaryProviderServices primary: ISessionProviderServices,
		@ICommandService private readonly commands: ICommandService,
		@IConfigurationService configuration: IConfigurationService,
		@IStorageService storage: IStorageService,
		@IContextKeyService contexts: IContextKeyService,
		@INativeChatModelPreferencesService modelPreferences: INativeChatModelPreferencesService,
		@IInstantiationService private readonly workflowServices: IInstantiationService,
	) {
		const initial = pane.selection.get();
		if (!initial) throw new Error('The compact Chat view needs a restored Sessions selection');
		super(initial, 'compact', management, primary.chat, primary.prompts, primary.models, primary.execution, configuration, storage, commands, contexts, modelPreferences, workflowServices);

		// Only title changes affect a notice. Board polling may replace all issue objects.
		const titles = derived(reader => JSON.stringify(workflows.activity.read(reader)?.reports.map(report => this.reportTitle(report.target, reader))));
		this._register(autorun(reader => {
			workflows.activity.read(reader);
			titles.read(reader);
			pluginViewSkills.read(reader);
			this.notifyPresentationChanged();
		}));
		let previous: ReturnType<typeof pane.reference.get>;
		this._register(autorun(reader => {
			const selection = pane.selection.read(reader);
			const reference = pane.reference.read(reader);
			this.transferringInput = reference?.kind === 'draft' && !!this.threadId && reference.recoveredFromThreadId === this.threadId;
			if (selection) this.bindSelection(selection);
			if (reference !== previous && reference?.kind === 'thread' && this.threadId === reference.threadId) {
				this.restoreThreadModel(reference.model, reference.effort);
			}
			previous = reference;
			this.notifyPresentationChanged();
			this.transferringInput = false;
		}));
	}

	private reportTitle(target: WorkflowTarget, reader?: IReader): string {
		if (target.type === 'session') {
			return this.management.getSession(target.sessionId)?.title.read(reader) || localize('workflow.missing', 'Task unavailable');
		}
		const issues = this.workflowServices.get(ISymphonyService).state.read(reader).conversations;
		return issues.find(issue => issue.id === target.jobId && issue.projectId === target.projectId)?.title || localize('workflow.issue', 'Local Symphony issue');
	}

	override get items(): readonly IChatListItem[] {
		const items = super.items;
		const activity = this.workflows?.activity.get();
		if (!activity || !this.sessionId || !this.threadId) return items;
		const main = mainWorkflow(this.workflows.records.get(), { sessionId: this.sessionId, threadId: this.threadId });
		if (!main || main.workflowId !== activity.workflowId) return items;
		return withWorkflowInbox(items, main, activity,
			target => this.reportTitle(target),
			target => this.workflowServices.createInstance(WorkflowActions).openTask(target).catch(error => this.workflowServices.get(INotificationService).error(error)),
			stepId => this.commands.executeCommand<void>('sessions.reviewWorkflowTasks', stepId));
	}

	override get inputState() {
		return { ...super.inputState, skillSelectors: this.pluginViewSkills?.get() ?? [] };
	}

	protected override recoverMissingThread(): boolean {
		const reference = this.pane.reference.get();
		if (reference?.kind !== 'thread' || reference.sessionId !== this.sessionId || reference.threadId !== this.threadId) return false;
		return this.view.recoverMissingThread(reference.sessionId, reference.threadId, this.selectedModel);
	}

	override async selectModel(model: ModelRef): Promise<void> {
		const generation = this.composerGeneration;
		await super.selectModel(model);
		if (generation === this.composerGeneration) this.view.setChatModelPreference({ model, effort: this.preferredReasoningEffort() }, this.pane);
	}

	override async selectReasoningEffort(effort: ModelReasoningEffort | undefined): Promise<void> {
		const generation = this.composerGeneration;
		await super.selectReasoningEffort(effort);
		if (generation === this.composerGeneration) this.view.setChatModelPreference({ model: this.selectedModel, effort }, this.pane);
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
		if (isCurrent()) this.view.selectChatThread(target.sessionId, target.threadId, this.pane);
	}

	newChat(): void { void this.commands.executeCommand(newAshChatCommand).catch(onUnexpectedError); }

	readWelcomeDraft(reader: IReader) {
		const reference = this.pane.reference.read(reader);
		const id = reference?.kind === 'draft' ? reference.id : reference?.threadId === this.threadId ? this.welcomeDraftId : undefined;
		return id ? { id, revision: 0 } : undefined;
	}
}

export function registerChatWorkspace(): readonly string[] {
	registerSingleton(IChatListCatalog, new SyncDescriptor(ChatListCatalog, [[
		new SyncDescriptor(NativeChatCatalogSource),
		new SyncDescriptor(ExtensionChatListSource),
	]], true));

	registerAshChatAccessibility();
	registerChatParagraphSources();
	registerChatWorkspaceNavigation();
	CommandsRegistry.register('sessions.open.new', (accessor, origin) => accessor.get(ICommandService).executeCommand(newAshChatCommand, origin));

	registerWorkbenchContribution(ChatWorkspaceContribution.ID, WorkbenchPhase.BlockRestore,
		accessor => {
			const services = accessor.get(IInstantiationService);
			const store = new DisposableStore();
			const pluginViews = store.add(services.createInstance(PluginViews));
			store.add(services.createInstance(ChatWorkspaceContribution, pluginViews.selectors));
			return store;
		});
	return [ChatWorkspaceContribution.ID];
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
					localize('sessions.chat.sidebarAccessibilityHelp', 'Use Up and Down Arrow to move through the Chat sidebar. Press Enter to open a chat. Use Right and Left Arrow to expand and collapse projects. On a project row, press Tab to reach New chat in this project. Press Shift+F10 to open row actions. Use New to start a draft, or open Projects from the navigation to manage projects.'),
					getSessionsListNavigationHelp(),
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
		pluginViewSkills: PluginViewSelectors,
		@IAgentWindowService agentWindow: IAgentWindowService,
		@IStorageService storage: IStorageService,
		@ISessionsService view: ISessionsService,
		@ISessionsManagementService sessions: ISessionsManagementService,
		@IOpenerService opener: IOpenerService,
		@IChatViewFactory chatViews: IChatViewFactory,
		@IWorkflowCatalog workflows: IWorkflowCatalog,
	) {
		super();
		const inbox = this._register(new DisposableStore());
		this._register(autorun(reader => {
			const selected = view.chatSelection.read(reader);
			const main = selected?.kind === 'thread' && mainWorkflow(workflows.records.read(reader), selected);
			inbox.clear();
			if (main) inbox.add(workflows.watch(main));
		}));
		const chatSource = ASH_CHAT_SOURCE;
		const promotedDraftId = (sessionId: string, threadId: string, reader: IReader) => sessions.getReplacedDraft(sessionId, threadId, reader);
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
				if (!reference.threadId || !session || getSessionWindowMode(session) !== 'chat' || session.isArchived.get() !== false
					|| !session.chats.get().some(chat => chat.threadId === reference.threadId && chat.isArchived.get() === false)) return false;
				await sessions.prepareThread(reference.id, reference.threadId);
				signal.throwIfAborted();
				view.selectChatThread(reference.id, reference.threadId);
			}
			return true;
		}, storage));
		this._register(chatViews.registerSource(chatSource, { ...ashChatViewSource, model: new SyncDescriptor(NativeChatWorkspaceModel, [pluginViewSkills, workflows]) }));
		const entry: IAgentWindowEntry = {
			id: chatSource, activityContext: ASH_CHAT_SELECTED_CONTEXT,
			content: 'conversation', sidebarContainerId: CHAT_WORKSPACE_NAVIGATION_ID, chatSource,
			browserContext: derived(reader => {
				const selection = view.chatSelection.read(reader);
				return selection?.kind === 'thread' ? {
					id: JSON.stringify([selection.sessionId, selection.threadId]),
					thread: { sessionId: selection.sessionId, threadId: selection.threadId },
					draftId: promotedDraftId(selection.sessionId, selection.threadId, reader),
					detailsContainerId: mainWorkflow(workflows.records.read(reader), selection) ? WorkflowOverviewId : undefined,
				} : { id: selection?.id ?? 'draft' };
			}),
			openDocumentConversation: (resource, signal) => documents.open(resource, signal),
			restoreCommand: SHOW_ASH_CHAT_COMMAND, newSessionCommand: newAshChatCommand,
		};
		const openAshChat = async (source?: unknown): Promise<void> => {
			if (this.isDisposed) throw canceled();
			await agentWindow.openEntry(entry, undefined, source === 'restore' || source === 'startup' ? { source } : undefined);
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
		this._register(CommandsRegistry.register(SHOW_CHAT_WORKSPACE_COMMAND, (accessor, source) =>
			accessor.get(ICommandService).executeCommand(SHOW_ASH_CHAT_COMMAND, source)));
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
				if (!session || session.backendSessionId !== undefined || getSessionWindowMode(session) !== 'chat') return false;
				if (this.isDisposed || previous !== view.chatSelection.get() || entryCommand !== agentWindow.newSessionCommand) throw canceled();
				if (session.isArchived.get() !== false || !session.chats.get().some(thread => thread.threadId === address.threadId && thread.isArchived.get() === false)) {
					throw new Error(localize('chat.sessionLink.missing', 'This chat is unavailable on this connection.'));
				}
				if (!sessions.sessions.some(candidate => candidate.sessionId === address.sessionId
					&& candidate.isArchived.get() === false && candidate.chats.get().some(thread => thread.threadId === address.threadId && thread.isArchived.get() === false))) {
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

function registerAshChatAccessibility(): void {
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
						? localize('sessions.chat.ashAccessibilityHelp', 'Ash Chat has its own chat history and drafts. Use Tab to reach the model picker and Enter to open it. Enter sends a message, Shift+Enter inserts a line break, and Stop interrupts a reply. Open Accessible View to read the transcript. The Chat sidebar opens saved chats. New Chat starts a draft.')
						+ '\n\n' + localize({ bundle: 'ash.sessions', key: 'sessions.workspace.chatMenuHelp' }, 'Focus a saved chat in the sidebar and press Shift+F10. Choose Add to project to select or create a project. Joining a project uses its primary folder. Removing the chat restores its own folder. In Chat, the project name appears below the input when the chat belongs to a project. Choose Move to new window for the current chat or Open in new window for another chat.')
						+ '\n\n' + getSessionsChatInputLayoutHelp()
						+ '\n\n' + getChatDraftProjectPickerHelp()
						+ '\n\n' + getSessionsListNavigationHelp()
						+ '\n\n' + getSessionsListGroupingHelp()
						+ '\n\n' + getChatRequestAccessibilityHelp(true)
						+ '\n\n' + localize('sessions.chat.ashResponseActionsHelp', 'Use Tab to reach the response toolbar, then use the arrow keys to move between actions. When a voice is available, choose Read aloud after Copy message. Choose Stop reading aloud or press Escape to stop. Retry runs the latest request again and keeps the previous reply in this chat. Fork creates a sidebar branch through the selected reply. To copy the chat link, open the title menu and choose Copy, then Copy Deep Link.')
						+ '\n\n' + getChatCodeBlockCardAccessibilityHelp()
						+ '\n\n' + getChatTableAccessibilityHelp()
						+ '\n\n' + getChatParagraphSourcesAccessibilityHelp()
						+ '\n\n' + getChatBrowserAccessibilityHelp()
						+ '\n\n' + localize('sessions.list.forkSidebarHelp', 'Editing a message or choosing Retry keeps earlier versions in this chat. Choose Chat versions below a reply to switch versions, or Open to the Side to continue both versions independently. To hide the button, turn off Show chat versions in Desktop app settings. To create a sidebar branch, open More actions or press Shift+F10 on a chat row and choose Fork. On a branch, this menu also opens the source chat. Use the arrow beside More actions to expand or collapse branches. Right Arrow expands a chat or moves to its first branch. Left Arrow collapses it or moves to its parent. Press Enter to open the selected chat.')
						+ '\n\n' + localize('sessions.titlebar.ashChatHelp', 'For a saved chat, focus More chat actions in the title bar and press Enter or Down Arrow to open the menu. Choose Rename or double-click the title to edit it in place. Press Enter to save or Escape to cancel. The menu also offers pin, archive, and delete actions when available.')
						+ '\n\n' + getAshShareAccessibilityHelp()
						: model.items.filter(item => !item.transient).map(item => item.text).filter(Boolean).join('\n\n'),
					() => focused.isConnected ? focused.focus() : widget.focusInput(), AccessibilityVerbositySettingId.Chat);
			},
		});
	}
}
