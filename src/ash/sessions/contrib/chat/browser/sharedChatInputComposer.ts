import { FOCUS_NEW_SESSION_WORKSPACE_PICKER_COMMAND_ID } from '../../../../workbench/contrib/sessions/common/sessionCommands.js';
import { IGitHubService } from '../../../../workbench/contrib/sessions/browser/github/githubService.js';
import { attachSessionGitHubReference } from './sessionChatInputToolbar.js';
import { AGENT_SESSIONS_SCOPED_INPUT_HISTORY_SETTING } from './sessionsChatHistory.js';
import { observeSessionsChatInputExpanded } from '../../../common/configuration.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { addDisposableListener } from '../../../../base/browser/dom.js';
import { localize } from '../../../../nls.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IContextMenuService, IContextViewService } from '../../../../platform/contextview/browser/contextView.js';
import { IAccessibleViewService } from '../../../../platform/accessibility/browser/accessibleView.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import type { ChatWidgetModel } from '../../../browser/chatWidgetModel.js';
import type { ChatInputDelegate } from '../../../../workbench/contrib/chat/browser/widget/input/chatInput.js';
import { ChatInputPart, type ChatInputPartOptions } from '../../../../workbench/contrib/chat/browser/widget/input/chatInputPart.js';
import type { IChatInputEditorProvider } from '../../../../workbench/contrib/chat/browser/widget/input/chatInputEditorRegistry.js';
import { ChatInputEditor } from '../../../../workbench/contrib/chat/browser/widget/input/chatInputEditor.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { SESSIONS_CHAT_INPUT_EXPANDED_LINES, SESSIONS_CHAT_INPUT_HEIGHT } from '../../../browser/chatPresentation.js';
import { approvalModeDefinition, approvalModeDefinitions } from '../../../../platform/agentHost/common/approvalModes.js';
import { getSessionsChatAccessibilityHelp } from './sessionsChatAccessibilityHelp.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ILifecycleService } from '../../../../workbench/services/lifecycle/common/lifecycle.js';
import { pendingChatDrafts, readNewChatDraftState, writeNewChatDraftState } from '../../../../workbench/contrib/sessions/common/newChatDraftState.js';
import { status as announceStatus } from '../../../../base/browser/ui/aria/aria.js';
import { AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { createUuid } from '../../../../base/common/uuid.js';
import { EditorOption } from '../../../../editor/common/config/editorOptions.js';
import { ILanguageFeaturesService } from '../../../../editor/common/services/languageFeatures.js';
import { LanguageCompletionItemKind } from '../../../../editor/common/languages.js';
import { Range } from '../../../../editor/common/core/range.js';
import { CHAT_INPUT_LANGUAGE_ID } from '../../../../workbench/contrib/chat/browser/widget/input/editor/chatInputCompletions.js';
import { computeCompletionRanges, getCompletionRangeWord } from '../../../../workbench/contrib/chat/browser/widget/input/editor/chatInputCompletionUtils.js';
import { agentBotHandle, qualifiedAgentBotHandle } from '../../../../workbench/contrib/sessions/common/agentBot.js';

export type SessionChatInputOptions = Pick<ChatInputPartOptions, 'inputLabel' | 'replyOnly' | 'layout'> & Pick<NonNullable<ChatInputPartOptions['attachMenuHost']>, 'additionalActions'> & {
	readonly draftScope?: string;
	/** A pending draft for the same recipient, composed before a thread was selected. */
	readonly initialUntitledId?: string;
};

/** Composes Sessions policy around the input owned by the Chat widget. */
export class SharedChatInputComposer extends Disposable {
	readonly input: ChatInputPart;
	readonly saveState: () => Promise<void>;

	constructor(
		container: HTMLElement,
		delegate: ChatInputDelegate,
		model: ChatWidgetModel,
		options: (SessionChatInputOptions & { readonly openWorkspacePicker?: () => void; }) | undefined,
		@IContextMenuService contextMenus: IContextMenuService,
		@IContextViewService contextViews: IContextViewService,
		@IAccessibleViewService accessibleViews: IAccessibleViewService,
		@INotificationService notifications: INotificationService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IStorageService storage: IStorageService,
		@ILifecycleService lifecycle: ILifecycleService,
		@IQuickInputService quickInput: IQuickInputService,
		@IConfigurationService configuration: IConfigurationService,
		@ICommandService commands: ICommandService,
		@IGitHubService github: IGitHubService,
		@ILanguageFeaturesService languageFeatures: ILanguageFeaturesService,
	) {
		super();
		const { inputLabel, replyOnly, openWorkspacePicker, layout = 'compact' } = options ?? {};
		const hasFooter = layout === 'compact';
		const permissionPicker: ChatInputPartOptions['primaryPermissionPicker'] = replyOnly ? undefined : {
			action: {
				id: 'sessions.chat.permissions',
				get label() {
					const definition = approvalModeDefinition(model.inputState.approvalMode);
					return localize(definition.label.key, definition.label.text);
				},
				get tooltip() { return localize('sessions.chat.permission.label', 'Permissions: {0}', this.label); },
				get enabled() { return !model.inputState.aiDisabled && model.inputState.phase !== 'submitting'; },
				run: () => this.input.openPermissionPicker(),
			},
			onDidChange: model.onDidChange,
			actionProvider: {
				getActions: () => approvalModeDefinitions.map(definition => ({
					id: definition.id,
					label: localize(definition.label.key, definition.label.text),
					tooltip: localize(definition.description.key, definition.description.text),
					enabled: true,
					checked: definition.id === model.inputState.approvalMode,
					run: () => commands.executeCommand(`sessions.chat.permission.${definition.id}`, model),
				})),
			},
		};
		const input = this.input = instantiationService.createInstance(ChatInputPart, container, delegate, contextMenus, contextViews, accessibleViews, notifications, {
			create: options => {
				const editor = instantiationService.createInstance(ChatInputEditor, {
					...options,
					get placeholder() { return inputLabel ?? localize('sessions.chat.inputPlaceholder', 'Describe a task or ask a question'); },
					tabFocusMode: true,
					height: options.height ?? SESSIONS_CHAT_INPUT_HEIGHT,
					expandedMinLines: hasFooter ? SESSIONS_CHAT_INPUT_EXPANDED_LINES : undefined,
				});
				this.registerAgentBotCompletions(editor, model, languageFeatures);
				return editor;
			},
		} satisfies Pick<IChatInputEditorProvider, 'create'>, [], {
			layout,
			alwaysExpanded: hasFooter ? observeSessionsChatInputExpanded(configuration) : undefined,
			modelPickerPosition: hasFooter ? 'inline' : 'leading',
			configureModelInMenu: true,
			chatModelSlider: true,
			renderSecondaryToolbar: false,
			draftStorage: 'host',
			stageImages: true,
			contextUsageInFooter: hasFooter,
			agentPicker: 'hidden',
			inputLabel,
			replyOnly,
			accessibilityHelp: () => getSessionsChatAccessibilityHelp({ hasContextUsageMeter: hasFooter }),
			statusText: (state, contexts, status) => {
				// The host exposes catalog loading through aria-busy. Keep actionable draft status visible.
				if (!state.aiDisabled && model.untitledSessionId !== undefined && state.phase === 'loading' && !state.error && state.status === undefined) {
					return '';
				}
				if (!status && state.phase === 'ready' && !state.inputBlocked && model.threadId
					&& contexts.some(context => context.kind === 'transcriptContext' && context.id === 'initial-pr:' + model.threadId)) {
					return localize({ bundle: 'ash.sessions', key: 'sessions.github.pullRequestDraftReady' }, 'The pull request worktree is ready. Its snapshot is attached to your first message.');
				}
				if (!status && !state.aiDisabled && state.selectedAgent) {
					return localize('sessions.chat.selectedAgent', 'Agent: {0}', state.selectedAgent.name);
				}
				return status;
			},
			attachGitHubReference: (kind, signal) => attachSessionGitHubReference(kind, model, github, quickInput, signal),
			attachMenuHost: {
				additionalActions: options?.additionalActions,
				getWorkspaceAction: () => openWorkspacePicker && model.untitledSessionId && !model.isNestedDraft
					&& !model.inputState.aiDisabled && model.inputState.phase !== 'submitting' ? {
					id: FOCUS_NEW_SESSION_WORKSPACE_PICKER_COMMAND_ID,
					label: localize({ bundle: 'ash.sessions', key: 'sessions.project.choose' }, 'Choose project'),
					tooltip: '', icon: Lxicon.folder, enabled: true,
					run: openWorkspacePicker,
				} : undefined,
			},
			primaryPermissionPicker: permissionPicker,
		} satisfies ChatInputPartOptions);
		const form = input.composerForm;
		this._register(addDisposableListener(form, 'focusin', event => {
			if (form.contains(event.relatedTarget as Node | null)) return;
			const hint = accessibleViews.getOpenAriaHint(AccessibilityVerbositySettingId.Chat);
			if (hint) announceStatus(hint);
		}));
		const updateHistoryScope = () => input.setHistoryScope(configuration.getValue<boolean>(AGENT_SESSIONS_SCOPED_INPUT_HISTORY_SETTING) === false
			? undefined : JSON.stringify(model.sessionId ? ['sessions', model.sessionId] : ['sessions-draft', model.untitledSessionId]));
		updateHistoryScope();
		this._register(model.onDidChange(updateHistoryScope));
		this._register(configuration.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(AGENT_SESSIONS_SCOPED_INPUT_HISTORY_SETTING)) updateHistoryScope();
		}));
		// A specialized conversation can share a thread while composing a different kind of request.
		const draftKey = (identity: string) => options?.draftScope ? JSON.stringify([options.draftScope, identity]) : identity;
		this.saveState = input.bindDraftStorage(model, {
			pending: pendingChatDrafts(storage, draftKey),
			read: identity => {
				const destination = draftKey(identity);
				const existing = readNewChatDraftState(storage, destination);
				if (existing || !options?.initialUntitledId || identity !== model.threadId) return existing;
				const source = draftKey('untitled:' + options.initialUntitledId);
				const pending = readNewChatDraftState(storage, source);
				if (pending) {
					writeNewChatDraftState(storage, pending, destination);
					writeNewChatDraftState(storage, undefined, source);
				}
				return pending;
			},
			write: (identity, draft) => writeNewChatDraftState(storage, draft, draftKey(identity)),
			flush: () => storage.flush(),
		}, lifecycle.onWillShutdown);
	}

	private registerAgentBotCompletions(editor: ChatInputEditor, model: ChatWidgetModel, languageFeatures: ILanguageFeaturesService): void {
		const text = editor.getModel();
		if (!text) return;
		this._register(languageFeatures.completionProvider.register({
			id: `ash.chat.agents.${createUuid()}`, languageIds: [CHAT_INPUT_LANGUAGE_ID], triggerCharacters: ['@'],
			provideCompletions: async (request, signal) => {
				const isCurrent = () => !signal.aborted && !this.isDisposed && !text.isDisposed()
					&& request.resource?.toString() === text.uri.toString() && request.snapshot.version === text.getVersionId()
					&& !editor.codeEditor.getOption(EditorOption.readOnly);
				if (!isCurrent() || request.position.lineNumber !== 1) return undefined;
				const ranges = computeCompletionRanges(text, request.position, /@[^\s@]*/u, true);
				const token = ranges && getCompletionRangeWord(ranges);
				if (!ranges || !token || text.getValueInRange(new Range(1, 1, 1, ranges.replace.startColumn)).trim()) return undefined;
				const generation = model.composerGeneration;
				const bots = await model.listAgentBots();
				if (!isCurrent() || generation !== model.composerGeneration) return undefined;
				const handles = bots.map(agentBotHandle);
				const counts = new Map<string, number>();
				for (const handle of handles) {
					const key = handle.toLowerCase();
					counts.set(key, (counts.get(key) ?? 0) + 1);
				}
				return {
					isIncomplete: true, items: bots.flatMap((bot, index) => {
						const handle = handles[index]!;
						if (!`@${handle}`.toLowerCase().startsWith(token.toLowerCase())) return [];
						const qualified = qualifiedAgentBotHandle(bot);
						const mention = counts.get(handle.toLowerCase()) === 1 ? `@${handle}` : `@${qualified}`;
						return [{
							id: qualified, label: `@${handle}`,
							insertText: `${mention} `, range: ranges.replace, filterText: `@${handle}`,
							detail: bot.kind === 'member' ? bot.projectName : bot.description,
							kind: LanguageCompletionItemKind.Reference, group: { order: -1, label: localize('sessions.projectBots.completions', 'Agents') }
						}];
					})
				};
			},
		}));
	}
}
