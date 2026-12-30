import { localize2 } from '../../../../../../nls.js';
import type { Event } from '../../../../../../base/common/event.js';
import type { IChatWidgetModel } from '../chatWidget.js';
import type { IChatToolInvocation } from '../../../common/chatService/chatService.js';
import type { ChatSubmissionOptions, QueuedMessage, ChatContextUsage, TaskSlashCommandName } from '../../../../../services/chat/common/chatService.js';
import type { AgentInteractionDecision, ApprovalMode, ChatAgent, ModelCatalogEntry, SkillSelectorDefinition, SlashCommandDefinition, TurnInteraction } from '../../../../../services/chat/common/chatService.js';
import type { TurnChangeSetSummary } from '../../../../../../platform/agentHost/common/agentTurnChanges.js';
import type { SkillReference } from '../../../../../../platform/agentHost/common/appServerApi.js';
import type { ModelRef } from '../../../../../services/chat/common/chatService.js';
import type { ModelReasoningEffort } from '../../../../../services/chat/common/modelCatalog.js';
import type { ChatContextAttachment } from '../../../../../services/chat/common/chatContextService.js';

import type { ChatChangedFileTarget } from '../../../common/chat.js';
import type { ThreadChangesSummary } from '../../../../../../platform/agentHost/common/agentTurnChanges.js';

export const deepSearchTitle = localize2('chat.input.deepSearch', 'Deep search');

/** Transcript-only text appends leave the composer, its actions and their layout unchanged. */
export function chatInputStateChanges(model: Pick<IChatWidgetModel, 'onDidChange' | 'onDidChangePresentation'>): Event<void> {
	const changes = model.onDidChangePresentation;
	if (!changes) return model.onDidChange;
	return (listener, thisArgs, disposables) => changes(update => {
		if (!update) listener.call(thisArgs);
	}, undefined, disposables);
}

/** Line totals can be partial when the Git provider cannot read some workspace files. */
export type ChatChangesStatistics = TurnChangeSetSummary['statistics'] & { readonly partial?: boolean; };

export type ChatInputPhase = 'loading' | 'ready' | 'submitting' | 'error';

export interface ChatInputCommandInvocation {
	readonly commandId: string;
	readonly argumentsText: string;
}

export interface ChatInputServerCommandInvocation {
	readonly name: string;
	readonly argumentsText: string;
}

/** A conversation-owned draft includes locally staged files and their readiness to send. */
export interface IChatInputDraft {
	readonly text: string;
	readonly readOnly: boolean;
	readonly canAttachFiles: boolean;
	readonly files: readonly {
		readonly id: string;
		readonly name: string;
		readonly size?: number;
		readonly status: 'uploading' | 'ready' | 'failed';
		readonly error?: string;
	}[];
}

/** State required to render the input area for the selected Thread. */
export interface ChatInputState {
	readonly supportsDeepSearch?: boolean;
	readonly draft?: IChatInputDraft;
	readonly status?: string;
	readonly conversation?: { readonly sessionId: string; readonly threadId: string; };
	/** Host that will own an unsent conversation and resolve its context references. */
	readonly draftReferenceProviderId?: string;
	readonly followups?: { readonly responseId: string; readonly prompts: readonly string[]; };
	/** Generation changes on navigation, but stays stable when first send materializes a draft. */
	readonly draftIdentity?: { readonly id: string; readonly generation: number; };
	readonly queuedMessages: number;
	readonly pendingRequests?: readonly QueuedMessage[];
	readonly steerTurnId?: string;
	readonly persistent?: import('../../../common/model/chatPersistent.js').PersistentProgress;
	readonly phase: ChatInputPhase;
	/** Keeps the draft editable when history or the window's AI preference prevents sending. */
	readonly inputBlocked?: boolean;
	readonly aiDisabled?: boolean;
	readonly error?: string;
	readonly canInterrupt: boolean;
	readonly interruptKind?: 'reply';
	readonly approvalMode: ApprovalMode;
	readonly contextUsage?: ChatContextUsage;
	readonly changes?: ChatChangesStatistics;
	readonly changesRevision?: string;
	readonly changesRepositories?: ThreadChangesSummary['repositories'];
	readonly changesScope?: 'workspace' | 'conversation';
	readonly changesError?: string;
	readonly models: readonly ModelCatalogEntry[];
	readonly canSelectModel?: boolean;
	readonly modelsError?: string;
	readonly slashCommands: readonly SlashCommandDefinition[];
	readonly skillSelectors: readonly SkillSelectorDefinition[];
	/** Skill discovery can still be pending after model selection is ready. */
	readonly skillSelectorsLoading?: boolean;
	readonly selectedModel?: ModelRef;
	/** Catalog metadata for the current model, including one hidden from the picker list. */
	readonly selectedModelEntry?: ModelCatalogEntry;
	readonly selectedReasoningEffort?: ModelReasoningEffort;
	readonly selectedPreset?: string;
	readonly isAutomaticModel: boolean;
	/** Workspace roles offered by the IDE chooser. The default role is always available on a new chat. */
	readonly agentChoices?: readonly ChatAgent[];
	readonly selectedAgent?: ChatAgent;
	readonly selectedTaskCommand?: TaskSlashCommandName;
	readonly agentName?: string;
	readonly canSelectAgent: boolean;
	readonly interaction?: TurnInteraction;
	/** Readable pending identity, which may outlive the connection's actionable offer. */
	readonly pendingUserInputRequestId?: string;
	readonly toolInvocation?: IChatToolInvocation;
	readonly toolInvocations?: readonly IChatToolInvocation[];
}

export function hasChatAgentPicker(state: ChatInputState, policy: 'visible' | 'hidden'): boolean {
	if (policy === 'hidden' || state.aiDisabled) return false;
	if (state.agentChoices !== undefined) {
		return state.canSelectAgent;
	}
	return state.canSelectAgent || !!(state.selectedAgent?.name ?? state.agentName);
}

/** Operations that the input area may request from its owning Chat pane. */
export interface ChatInputDelegate {
	readonly supportsInlineFollowUps?: boolean;
	/** This host shows request progress in its transcript. */
	readonly responseProgressInTranscript?: boolean;
	readonly draft?: {
		setText(text: string): void;
		/** Completes when the files are added to the draft. Any remote upload continues independently. */
		attachFiles(files: readonly File[]): Promise<void>;
		/** Reads the original staged image from the current draft for local display. */
		readImage?(id: string): Promise<Blob | undefined>;
		retryFile(id: string): Promise<void>;
		removeFile(id: string): void;
	};
	readonly voiceConversation?: { readonly isAvailable: boolean; readonly isActive: boolean; readonly isConnecting?: boolean; readonly isConnected: boolean; readonly connectedPlaceholder?: string; toggle(): Promise<void>; interrupt(): Promise<void>; };
	/** Cancels preparation for this send without removing attachments from the draft. */
	getPendingSendSignal?(): AbortSignal | undefined;
	/** Carries the original composer lifetime through the host’s asynchronous context resolution. */
	send(text: string, skills?: readonly SkillReference[], contexts?: readonly ChatContextAttachment[], options?: ChatSubmissionOptions): Promise<void>;
	sendInBackground?(text: string, skills: readonly SkillReference[] | undefined, contexts: readonly ChatContextAttachment[], submissionSignal: AbortSignal): Promise<void>;
	/** Local actions can be registered or retired by the Workbench during this composer's lifetime. */
	isLocalSlashActionAvailable?(actionId: string): boolean;
	executeCommand(invocation: ChatInputCommandInvocation, signal?: AbortSignal): Promise<void>;
	/** Code supplies this capability; other hosts keep slash text literal and install no command UI. */
	executeServerCommand?(invocation: ChatInputServerCommandInvocation, submissionSignal?: AbortSignal): Promise<void>;
	interrupt(): Promise<void>;
	openChanges?(revision?: string, file?: ChatChangedFileTarget): Promise<void>;
	readWorkspaceChanges?(): Promise<ChatChangesStatistics | undefined>;
	selectModel(model: ModelRef): Promise<void>;
	selectPreset?(presetId: string): Promise<void>;
	selectReasoningEffort(effort: ModelReasoningEffort | undefined): Promise<void>;
	selectAutomaticModel?(): Promise<void>;
	listAgents(): Promise<readonly ChatAgent[]>;
	selectAgent(agent: ChatAgent | undefined, taskCommand?: TaskSlashCommandName): void;
	selectApprovalMode?(mode: ApprovalMode): Promise<void>;
	openModelSettings(category?: 'models' | 'dictation'): Promise<void>;
	resolveInteraction(response: AgentInteractionDecision, expectedRequestId?: string): Promise<void>;
}

export function canChangeChatContext(state: ChatInputState): boolean {
	return !state.aiDisabled && state.phase !== 'submitting';
}
