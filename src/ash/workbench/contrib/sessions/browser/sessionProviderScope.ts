import type { IAgentConnection, IAgentThreadService } from '../../../../platform/agentHost/common/agentService.js';
import type { IAgentExecutionSettingsService } from '../../../../platform/agentHost/common/agentExecutionSettingsService.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import type { InstantiationService } from '../../../../platform/instantiation/common/instantiationService.js';
import type { IChatService } from '../../../services/chat/common/chatService.js';
import type { ILanguageModelsService } from '../../chat/common/languageModels.js';
import type { IPromptsService } from '../../chat/common/promptSyntax/service/promptsService.js';
import type { ILanguageModelToolsService } from '../../chat/common/tools/languageModelToolsService.js';

export interface ISessionProviderServices {
	readonly _serviceBrand: undefined;
	readonly chat: IChatService;
	readonly models: ILanguageModelsService;
	readonly prompts: IPromptsService;
	readonly execution: IAgentExecutionSettingsService;
	readonly host: IAgentConnection;
	readonly tools: ILanguageModelToolsService;
}

export const ISessionPrimaryProviderServices = createServiceIdentifier<ISessionProviderServices>('sessionPrimaryProviderServices');

export interface ISessionProviderScope {
	readonly providerId: string;
	readonly services: ISessionProviderServices;
	readonly thread: IAgentThreadService;
	identity(value: string): string;
	backendIdentity(value: string): string;
	assertCurrent(): void;
}

export interface ISessionProviderScopeService {
	readonly _serviceBrand: undefined;
	readonly onDidChange: import('../../../../base/common/event.js').Event<void>;
	readonly onDidChangeScopes: import('../../../../base/common/event.js').Event<void>;
	getScopes(): readonly ISessionProviderScope[];
	createScope(sessionId?: string, providerId?: string): InstantiationService;
	getScope(sessionId?: string): ISessionProviderScope;
	getProviderScope(providerId: string): ISessionProviderScope;
}
export const ISessionProviderScopeService = createServiceIdentifier<ISessionProviderScopeService>('sessionProviderScopeService');
