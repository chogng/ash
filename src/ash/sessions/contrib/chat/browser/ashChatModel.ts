import type { ChatInputPart } from '../../../../workbench/contrib/chat/browser/widget/input/chatInputPart.js';
import { DisposableStore, MutableDisposable, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { Range } from '../../../../editor/common/core/range.js';
import { getArtifactStarter, type ArtifactStarter } from '../../artifact/browser/artifactSessionEntry.js';
import { managedArtifactResource } from '../../artifact/common/artifactStorage.js';
import { IUserDataProfileService } from '../../../../workbench/services/userDataProfile/common/userDataProfile.js';
import { ArtifactAssetComposer } from './artifactAssetComposer.js';
import { DesignSystemComposer, designSystemTarget } from './designSystemComposer.js';
import { IDesignSystemContextService } from '../../canvasEditor/browser/designSystemContext.js';
import { ICanvasWorkingCopyService } from '../../canvasEditor/browser/canvasWorkingCopyService.js';
import { artifactUnavailable } from '../../artifact/common/artifactDraftService.js';
import { IArtifactAssetContextService } from '../../assets/browser/artifactAssetContextService.js';
import { assetDocumentId, IAssetLibraryService } from '../../assets/browser/assetLibraryService.js';
import type { IChatToolGroup } from '../../../../workbench/contrib/chat/common/model/chatViewModel.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { OPEN_CREATED_ARTIFACT_COMMAND_ID } from '../../../common/sessionCommands.js';
import { artifactBindingKey, getThreadArtifactBindings } from '../../../../workbench/contrib/sessions/common/artifactSessionBinding.js';
import { getArtifactIcon, getArtifactTitle } from '../../../../workbench/contrib/sessions/browser/artifact/artifactKindPresentation.js';
import { chatInputStateChanges, type ChatInputState } from '../../../../workbench/contrib/chat/browser/widget/input/chatInput.js';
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
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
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
	readonly bindArtifactInput?: (input: ChatInputPart) => IDisposable;
	private starter: ArtifactStarter | undefined;

	protected override get supportsChatCreation(): boolean { return true; }
	protected override get supportsDeepSearch(): boolean {
		const selection = this.selectedSession;
		if (selection.kind === 'untitled' && selection.session.mode === 'code') return false;
		const provider = selection.kind === 'session' ? selection.active.session.providerId : selection.session.providerId;
		return !provider || provider === LOCAL_AGENT_HOST_PROVIDER_ID;
	}
	override get commandInterpretation(): 'literal' { return 'literal'; }
	protected override get isCodeConversation(): boolean { return false; }
	protected override get useSkillSelectors(): boolean { return this.presentation === 'session'; }
	protected override get catalogsFollowSelection(): boolean { return this.presentation === 'session'; }
	protected override get snapshotHistory() { return this.presentation === 'session' ? undefined : super.snapshotHistory; }
	// Profile turns default to Manual when the client omits the mode. Both Chat
	// presentations must submit the choice resolved by their own composer.
	protected override get submissionApprovalMode() { return this.inputState.approvalMode; }
	override get isAutomaticModel(): boolean { return this.presentation === 'session' && super.isAutomaticModel; }

	constructor(
		selection: ChatWidgetSelection,
		presentation: 'session' | 'compact',
		draftSessions: ISessionsManagementService,
		chat: IChatService,
		prompts: IPromptsService,
		models: ILanguageModelsService,
		execution: IAgentExecutionSettingsService,
		configuration: IConfigurationService,
		artifactStorage: IStorageService,
		commands: ICommandService,
		contexts: IContextKeyService | undefined,
		preferences: INativeChatModelPreferencesService | undefined,
		ashServices?: IInstantiationService,
	);
	constructor(
		selection: ChatWidgetSelection,
		presentation: 'session' | 'compact',
		draftSessions: ISessionsManagementService,
		chat: IChatService,
		prompts: IPromptsService,
		models: ILanguageModelsService,
		execution: IAgentExecutionSettingsService,
		configuration: IConfigurationService,
		artifactStorage: IStorageService,
		commands: ICommandService,
		contexts: IContextKeyService,
		preferences: INativeChatModelPreferencesService,
		ashServices: IInstantiationService,
	);
	constructor(
		selection: ChatWidgetSelection,
		private readonly presentation: 'session' | 'compact',
		@ISessionsManagementService private readonly draftSessions: ISessionsManagementService,
		@IChatService chat: IChatService,
		@IPromptsService prompts: IPromptsService,
		@ILanguageModelsService models: ILanguageModelsService,
		@IAgentExecutionSettingsService execution: IAgentExecutionSettingsService,
		@IConfigurationService configuration: IConfigurationService,
		@IStorageService private readonly artifactStorage: IStorageService,
		@ICommandService commands: ICommandService,
		@IContextKeyService contexts: IContextKeyService | undefined,
		@INativeChatModelPreferencesService private readonly preferences: INativeChatModelPreferencesService | undefined,
		@IInstantiationService private readonly ashServices?: IInstantiationService,
	) {
		super({ selection }, chat, draftSessions, prompts, models, execution, configuration, artifactStorage, commands, presentation === 'compact' ? contexts : undefined, ashServices);
		const services = ashServices;
		if (services) {
			this.bindArtifactInput = input => this.bindArtifactComposer(input, services);
			this.captureDesignSystems = () => {
				const target = designSystemTarget(this);
				return target && services.getOptional(IDesignSystemContextService)?.capture(target);
			};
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
			resource: binding.resource.toString(), title: binding.creation.title, detail: getArtifactTitle(binding.kind), icon: getArtifactIcon(binding.kind),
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

	get hasLocalArtifact(): boolean {
		const selection = this.selectedSession;
		return !!this.starter?.resource || selection.kind === 'untitled' && !!selection.session.creationDocumentId;
	}

	async openDraftStarter(): Promise<void> {
		await this.starter?.openPreview?.();
	}

	get createArtifactOptions() {
		const services = this.ashServices;
		if (!services || !designSystemTarget(this) || !services.getOptional(IDesignSystemContextService)) return undefined;
		return (id: string, input: () => ChatInputPart | undefined) => services.createInstance(DesignSystemComposer, id, this, input);
	}

	private bindArtifactComposer(input: ChatInputPart, services: IInstantiationService): IDisposable {
		const resources = new DisposableStore();
		if (services.getOptional(IAssetLibraryService)) resources.add(services.createInstance(ArtifactAssetComposer, this, input));
		const starter = resources.add(new MutableDisposable<IDisposable>());
		let identity: string | undefined;
		const update = () => {
			const kind = this.creationKind;
			const key = kind && !this.items.length ? this.composerGeneration + ':' + kind : undefined;
			if (identity === key) return;
			identity = key;
			starter.clear();
			if (key) starter.value = this.createDraftStarter(input, services);
		};
		resources.add(chatInputStateChanges(this)(update));
		// A retained composer announces navigation before installing its new selection.
		// Release the old starter now and build the next one from the new input state.
		resources.add(this.onDidChangeComposer(() => {
			identity = undefined;
			starter.clear();
		}));
		update();
		return resources;
	}

	private createDraftStarter(input: ChatInputPart, services: IInstantiationService): IDisposable | undefined {
		const kind = this.creationKind;
		const create = kind && getArtifactStarter(kind);
		if (!create) return undefined;
		const generation = this.composerGeneration;
		const draftId = this.untitledSessionId;
		const starter = this.starter = create(input.element.ownerDocument, services, (prefix, choices) => {
			const editor = input.inputEditor;
			const model = editor?.getModel();
			if (!editor || !model || generation !== this.composerGeneration || this.creationKind !== kind || input.isSubmitting) return;
			// Replace only the lead-in. The suffix may contain inline attachments or asset references.
			const draft = model.getValue();
			const trimmed = draft.trimStart();
			const previous = choices.find(value => trimmed === value || trimmed.startsWith(value + ' '));
			// Only clear an untouched template lead-in when opening the local film.
			if (!prefix && (!previous || trimmed.trimEnd() !== previous)) return;
			const offset = draft.length - (previous ? trimmed.slice(previous.length).trimStart() : trimmed).length;
			const range = Range.fromPositions(model.getPositionAt(0), model.getPositionAt(offset));
			editor.pushUndoStop();
			editor.executeEdits('artifactStarter', [{ range, text: prefix ? prefix + ' ' : '' }]);
			editor.pushUndoStop();
			editor.setPosition(model.getPositionAt(model.getValueLength()));
			input.focus();
		}, draftId ? {
			documentId: this.draftSessions.untitledSessions.find(draft => draft.untitledSessionId === draftId)?.creationDocumentId,
			rememberDocument: id => {
				if (this.composerGeneration === generation && this.untitledSessionId === draftId) {
					this.draftSessions.setUntitledSessionCreationDocument(draftId, kind, id);
				}
			},
		} : undefined);
		input.element.classList.add('ash-artifact-starter-active');
		input.element.prepend(starter.element);
		return toDisposable(() => {
			input.element.classList.remove('ash-artifact-starter-active');
			if (this.starter === starter) this.starter = undefined;
			starter.dispose();
		});
	}

	protected override captureArtifactDraft(): Pick<ArtifactStarter, 'instruction' | 'resource' | 'ready'> | undefined {
		if (this.starter) return { instruction: this.starter.instruction, resource: this.starter.resource, ready: this.starter.ready };
		const selection = this.selectedSession;
		if (selection.kind !== 'untitled') return undefined;
		const { creationKind, creationDocumentId: id } = selection.session;
		if (!creationKind || !id) return undefined;

		const canvases = (creationKind === 'design' || creationKind === 'slides') && this.ashServices?.getOptional(ICanvasWorkingCopyService);
		if (canvases) {
			const canvas = canvases.artifacts.get().get(id);
			if (canvas?.kind === creationKind) return { instruction: '', resource: canvas.resource };
			return {
				instruction: '', ready: canvases.resolveArtifact(id).then(restored => {
					if (restored?.kind !== creationKind) throw artifactUnavailable();
				})
			};
		}
		const profile = this.ashServices?.getOptional(IUserDataProfileService)?.currentProfile.location;
		return { instruction: '', resource: managedArtifactResource(creationKind, id, profile) };
	}

	override send(text: string, skills?: readonly SkillReference[], contexts?: readonly ResolvedChatContext[], options?: ChatSubmissionOptions): Promise<void> {
		if (!this.queueRepliesByDefault || this.inputState.persistent?.kind === 'sleeping') return super.send(text, skills, contexts, options);
		return super.send(text, skills, contexts, {
			...options, queue: options?.queue ?? ChatRequestQueueKind.Queued,
		});
	}
}
