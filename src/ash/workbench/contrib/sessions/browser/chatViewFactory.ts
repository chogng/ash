import type { ChatVersionPane } from './sessionsService.js';
import { ChatVersionPicker } from './chat/chatVersionPicker.js';
import { SessionArtifacts } from './chat/sessionArtifacts.js';
import { ChatWidgetModel } from './chat/chatWidgetModel.js';
import { Emitter } from '../../../../base/common/event.js';
import { isAllInterfacesAuthority, isLocalhostAuthority } from '../../../../platform/url/common/trustedDomains.js';
import { addDisposableListener } from '../../../../base/browser/dom.js';
import { Disposable, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { autorun, constObservable, observableFromEvent, type IObservable, type IReader } from '../../../../base/common/observable.js';
import { status } from '../../../../base/browser/ui/aria/aria.js';
import { IAccessibleViewService, type AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { refineServiceDecorator, IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import type { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { ServiceCollection } from '../../../../platform/instantiation/common/serviceCollection.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IContextMenuService, IContextViewService } from '../../../../platform/contextview/browser/contextView.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { ChatWidget, type IChatWidgetModel } from '../../chat/browser/widget/chatWidget.js';
import type { ChatInputCompactControls, ChatInputControlHosts } from '../../chat/browser/widget/input/chatInputSurface.js';
import type { ChatInputDelegate } from '../../chat/browser/widget/input/chatInput.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { ChatWelcomeTitle } from './chat/chatWelcomeTitle.js';
import { ChatPromptStarters, getChatPromptStartersHelp } from './chat/chatPromptStarters.js';
import { IChatParagraphSources } from './chat/chatParagraphSources.js';
import type { IChatWidgetViewOptions } from '../../chat/browser/chat.js';
import { ReplyChatInputFactory } from './chat/replyChatInput.js';
import { getChatCreationHelp, type ChatCreationModel } from './chat/chatInputArtifactPill.js';
import { ChatView } from './chat/chatView.js';
import { ISessionPaneFactory, type ISessionPane } from './parts/sessionView.js';
import { NewChatView } from './chat/newChatView.js';
import { normalizeBrowserViewUrl, BrowserOpenLinksSettingId, BrowserOpenLocalhostLinksSettingId } from '../../../../platform/browserView/common/browserView.js';
import { IBrowserViewWorkbenchService } from '../../browserView/common/browserView.js';
import { IAgentWindowService } from '../../../services/sessions/common/agentWindowService.js';
import { openChatBrowserTab } from './chat/chatBrowserTab.js';
import { URI } from '../../../../base/common/uri.js';
import { CHAT_HISTORY_VIRTUALIZE_FROM, getSessionsChatInputLayoutHelp } from './chat/chatPresentation.js';

export interface ICompactChatModel extends IChatWidgetModel, ChatCreationModel {
	newChat(): void;
	readWelcomeDraft(reader: IReader): { readonly id: string; readonly revision: number; } | undefined;
}

export interface IChatViewSource {
	readonly id: string;
	readonly rootClass: string;
	readonly title: () => string;
	readonly inputLabel: () => string;
	readonly model: SyncDescriptor<ICompactChatModel>;
	readonly persistentDraftScope?: string;
	readonly useWorkbenchModelManagement?: true;
	readonly explicitModelSelection?: true;
	readonly textOnly?: true;
	readonly advanceWelcomePhrase?: false;
	readonly createDraftPicker?: (instantiation: IInstantiationService, hosts: ChatInputControlHosts, visible: IObservable<boolean>, model: ICompactChatModel) => ChatInputCompactControls;
	readonly accessibility: {
		readonly focusContext: string;
		readonly verbositySetting: AccessibilityVerbositySettingId;
		readonly hint: () => string;
	};
}

type ChatViewSource = IChatViewSource | ((container: HTMLElement) => ISessionPane);

/** Creates chat views with the selected model source and presentation capabilities. */
export interface IChatViewFactory extends ISessionPaneFactory {
	registerSource(id: string, source: ChatViewSource): IDisposable;
	createSessionChatView(container: HTMLElement, options: ConstructorParameters<typeof NewChatView>[1]): NewChatView;
}

export const IChatViewFactory = refineServiceDecorator<ISessionPaneFactory, IChatViewFactory>(ISessionPaneFactory);

export class ChatViewFactory extends Disposable implements IChatViewFactory {
	declare readonly _serviceBrand: undefined;
	private readonly unregistered = this._register(new Emitter<string>());
	readonly onDidUnregisterSource = this.unregistered.event;
	private readonly sources = new Map<string, ChatViewSource>();

	constructor(@IInstantiationService private readonly instantiation: IInstantiationService) { super(); }

	registerSource(id: string, source: ChatViewSource): IDisposable {
		if (this.sources.has(id)) throw new Error(`Chat view source already registered: ${id}`);
		this.sources.set(id, source);
		return toDisposable(() => {
			if (this.sources.delete(id) && !this.isDisposed) this.unregistered.fire(id);
		});
	}

	createSessionChatView(container: HTMLElement, options: ConstructorParameters<typeof NewChatView>[1]): NewChatView {
		return this.instantiation.createInstance(NewChatView, container, options);
	}

	createChatView(sourceId: string, container: HTMLElement, pane?: ChatVersionPane): ISessionPane {
		const options = this.sources.get(sourceId);
		if (!options) throw new Error(`Unknown Chat view source: ${sourceId}`);
		if (typeof options === 'function') return options(container);
		return this.instantiation.createInstance(CompactChatWidgetFactory).createView(container, options, pane);
	}
}

/** Assembles the compact composer after the window's editor and chat services are available. */
class CompactChatWidgetFactory {
	constructor(
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IContextKeyService private readonly contextKeys: IContextKeyService,
		@IConfigurationService private readonly configuration: IConfigurationService,
		@IContextMenuService private readonly menus: IContextMenuService,
		@IContextViewService private readonly contextViews: IContextViewService,
		@ICommandService private readonly commands: ICommandService,
		@IAccessibleViewService private readonly accessibleViews: IAccessibleViewService,
		@INotificationService private readonly notifications: INotificationService,
		@IOpenerService private readonly opener: IOpenerService,
		@IEditorService private readonly editors: IEditorService,
		@IBrowserViewWorkbenchService private readonly browsers: IBrowserViewWorkbenchService,
		@IAgentWindowService private readonly entries: IAgentWindowService,
	) { }

	private async openWebLink(resource: URI): Promise<void> {
		const url = normalizeBrowserViewUrl(resource.toString());
		const { host } = new URL(url);
		const local = isLocalhostAuthority(host) || isAllInterfacesAuthority(host);
		const internal = local ? this.configuration.getValue<boolean>(BrowserOpenLocalhostLinksSettingId)
			: this.configuration.getValue<string>(BrowserOpenLinksSettingId) === 'ash';
		if (!internal) {
			await this.opener.open(resource, { openExternal: true, allowContributedOpeners: false, allowCommands: false });
			return;
		}
		await openChatBrowserTab(url, this.entries, this.browsers, this.editors, true);
	}

	createView(container: HTMLElement, options: IChatViewSource, pane?: ChatVersionPane): ChatView {
		return new ChatView(container, (root, owner, shown) => {
			const contextKeys = owner.add(this.contextKeys.createScoped(root));
			contextKeys.createKey(options.accessibility.focusContext, true);
			// Nested input editors must inherit this page's accessibility context.
			const services = new ServiceCollection();
			services.set(IContextKeyService, contextKeys);
			const instantiation = owner.add(this.instantiation.createChild(services));
			const model = pane ? instantiation.createInstance(options.model.ctor, ...options.model.staticArguments, pane) : instantiation.createInstance(options.model);
			try {
				const paragraphSources = instantiation.getOptional(IChatParagraphSources);
				const createDraftPicker = options.createDraftPicker;
				const inputFactory = instantiation.createInstance(ReplyChatInputFactory);
				const welcome = owner.add(instantiation.createInstance(ChatWelcomeTitle, (reader: IReader) => model.readWelcomeDraft(reader), shown, options.advanceWelcomePhrase !== false));
				owner.add(addDisposableListener(root, 'focusin', event => {
					const { hint, verbositySetting } = options.accessibility;
					if (!root.contains(event.relatedTarget as Node) && this.configuration.getValue<boolean>(verbositySetting)) {
						status(hint());
					}
				}));
				let input!: ReturnType<ReplyChatInputFactory['create']>;
				const widget = instantiation.createInstance(ChatWidget<ICompactChatModel>,
					root, pane ? options.id + '-' + pane.id : options.id, model, () => model.newChat(),
					this.menus, this.contextViews, this.commands, this.accessibleViews, this.notifications,
					this.opener, this.editors, undefined,
					(container: HTMLElement, delegate: ChatInputDelegate) => {
						input = inputFactory.create(container, delegate, model, {
							get inputLabel() { return options.inputLabel(); },
							get placeholder() { return options.textOnly ? options.inputLabel() : undefined; },
							explicitModelSelection: options.explicitModelSelection,
							useWorkbenchModelManagement: options.useWorkbenchModelManagement,
							persistentDraftScope: options.persistentDraftScope,
							createDraftPicker: createDraftPicker && (hosts => createDraftPicker(instantiation, hosts, shown, model)),
							creationModel: options.textOnly ? undefined : model,
							accessibilityHelp: () => [getSessionsChatInputLayoutHelp(), getChatPromptStartersHelp(), !options.textOnly && getChatCreationHelp()].filter(Boolean).join('\n'),
						});
						input.element.classList.add('chat-composer');
						return input;
					}, {
						showPromptTimeline: true,
						welcomeTitle: welcome.title,
						codeBlockPresentation: 'card',
						messageActionSurface: 'chat',
						openWebLink: resource => this.openWebLink(resource),
						openParagraphSources: paragraphSources && (request => paragraphSources.open(request, href => {
							void this.openWebLink(URI.parse(href)).catch(error => this.notifications.error(String(error)));
						})),
						virtualizeHistoryFrom: constObservable(CHAT_HISTORY_VIRTUALIZE_FROM),
					} satisfies IChatWidgetViewOptions);
				if (model instanceof ChatWidgetModel) owner.add(instantiation.createInstance(SessionArtifacts, widget, model));
				if (pane) owner.add(instantiation.createInstance(ChatVersionPicker, root, pane, shown));
				const starters = owner.add(new ChatPromptStarters(widget.element, input));
				const canShowStarters = observableFromEvent(owner, model.onDidChange, () => {
					const { aiDisabled, interaction, phase } = model.inputState;
					return !aiDisabled && !interaction && phase !== 'submitting' && model.items.length === 0;
				});
				owner.add(autorun(reader => {
					const draft = model.readWelcomeDraft(reader);
					starters.setDraft(shown.read(reader) && canShowStarters.read(reader) ? draft?.id : undefined);
				}));
				return widget;
			} catch (error) {
				model.dispose();
				throw error;
			}
		}, {
			className: `${options.rootClass} ash-compact-chat-view ash-chat-content-layout`,
			label: options.title(),
		});
	}
}
