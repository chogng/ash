import type { ChatInputPart } from '../../../../workbench/contrib/chat/browser/widget/input/chatInputPart.js';
import { ArtifactAssetComposer } from './artifactAssetComposer.js';
import { IArtifactAssetContextService } from '../../assets/browser/artifactAssetContextService.js';
import { assetDocumentId, IAssetLibraryService } from '../../assets/browser/assetLibraryService.js';
import type { IChatToolGroup } from '../../../../workbench/contrib/chat/common/model/chatViewModel.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { OPEN_CREATED_ARTIFACT_COMMAND_ID } from '../../../common/sessionCommands.js';
import { artifactBindingKey, getThreadArtifactBindings } from '../../../../workbench/contrib/sessions/common/artifactSessionBinding.js';
import { getArtifactIcon, getArtifactTitle } from '../../../../workbench/contrib/sessions/browser/artifact/artifactKindPresentation.js';
import type { ChatInputState } from '../../../../workbench/contrib/chat/browser/widget/input/chatInput.js';
import type { SkillReference } from '../../../../platform/agentHost/common/appServerApi.js';
import { IAgentExecutionSettingsService } from '../../../../platform/agentHost/common/agentExecutionSettingsService.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import type { ModelRef, ModelReasoningEffort } from '../../../../platform/models/common/agentModels.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import type { ResolvedChatContext } from '../../../../workbench/services/chat/common/chatContextService.js';
import { ChatRequestQueueKind, IChatService, type ChatSubmissionOptions } from '../../../../workbench/services/chat/common/chatService.js';
import { ILanguageModelsService } from '../../../../workbench/contrib/chat/common/languageModels.js';
import { IPromptsService } from '../../../../workbench/contrib/chat/common/promptSyntax/service/promptsService.js';
import { modelRefIdentity } from '../../../../workbench/services/chat/common/modelCatalog.js';
import { ChatWidgetModel, type ChatWidgetSelection } from '../../../../workbench/contrib/sessions/browser/chat/chatWidgetModel.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import type { ISessionComposerState } from '../../../../workbench/services/sessions/common/session.js';
import { INativeChatModelPreferencesService } from './nativeChatModelPreferencesService.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IDocumentControlService } from '../../documentControl/browser/documentControlService.js';

/** Ash Chat's conversation policy for the Session pane, reply editor and projects. */
export class AshChatModel extends ChatWidgetModel {
	// The Session pane can show a Code thread without modifying its remembered Code choices.
	private sessionDraftModel: ModelRef | null | undefined;
	private sessionDraftEffort: ModelReasoningEffort | undefined;
	private preferredDraftModel: ModelRef | undefined;

	protected override get useCodeModelDefaults(): boolean { return false; }
	protected override get initializeInConstructor(): boolean { return false; }
	protected override get supportsConversationChangeReview(): boolean { return false; }
	readonly bindArtifactInput?: (input: ChatInputPart) => ArtifactAssetComposer | undefined;

	protected override get supportsChatCreation(): boolean { return true; }
	override get commandInterpretation(): 'literal' { return 'literal'; }
	protected override get isCodeConversation(): boolean { return false; }
	protected override get useSkillSelectors(): boolean { return this.presentation === 'session'; }
	protected override get catalogsFollowSelection(): boolean { return this.presentation === 'session'; }
	protected override get snapshotHistory() { return this.presentation === 'session' ? undefined : super.snapshotHistory; }
	protected override get submissionApprovalMode() { return this.presentation === 'session' ? this.inputState.approvalMode : super.submissionApprovalMode; }
	override get isAutomaticModel(): boolean { return this.presentation === 'session' && super.isAutomaticModel; }

	constructor(
		selection: ChatWidgetSelection,
		private readonly presentation: 'session' | 'compact',
		@ISessionsManagementService management: ISessionsManagementService,
		@IChatService chat: IChatService,
		@IPromptsService prompts: IPromptsService,
		@ILanguageModelsService models: ILanguageModelsService,
		@IAgentExecutionSettingsService execution: IAgentExecutionSettingsService,
		@IConfigurationService configuration: IConfigurationService,
		@IStorageService private readonly artifactStorage: IStorageService,
		@ICommandService commands: ICommandService,
		@IContextKeyService contexts: IContextKeyService | undefined,
		@INativeChatModelPreferencesService private readonly preferences: INativeChatModelPreferencesService | undefined,
		@IInstantiationService services?: IInstantiationService,
	) {
		super(chat, { selection }, management, prompts, models, execution, configuration, artifactStorage, commands, presentation === 'compact' ? contexts : undefined, services);
		if (services) {
			this.bindArtifactInput = input => services.getOptional(IAssetLibraryService) && services.createInstance(ArtifactAssetComposer, input, this);
			this.prepareArtifactAssets = (sessionId, threadId, kind, text, assetIds, signal, binding) => services.getOptional(IArtifactAssetContextService)?.prepare({
				sessionId, threadId, kind, bindingId: binding?.bindingId, documentId: binding && assetDocumentId(binding.resource),
			}, text, signal, assetIds);
			this.prepareLocalChat = (sessionId, threadId) => services.getOptional(IDocumentControlService)?.prepareChat(sessionId, threadId);
		}
		this._register(artifactStorage.onDidChangeValue(event => {
			const thread = this.thread;
			if (thread && event.key === artifactBindingKey(thread.sessionId, thread.threadId)) this.notifyPresentationChanged();
		}));
		if (preferences) this._register(preferences.onDidChangeModels(() => {
			this.applyDefaultNewChatModel();
			this.notifyPresentationChanged();
		}));
		void this.initialize();
	}

	protected override createdArtifactCard(turnId: string): IChatToolGroup['card'] {
		const thread = this.thread;
		if (!thread) return undefined;
		const { sessionId, threadId } = thread;
		const binding = getThreadArtifactBindings(this.artifactStorage, sessionId, threadId).find(item => item.creation?.turnId === turnId);
		if (!binding?.creation) return undefined;
		return {
			title: binding.creation.title, detail: getArtifactTitle(binding.kind), icon: getArtifactIcon(binding.kind),
			command: OPEN_CREATED_ARTIFACT_COMMAND_ID, args: [sessionId, threadId, binding.creation.id],
			toolbar: Menus.ChatArtifactCardToolbar,
		};
	}

	override get inputState(): ChatInputState {
		const state = super.inputState;
		if (this.presentation === 'session') return state;
		return {
			...state, canSelectModel: state.phase !== 'submitting', canSelectAgent: false, slashCommands: [], skillSelectors: [],
			inputBlocked: state.inputBlocked || !state.selectedModel || !state.models.some(entry => modelRefIdentity(entry.model) === modelRefIdentity(state.selectedModel!)),
		};
	}

	protected override readDraftModel(draft: ISessionComposerState) {
		if (this.presentation === 'session') {
			if (this.sessionDraftModel !== undefined) return { model: this.sessionDraftModel, effort: this.sessionDraftEffort };
			return { model: this.preferredDraftModel ?? null, effort: this.rememberedEffort(this.preferredDraftModel) };
		}
		const selected = super.readDraftModel(draft);
		const model = selected.model ?? (draft.modelSelectionKind === 'manual' ? null : this.preferredDraftModel ?? null);
		const effort = draft.reasoningEffortSelection === undefined ? selected.effort ?? this.rememberedEffort(model) : selected.effort;
		return { model, effort };
	}

	protected override applyDefaultNewChatModel(): void {
		this.preferredDraftModel = this.preferences?.getDefaultNewChatModel(this.models);
	}

	protected override selectDraftModel(draft: ISessionComposerState, model: ModelRef | undefined, effort: ModelReasoningEffort | undefined): void {
		if (this.presentation === 'session') {
			this.sessionDraftModel = model ?? null;
			this.sessionDraftEffort = effort;
		} else super.selectDraftModel(draft, model, effort);
	}

	protected override selectDraftEffort(draft: ISessionComposerState, effort: ModelReasoningEffort | undefined): void {
		if (this.presentation === 'session') {
			this.sessionDraftModel = this.selectedModel ?? null;
			this.sessionDraftEffort = effort;
			this.notifyPresentationChanged();
		} else super.selectDraftEffort(draft, effort);
	}

	override async selectModel(model: ModelRef): Promise<void> {
		const generation = this.composerGeneration;
		await super.selectModel(model);
		if (this.isDisposed || generation !== this.composerGeneration) return;
		if (this.presentation === 'session' || this.untitledSessionId) this.preferences?.rememberSelectedModel(model);
	}

	override async selectAutomaticModel(): Promise<void> {
		await super.selectAutomaticModel();
		if (!this.isDisposed && this.presentation === 'session') this.preferences?.rememberSelectedModel(undefined);
	}

	get queueRepliesByDefault(): boolean {
		const preference = this.artifactStorage.get('chat.replyDefaultAction', StorageScope.PROFILE);
		return preference === undefined ? this.presentation === 'compact' : preference === 'queue';
	}

	set queueRepliesByDefault(value: boolean) {
		this.artifactStorage.store('chat.replyDefaultAction', value ? 'queue' : 'steer', StorageScope.PROFILE, StorageTarget.USER);
	}

	override send(text: string, skills?: readonly SkillReference[], contexts?: readonly ResolvedChatContext[], options?: ChatSubmissionOptions): Promise<void> {
		if (!this.queueRepliesByDefault) return super.send(text, skills, contexts, options);
		return super.send(text, skills, contexts, {
			...options, queue: options?.queue ?? ChatRequestQueueKind.Queued,
		});
	}
}
