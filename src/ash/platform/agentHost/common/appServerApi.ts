import { createServiceIdentifier } from '../../instantiation/common/instantiation.js';
import type { AppHostOperation, AppHostRequestParams, ServerNotification, SlashCommandDefinition } from '../../../../../.build/protocol/typescript/index.js';
import type { ExtensionReleaseMetadata } from '../../extensionManagement/common/extensionManagementService.js';
import type { Event } from '../../../base/common/event.js';
import type { DisposableHandle } from '../../ipc/common/ipc.js';
import type { OperatingSystem } from '../../../base/common/platform.js';

export type { ArtifactCanvasEdit, ArtifactDataEdit, ArtifactDataFilter, ArtifactDataQuery, ArtifactDataWidget, ArtifactDocumentEdit, ArtifactHostResult, ArtifactInitialContent, ArtifactSheetEdit, ArtifactSheetPage, ArtifactSheetRead } from '../../../../../.build/protocol/typescript/index.js';

export type DesignSystemOperation = Extract<AppHostOperation, { type: 'listDesignSystems' | 'draftDesignSystem'; }>;
export type ArtifactHostOperation = Extract<AppHostOperation, { type: 'createArtifact' | 'readBoundArtifact' | 'readBoundData' | 'editBoundData' | 'editBoundDocument' | 'editBoundSheet' | 'editBoundCanvas'; }>;
export type CreateArtifactOperation = Extract<ArtifactHostOperation, { type: 'createArtifact'; }>;

export type ArtifactCaller = Pick<AppHostRequestParams, 'sessionId' | 'threadId' | 'turnId'> & {
	readonly artifact: Exclude<AppHostRequestParams['artifact'], { type: 'external'; } | undefined>;
};

export type AppServerConnectionState = 'stopped' | 'starting' | 'initializing' | 'ready' | 'stopping' | 'crashed' | 'restarting';

/** Recovery scheduling belongs to the connection owner, independently of protocol state. */
export interface IAppServerConnectionRecovery {
	readonly status: 'idle' | 'recovering' | 'failed' | 'suspended' | 'unavailable';
	/** Identifies the part of recovery that needs attention, including a declined workspace trust prompt. */
	readonly phase?: 'connection' | 'workspace' | 'workspaceTrust' | 'permissions';
	readonly error: string | undefined;
	readonly onDidChange: Event<void>;
	reconnect(options?: { readonly reason: 'permissions'; }): Promise<void>;
}

/** Optional interpreters managed on the current execution host. */
export type AgentToolRuntime = 'node' | 'python';
export type AgentToolOperation = 'check' | 'repair' | 'enable' | 'disable';

export interface AgentTool {
	readonly runtime: AgentToolRuntime;
	readonly version: string;
	readonly state: 'bundled' | 'missing' | 'ready' | 'disabled' | 'damaged' | 'unsupported' | 'updateAvailable';
	readonly installedVersion: string | null;
	readonly installedBytes: number;
	readonly downloadBytes: number;
	readonly sources: readonly string[];
}

export interface AgentToolManager {
	list(): Promise<readonly AgentTool[]>;
	update(runtime: AgentToolRuntime, operation: AgentToolOperation): Promise<readonly AgentTool[]>;
}

/** App Server connection lifecycle visible to a renderer host. */
export interface IAppServerApi {
	readonly _serviceBrand: undefined;
	readonly agentTools?: AgentToolManager;
	/** Stable host support, independent of a temporary connection failure. */
	readonly isAvailable: boolean;
	readonly recovery?: IAppServerConnectionRecovery;
	/** Changes when the protocol client starts a replacement connection. */
	readonly connectionGeneration: number;
	/** Initialized server process OS; absent before readiness and after connection closure. */
	readonly operatingSystem?: OperatingSystem;
	/** Absolute OS user directory of the initialized server; unrelated to ASH_HOME. */
	readonly userHome?: string;
	getConnectionState(): Promise<AppServerConnectionState>;
	getSlashCommands(): Promise<readonly SlashCommandDefinition[]>;
	onConnectionState(listener: (state: AppServerConnectionState) => void): DisposableHandle;
}

/** Connection-owned opaque resource operations. */
export interface IResourceApi {
	readonly connectionGeneration: number;
	metadata(params: ResourceMetadataParams): Promise<ResourceMetadataResult>;
	read(params: ResourceReadParams): Promise<ResourceReadResult>;
	release(params: ResourceReleaseParams): Promise<void>;
}

export interface ResourceMetadataParams { readonly resourceId: string; }
export interface ResourceMetadataResult extends ResourceMetadataParams {
	readonly mimeType: string;
	readonly size: number;
	readonly sha256: string;
}
export interface ResourceReadParams extends ResourceMetadataParams { readonly offset: number; readonly maxBytes: number; }
export interface ResourceReadResult extends ResourceMetadataParams {
	readonly offset: number;
	readonly dataBase64: string;
	readonly decodedLength: number;
	readonly eof: boolean;
}
export interface ResourceReleaseParams extends ResourceMetadataParams { }

/** Canonical App Server notification stream. */
export interface IServerEventApi {
	readonly _serviceBrand: undefined;
	subscribe(listener: (event: ServerNotification) => void): DisposableHandle;
}

export const IAppServerApi = createServiceIdentifier<IAppServerApi>('AppServerApi');
export const IServerEventApi = createServiceIdentifier<IServerEventApi>('ServerEventApi');

export type SkillCatalogReload = 'cached' | 'refresh';

export interface SkillIdentity {
	readonly source: string;
	readonly name: string;
}

export interface SkillReference {
	readonly id: SkillIdentity;
	readonly version: { readonly type: 'pinnedDigest'; readonly digest: string; };
}

export interface SkillPackageRelease extends ExtensionReleaseMetadata {
	readonly offline?: boolean;
	readonly version: string;
}

export interface SkillDescriptor {
	readonly firstInstalledAt?: number;
	readonly id: SkillIdentity;
	/** Provenance assigned by the host independently of SKILL.md and the source ID. */
	readonly sourceKind: 'builtIn' | 'user' | 'directory' | 'plugin' | 'extensions';
	/** Managed package releases are resolved on demand on the catalog's own host. */
	readonly package?: {
		readonly id: string;
		loadRelease(): Promise<SkillPackageRelease | undefined>;
	};
	readonly description: string;
	/** Author-declared display metadata; absent for catalogs without this optional data. */
	readonly metadata?: Readonly<Record<string, string>>;
	readonly contentDigest: string;
	readonly enabled: boolean;
	readonly compatible: boolean;
}

export interface SkillCatalog {
	readonly generation: number;
	readonly skills: readonly SkillDescriptor[];
}

export interface SkillManagementSnapshot {
	readonly revision: number;
	readonly catalog: SkillCatalog;
	readonly diagnostics: readonly { readonly source: string; readonly subject: string | undefined; readonly message: string; }[];
}

/** Mechanical backend access; Workbench Prompt service owns discovery and readable URIs. */
export interface IAppServerSkillApi {
	readonly _serviceBrand: undefined;
	readonly onDidChangeSkills: Event<void>;
	list(reload: SkillCatalogReload, sessionId?: string): Promise<SkillCatalog>;
	read(sessionId?: string): Promise<SkillManagementSnapshot>;
	setEnabled(skillId: SkillIdentity, enabled: boolean, expectedRevision: number, sessionId?: string): Promise<void>;
	/** Registers or enables a user-owned collection through revision-checked configuration. */
	registerSource(rootReference: string): Promise<void>;
	readTextResource(reference: SkillReference, path: string, signal: AbortSignal, sessionId?: string): Promise<string>;
}

export const IAppServerSkillApi = createServiceIdentifier<IAppServerSkillApi>('appServerSkillApi');

export type HookEvent =
	| 'preToolUse'
	| 'postToolUse'
	| 'postToolUseFailure'
	| 'postToolBatch'
	| 'permissionDenied'
	| 'notification'
	| 'userPromptSubmit'
	| 'userPromptExpansion'
	| 'sessionStart'
	| 'stop'
	| 'stopFailure'
	| 'subagentStart'
	| 'subagentStop'
	| 'preCompact'
	| 'postCompact'
	| 'preModelSwitch'
	| 'postModelSwitch'
	| 'sessionEnd'
	| 'permissionRequest'
	| 'setup'
	| 'teammateIdle'
	| 'taskCreated'
	| 'taskCompleted'
	| 'elicitation'
	| 'elicitationResult'
	| 'configChange'
	| 'instructionsLoaded'
	| 'worktreeCreate'
	| 'worktreeRemove'
	| 'cwdChanged'
	| 'fileChanged'
	| 'directoryAdded'
	| 'messageDisplay'
	| 'beforeTool'
	| 'afterTool'
	| 'turnCompleted';

export type HookRecipe = 'lint' | 'format' | 'logFailure' | 'verify' | 'saveProgress' | 'sessionSummary' | 'prepareWorktree' | 'notify';

export interface HookDeclaration {
	readonly recipe?: HookRecipe;
	readonly id: string;
	readonly event: HookEvent;
	readonly enabled: boolean;
	readonly toolNames: readonly string[];
	readonly program: string;
	readonly args: readonly string[];
	readonly builtin?: 'gitStatusOnSessionStart' | 'gitWorktreeCheckOnStop' | 'gitIndexCheckOnStop';
}

export interface HookSource {
	readonly namespace: string;
	readonly configPath: string;
	readonly hooks: readonly HookDeclaration[];
	readonly pausedEvents: readonly HookEvent[];
	/** Writes against this catalog snapshot on its original host when configuration is writable. */
	readonly setEnablement?: (hookId: string, enabled: boolean) => Promise<void>;
	readonly setEventEnablement?: (event: HookEvent, enabled: boolean) => Promise<void>;
}

export interface ClaudeHookImportCommand {
	readonly id: string;
	readonly program: string;
	readonly args: readonly string[];
	readonly timeoutSeconds: number;
}

/** Backend Hook declarations and invalidations; Prompt service owns their frontend consumption. */
export interface IAppServerHookApi {
	readonly _serviceBrand: undefined;
	readonly onDidChangeHooks: Event<void>;
	list(sessionId?: string): Promise<readonly HookSource[]>;
	/** Captures the owning Profile and configuration revision before the review opens. */
	captureClaudeHookImport?(): Promise<(commands: readonly ClaudeHookImportCommand[], isCurrent: () => boolean) => Promise<{ readonly imported: number; readonly existing: number; readonly error?: unknown; }>>;
}

export const IAppServerHookApi = createServiceIdentifier<IAppServerHookApi>('appServerHookApi');
