import { observeGreetingName } from '../../common/profile.js';
import { applyNewChatComposerLayout, getNewChatComposerOptions, type ChatComposerHostOptions } from './newChatComposerInput.js';
import type { ActionViewItemProvider } from '../../../../../base/browser/ui/actionbar/actionbar.js';
import { addDisposableListener, h } from '../../../../../base/browser/dom.js';
import { setAriaAttribute, status as announceStatus } from '../../../../../base/browser/ui/aria/aria.js';
import { type DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { autorun, observableSignalFromEvent } from '../../../../../base/common/observable.js';
import { onDidChangeLanguage, localize } from '../../../../../nls.js';
import { AccessibilityVerbositySettingId, IAccessibleViewService } from '../../../../../platform/accessibility/browser/accessibleView.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IContextMenuService, IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import type { IChatWidgetModel } from '../../../chat/browser/widget/chatWidget.js';
import type { ChatInputCompactControls, ChatInputControlHosts } from '../../../chat/browser/widget/input/chatInputSurface.js';
import { chatInputStateChanges, type ChatInputDelegate } from '../../../chat/browser/widget/input/chatInput.js';
import { IVoiceInputModeService } from '../../../chat/browser/voiceInputMode/voiceInputMode.js';
import { ChatInputEditor } from '../../../chat/browser/widget/input/chatInputEditor.js';
import type { ChatInputEditorOptions } from '../../../chat/browser/widget/input/chatInputEditorRegistry.js';
import { ChatInputPart } from '../../../chat/browser/widget/input/chatInputPart.js';
import { ChatInputTipPresenter } from '../../../chat/browser/widget/input/chatInputTipPresenter.js';
import { ILifecycleService } from '../../../../services/lifecycle/common/lifecycle.js';
import { ChatConfiguration } from '../../../chat/common/constants.js';
import { ChatInputArtifactPill, getChatCreationHelp, type ChatCreationModel } from './chatInputArtifactPill.js';
import { pendingChatDrafts, readNewChatDraftState, writeNewChatDraftState } from '../../common/newChatDraftState.js';
import { getNativeChatAccessibilityHelp } from './sessionsChatAccessibilityHelp.js';

interface ReplyChatInputOptions {
	readonly creationModel?: IChatWidgetModel & ChatCreationModel;
	readonly placeholder?: string;
	readonly inputLabel?: string;
	readonly explicitModelSelection?: true;
	readonly useWorkbenchModelManagement?: true;
	readonly persistentDraftScope?: string;
	readonly createDraftPicker?: (hosts: ChatInputControlHosts) => ChatInputCompactControls;
	readonly accessibilityHelp?: () => string;
}

export class ReplyChatInputFactory {
	constructor(
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IContextMenuService private readonly menus: IContextMenuService,
		@IContextViewService private readonly contextViews: IContextViewService,
		@IAccessibleViewService private readonly accessibleViews: IAccessibleViewService,
		@INotificationService private readonly notifications: INotificationService,
		@IStorageService private readonly storage: IStorageService,
		@ILifecycleService private readonly lifecycle: ILifecycleService,
		@IConfigurationService private readonly configuration: IConfigurationService,
	) { }

	create(container: HTMLElement, delegate: ChatInputDelegate, model: IChatWidgetModel, options: ReplyChatInputOptions): ChatInputPart {
		let creation: ChatInputArtifactPill | undefined;
		const createDraftPicker = options.createDraftPicker;
		const input = this.createInput(container, {
			...delegate,
			selectAutomaticModel: options.explicitModelSelection ? undefined : delegate.selectAutomaticModel,
			executeServerCommand: undefined,
			openChanges: undefined,
			readWorkspaceChanges: undefined,
			selectApprovalMode: undefined,
		}, () => options.placeholder ?? localize('sessions.chat.inputPlaceholder', 'Describe a task or ask a question'), {
			replyOnly: true,
			stageImages: !delegate.draft,
			useWorkbenchModelManagement: options.useWorkbenchModelManagement === true,
			chatModelSlider: true,
			attachMenuHost: { mode: 'chat', get artifactMenu() { return creation?.menu; } },
			renderCompactControls: hosts => {
				const draftPicker = createDraftPicker?.(hosts);
				if (options.creationModel) creation = new ChatInputArtifactPill(hosts.contextKeyService, options.creationModel);
				const actionViewItemProvider: ActionViewItemProvider = (action, presentation) => creation?.actionViewItemProvider(action, presentation)
					?? draftPicker?.actionViewItemProvider?.(action, presentation);
				return Object.assign(toDisposable(() => { creation?.dispose(); draftPicker?.dispose(); }), { actionViewItemProvider });
			},
			get inputLabel() { return options.inputLabel; },
			get followUpPlaceholder() { return options.placeholder; },
			accessibilityHelp: options.accessibilityHelp,
		});
		creation?.bind(input);
		const draftScope = options.persistentDraftScope;
		if (draftScope) {
			this.bindDraft(input, model, identity => `${draftScope}:${identity}`);
		}
		applyNewChatComposerLayout(input, 'reply');
		return input;
	}

	createSessionInput(container: HTMLElement, delegate: ChatInputDelegate, model: IChatWidgetModel & Partial<ChatCreationModel>, owner: DisposableStore): ChatInputPart {
		let creation: ChatInputArtifactPill | undefined;
		let submitted = false;
		const input = this.createInput(container, {
			...delegate,
			executeServerCommand: undefined,
			send: async (...args) => {
				submitted = true;
				update();
				try { await delegate.send(...args); }
				catch (error) {
					if (!model.items.length) submitted = false;
					update();
					throw error;
				}
			},
		}, () => '', {
			replyOnly: true,
			replySideChat: true,
			replySkills: true,
			attachMenuHost: { mode: 'chat', get artifactMenu() { return creation?.menu; } },
			renderCompactControls: hosts => creation = new ChatInputArtifactPill(hosts.contextKeyService, model),
			accessibilityHelp: () => `${getNativeChatAccessibilityHelp()}\n${getChatCreationHelp()}`,
			statusText: (state, _contexts, text) => !state.aiDisabled && model.untitledSessionId !== undefined && state.phase === 'loading' && !state.error ? '' : text,
		});
		const parent = input.element;
		applyNewChatComposerLayout(input, 'native');
		creation?.bind(input);
		const heading = h(parent.ownerDocument, 'h2', { className: 'ash-sessions-page-title ash-sessions-native-chat-welcome-heading' });
		const language = observableSignalFromEvent(this, onDidChangeLanguage);
		const greetingName = observeGreetingName(this.configuration);
		owner.add(autorun(reader => {
			language.read(reader);
			const name = greetingName.read(reader);
			heading.textContent = name ? localize('sessions.chat.welcomeNamed', 'What can we work on, {0}?', name)
				: localize('sessions.chat.welcome', 'What can we work on?');
		}));
		parent.prepend(heading);
		const tipContainer = h(parent.ownerDocument, 'div', { className: 'ash-sessions-native-chat-tip-slot' });
		parent.append(tipContainer);
		const tips = owner.add(this.instantiation.createInstance(ChatInputTipPresenter, {
			container: tipContainer,
			getSessionId: () => model.untitledSessionId,
			tipIds: ['attach-files'],
			isEligible: () => this.configuration.getValue<boolean>(ChatConfiguration.TipsEnabled) !== false
				&& !model.inputState.aiDisabled && !submitted && !model.items.length && !model.inputState.interaction
				&& (model.inputState.phase === 'ready' || (model.untitledSessionId !== undefined && model.inputState.phase === 'loading')),
			focusInput: () => input.focus(),
		}, input.noticeHost));
		owner.add(addDisposableListener(input.composerForm, 'focusin', event => {
			if (input.composerForm.contains(event.relatedTarget as Node | null)) return;
			const hint = this.accessibleViews.getOpenAriaHint(AccessibilityVerbositySettingId.Chat);
			if (hint) announceStatus(hint);
		}));
		this.bindDraft(input, model, identity => identity);
		const update = () => {
			const hasConversation = submitted || model.items.length > 0;
			setAriaAttribute(parent, 'busy', model.inputState.phase === 'loading');
			if (heading.hidden !== hasConversation) heading.hidden = hasConversation;
			tips.update();
		};
		owner.add(model.onDidChangeComposer(() => { submitted = false; }));
		// An append to an existing response cannot change the welcome state or tips.
		owner.add(chatInputStateChanges(model)(update));
		owner.add(this.configuration.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(ChatConfiguration.TipsEnabled)) tips.update();
		}));
		update();
		return input;
	}

	/** The surrounding conversation owns model selection, approvals and response controls. */
	createEmbedded(container: HTMLElement, placeholder: string, host: {
		readonly send: ChatInputDelegate['send'];
		onDidSend(): void;
		startVoice(): Promise<void>;
	}): ChatInputPart {
		const voice = this.instantiation.get(IVoiceInputModeService);
		const unavailable = (): never => { throw new Error('This action belongs to the conversation.'); };
		const input = this.createInput(container, {
			send: host.send, responseProgressInTranscript: true,
			voiceConversation: {
				get isAvailable() { return voice.voiceAvailable.get(); },
				isConnected: false, isActive: false, toggle: host.startVoice, interrupt: unavailable,
			},
			openModelSettings: () => this.instantiation.get(ICommandService).executeCommand('workbench.action.openManagement', 'dictation'),
			executeCommand: unavailable, interrupt: unavailable, selectModel: unavailable, selectReasoningEffort: unavailable,
			listAgents: unavailable, selectAgent: unavailable, resolveInteraction: unavailable,
		}, () => placeholder, {
			embedded: host, replyOnly: true, stageImages: true, inputLabel: placeholder, attachMenuHost: { mode: 'chat' },
		});
		applyNewChatComposerLayout(input, 'reply');
		input.render({
			phase: 'ready', queuedMessages: 0, canInterrupt: false, approvalMode: 'manual', models: [], isAutomaticModel: false,
			canSelectModel: false, canSelectAgent: false, slashCommands: [], skillSelectors: [],
		});
		return input;
	}

	private createInput(container: HTMLElement, delegate: ChatInputDelegate, placeholder: () => string,
		options: ChatComposerHostOptions): ChatInputPart {
		const composer = getNewChatComposerOptions(this.configuration, options.embedded ? 'compact-without-footer' : 'compact');
		return this.instantiation.createInstance(ChatInputPart, container, delegate, this.menus, this.contextViews, this.accessibleViews, this.notifications, {
			create: (editorOptions: ChatInputEditorOptions) => this.instantiation.createInstance(ChatInputEditor, {
				...composer.editor(editorOptions),
				get placeholder() { return placeholder(); },
				get ariaLabel() { return options.inputLabel ?? editorOptions.ariaLabel; },
			}),
		}, [], { ...options, ...composer.input, agentWindowControls: true });
	}

	private bindDraft(input: ChatInputPart, model: IChatWidgetModel, key: (identity: string) => string): void {
		input.bindDraftStorage(model, {
			pending: pendingChatDrafts(this.storage, key),
			read: identity => readNewChatDraftState(this.storage, key(identity)),
			write: (identity, draft) => writeNewChatDraftState(this.storage, draft, key(identity)),
			flush: () => this.storage.flush(),
		}, this.lifecycle.onWillShutdown);
	}
}
