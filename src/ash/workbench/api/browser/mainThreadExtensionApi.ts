import { MainThreadChatSessions } from './mainThreadChatSessions.js';
import { MainThreadImageEditors } from './mainThreadImageEditors.js';
import { IExtensionService } from '../../services/extensions/common/extensionService.js';
import type { ExtensionImageEditorCommand } from '../../services/extensions/common/extensionManifest.js';
import { MainThreadChatContext } from './mainThreadChatContext.js';
import { MainThreadMods } from './mainThreadMods.js';
import { IModSurfaceService } from '../../services/extensions/browser/modSurface.js';
import { MainThreadCanvases } from './mainThreadCanvases.js';
import { IAgentHostCanvasCollection } from '../../contrib/canvases/common/agentHostCanvas.js';
import { MainThreadTreeViews } from './mainThreadTreeViews.js';
import { IViewsService } from '../../services/views/common/viewsService.js';
import { canLog, isLogLevel, log, LogLevel } from '../../../platform/log/common/log.js';
import { LogService } from '../../../platform/log/common/logServiceImpl.js';
import { IAdapterManager, type DebugAdapterFactory, type DebugAdapterFactoryRegistration, IDebugService, type IDebugConfigurationProvider, type DebugConfigurationProviderRegistration, type IDebugAdapterTrackerFactory, type DebugAdapterTrackerFactoryRegistration } from '../../contrib/debug/common/debug.js';
import { MainThreadSpeech } from './mainThreadSpeech.js';
import { MainThreadTerminalService, type ExtensionTerminalProfileRegistration, type ExtensionTerminalEnvironmentRegistration, type ExtensionTerminalLinkRegistration, type ExtensionTerminalCompletionRegistration, type ExtensionTerminalQuickFixRegistration } from './mainThreadTerminalService.js';
import { MainThreadLocalization } from './mainThreadLocalization.js';
import { MainThreadMessageService } from './mainThreadMessageService.js';
import { extensionMenuId } from '../../services/actions/common/menusExtensionPoint.js';
import { MainThreadComments } from './mainThreadComments.js';
import { MainThreadSCM } from './mainThreadSCM.js';
import { MainThreadExtensionBackend } from './mainThreadExtensionBackend.js';
import { MainThreadEditors } from './mainThreadEditors.js';
import { MainThreadDebugService } from './mainThreadDebugService.js';
import { IFileService, FileKind } from '../../../platform/files/common/files.js';
import { MainThreadConfiguration } from './mainThreadConfiguration.js';
import { MainThreadWorkspace } from './mainThreadWorkspace.js';
import { IHostService } from '../../services/host/browser/host.js';
import { getRemoteAuthorityPrefix } from '../../../platform/remote/common/remoteAuthorityResolver.js';
import { IDialogService } from '../../../platform/dialogs/common/dialogs.js';
import { IRemoteConnectionService, type RemoteConnectionResolver, type RemoteConnectionResolverRegistration } from '../../../platform/remote/common/remoteConnectionService.js';
import { localize } from '../../../nls.js';
import { MainThreadStatusBar } from './mainThreadStatusBar.js';
import { Disposable, DisposableMap, DisposableStore, toDisposable } from '../../../base/common/lifecycle.js';
import { MenuId, MenusRegistry, type IMenuItem } from '../../../platform/actions/common/actions.js';
import type { CommandDefinition, CommandRegistration, CommandRegistry } from '../../../platform/commands/common/commands.js';
import type { ServicesAccessor } from '../../../platform/instantiation/common/instantiation.js';
import { createExtensionHostInitialization } from '../../services/extensions/common/extensionHostProtocol.js';
import { IExtensionHostApi, type ExtensionHostFleetSnapshot, type ExtensionHostLanguageRegistration, type ExtensionHostRegistration, type ExtensionHostRuntime } from '../../../platform/extensions/common/extensionHostApi.js';
import { normalizeExtensionHostPayload } from '../../../platform/extensions/browser/extensionHostProtocol.js';
import { ILanguageFeaturesService, type LanguageProviderBatch, type LanguageProviderBatchRegistration } from '../../../editor/common/services/languageFeatures.js';
import { ITaskService } from '../../contrib/tasks/common/taskService.js';
import { type TaskProvider, type TaskProviderRegistration } from '../../contrib/tasks/common/tasks.js';
import { ITestingService, type TestProfileProvider, type TestProfileProviderRegistration } from '../../services/testing/common/testingService.js';
import { IOutputService, OUTPUT_VIEW_ID, type IOutputChannel, type OutputEntrySeverity } from '../../services/output/common/output.js';
import { createExtensionHostLanguageProviderBatch, extensionHostLanguageProviderId, unsupportedExtensionHostLanguageOperations, type ExtensionHostProviderInvoker } from './extensionHostLanguageBridge.js';
import { createExtensionHostDebugAdapterFactory, createExtensionHostDebugAdapterTrackerFactory, createExtensionHostDebugConfigurationProvider, createExtensionHostTaskProvider, createExtensionHostTestProfileProvider, extensionHostCanonicalTaskId, extensionHostWorkflowProviderId } from './extensionHostWorkflowBridge.js';
import { IWorkspaceContextService } from '../../../platform/workspace/common/workspace.js';
import { MainThreadCustomEditors } from './mainThreadCustomEditors.js';
import { IInstantiationService } from '../../../platform/instantiation/common/instantiation.js';
import { ContextKeyExpr } from '../../../platform/contextkey/common/contextkey.js';
import { Icon } from '../../../base/common/icon.js';
import { editorGroupToColumn } from '../../services/editor/common/editorGroupColumn.js';
import { IEditorPart } from '../../browser/parts/editor/editorPart.js';
import { ICommandService } from '../../../platform/commands/common/commands.js';
import { IConfigurationService, ConfigurationTarget } from '../../../platform/configuration/common/configuration.js';
import { IFileTextModelService } from '../../services/textmodelResolver/common/textModelResourceService.js';
import { ITextModelService } from '../../../editor/common/services/resolverService.js';
import { IBulkEditService, ResourceTextEdit } from '../../../editor/browser/services/bulkEditService.js';
import { IQuickInputService, QuickPickFocus, type IQuickPickSeparator } from '../../../platform/quickinput/common/quickInput.js';
import { URI } from '../../../base/common/uri.js';
import { Range } from '../../../editor/common/core/range.js';
import { CancellationTokenSource, throwIfCancelled } from '../../../base/common/cancellation.js';
import { CancellationError } from '../../../base/common/errors.js';
import type { ExtensionClientOperation, ExtensionClientResult, ExtensionQuickPickItem } from '../common/extHost.protocol.js';
import type { JsonValue, ExtensionClientSource } from '../../../platform/extensions/common/extensionHostApi.js';
import { MainThreadDocuments, extensionDocumentSnapshot } from './mainThreadDocuments.js';
import { MainThreadDiagnostics } from './mainThreadDiagnostics.js';
import { MainThreadTask } from './mainThreadTask.js';

export interface ExtensionApiIssue {
	readonly extensionId: string;
	readonly registrationId: string;
	readonly message: string;
}

interface RegistrationLifetime {
	readonly identity: string;
	readonly controller: AbortController;
	readonly remoteResolver?: RemoteConnectionResolver;
	incarnation?: number;
}

interface ExtensionContributionSet {
	readonly registrations: ReadonlyMap<string, RegistrationLifetime>;
	readonly menus: readonly { readonly id: MenuId; readonly item: IMenuItem; }[];
	readonly commands: readonly CommandDefinition[];
	readonly languages: Required<LanguageProviderBatch>;
	readonly tasks: readonly TaskProvider[];
	readonly debugAdapters: readonly DebugAdapterFactory[];
	readonly debugConfigurations: readonly IDebugConfigurationProvider[];
	readonly debugTrackers: readonly IDebugAdapterTrackerFactory[];
	readonly tests: readonly TestProfileProvider[];
	readonly remoteResolvers: readonly RemoteConnectionResolver[];
	readonly terminalProfiles: readonly ExtensionTerminalProfileRegistration[];
	readonly terminalEnvironments: readonly ExtensionTerminalEnvironmentRegistration[];
	readonly terminalLinks: readonly ExtensionTerminalLinkRegistration[];
	readonly terminalCompletions: readonly ExtensionTerminalCompletionRegistration[];
	readonly terminalQuickFixes: readonly ExtensionTerminalQuickFixRegistration[];
	readonly issues: readonly ExtensionApiIssue[];
	readonly controller: AbortController;
}

interface ContributionSet extends Omit<ExtensionContributionSet, 'controller' | 'registrations'> {
	readonly owners: ReadonlyMap<string, { readonly identity: string; readonly runtimeIdentity: string; readonly contributions: ExtensionContributionSet; }>;
}

interface ExtensionOutputCursor {
	readonly incarnation: number | undefined;
	readonly lifecycle: ExtensionHostRuntime['lifecycle'];
	readonly stderrLength: number;
	readonly failureKey: string;
}

interface ExtensionNamedOutputCursor {
	readonly incarnation: number | undefined;
	readonly activationGeneration: number;
	readonly sequence: number;
}

/** Applies executable-extension registrations to Workbench services for one host connection. */
export class MainThreadExtensionApi extends Disposable {
	private readonly commandRegistration: CommandRegistration;
	private readonly commandMenus = this._register(new DisposableStore());
	private readonly languageRegistration: LanguageProviderBatchRegistration;
	private readonly taskRegistration: TaskProviderRegistration;
	private readonly debugAdapterRegistration: DebugAdapterFactoryRegistration;
	private readonly debugConfigurationRegistration: DebugConfigurationProviderRegistration;
	private readonly configurationApi: MainThreadConfiguration;
	private readonly workspaceApi: MainThreadWorkspace;
	private readonly debugTrackerRegistration: DebugAdapterTrackerFactoryRegistration;
	private readonly testRegistration: TestProfileProviderRegistration;
	private readonly remoteRegistration: RemoteConnectionResolverRegistration;
	private activeContributions: ContributionSet | undefined;
	private contributionIdentity: string | undefined;
	private activationController = new AbortController();
	private readonly extensionOutputs = this._register(new DisposableMap<string, IOutputChannel>());
	private readonly outputCursors = new Map<string, ExtensionOutputCursor>();
	private readonly namedOutputChannels = this._register(new DisposableMap<string, IOutputChannel>());
	private readonly outputLoggers = this._register(new DisposableMap<string, LogService>());
	private readonly outputLevelBindings = this._register(new DisposableMap<string, DisposableStore>());
	private readonly namedOutputCursors = new Map<string, ExtensionNamedOutputCursor>();
	private readonly customEditors: MainThreadCustomEditors;
	private imageEditors: MainThreadImageEditors | undefined;
	private chatSessions: MainThreadChatSessions | undefined;
	private chatContext: MainThreadChatContext | undefined;
	private mods: MainThreadMods | undefined;
	private canvases: MainThreadCanvases | undefined;
	private readonly documents: MainThreadDocuments;
	private readonly diagnostics: MainThreadDiagnostics;
	private readonly statusbar: MainThreadStatusBar;
	private comments?: MainThreadComments;
	private readonly scmApi: MainThreadSCM;
	private readonly backendApi: MainThreadExtensionBackend;
	private editorsApi: MainThreadEditors | undefined;
	private readonly messages: MainThreadMessageService;
	private readonly taskApi: MainThreadTask;
	private readonly terminalApi: MainThreadTerminalService;
	private readonly speechApi: MainThreadSpeech;
	private treeViews: MainThreadTreeViews | undefined;
	private readonly debugApi: MainThreadDebugService;
	private readonly remoteSources = new Map<string, ExtensionHostRuntime>();

	constructor(
		commands: CommandRegistry,
		private readonly invocationTimeoutMillis: number,
		private readonly fleetOutput: IOutputChannel,
		@IExtensionHostApi private readonly api: IExtensionHostApi,
		@ILanguageFeaturesService languageFeatures: ILanguageFeaturesService,
		@ITaskService tasks: ITaskService,
		@IDebugService debug: IDebugService,
		@IWorkspaceContextService private readonly workspace: IWorkspaceContextService,
		@ITestingService testing: ITestingService,
		@IOutputService private readonly outputService: IOutputService,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@ICommandService private readonly commandService: ICommandService,
		@IConfigurationService private readonly configuration: IConfigurationService,
		@IFileService private readonly files: IFileService,
		@IFileTextModelService private readonly models: IFileTextModelService,
		@ITextModelService private readonly textModels: ITextModelService,
		@IBulkEditService private readonly bulkEdits: IBulkEditService,
		@IQuickInputService private readonly quickInput: IQuickInputService,
		@IRemoteConnectionService private readonly remoteConnections: IRemoteConnectionService,
		@IDialogService private readonly dialogs: IDialogService,
		@IHostService private readonly host: IHostService,
		@IAdapterManager adapters: IAdapterManager,
		@IViewsService private readonly views: IViewsService,
		@IExtensionService private readonly extensions: IExtensionService,
	) {
		super();
		this.messages = this._register(instantiation.createInstance(MainThreadMessageService));
		this.scmApi = this._register(instantiation.createInstance(MainThreadSCM, this.invocationTimeoutMillis, (error: unknown) => this.fleetOutput.appendLine({ text: String(error), severity: 'error' }), commands));
		this.backendApi = this._register(instantiation.createInstance(MainThreadExtensionBackend));
		this.terminalApi = this._register(instantiation.createInstance(MainThreadTerminalService));
		this.speechApi = this._register(instantiation.createInstance(MainThreadSpeech, this.invocationTimeoutMillis));
		this.configurationApi = this._register(instantiation.createInstance(MainThreadConfiguration, this.invocationTimeoutMillis, (error: unknown) => this.fleetOutput.appendLine({ text: String(error), severity: 'error' })));
		this.workspaceApi = this._register(instantiation.createInstance(MainThreadWorkspace, this.invocationTimeoutMillis, (error: unknown) => this.fleetOutput.appendLine({ text: String(error), severity: 'error' })));
		// Host adapters validate callback messages; editor contracts stay in the Workbench.
		const clientHandler = this.api.registerClientHandler((operation, signal, source) => this.handleClientOperation(operation as ExtensionClientOperation, signal, source));
		this._register(toDisposable(() => clientHandler.dispose()));
		this.customEditors = this._register(instantiation.createInstance(MainThreadCustomEditors, this.invocationTimeoutMillis));
		this.diagnostics = this._register(instantiation.createInstance(MainThreadDiagnostics));
		this.statusbar = this._register(instantiation.createInstance(MainThreadStatusBar, (error: unknown) => this.fleetOutput.appendLine({ text: String(error), severity: 'error' })));
		this.documents = this._register(instantiation.createInstance(MainThreadDocuments, this.invocationTimeoutMillis, (error: unknown) => this.fleetOutput.appendLine({ text: String(error), severity: 'error' })));
		this.taskApi = this._register(instantiation.createInstance(MainThreadTask, this.invocationTimeoutMillis, (error: unknown) => this.fleetOutput.appendLine({ text: String(error), severity: 'error' })));
		this.debugApi = this._register(instantiation.createInstance(MainThreadDebugService, this.invocationTimeoutMillis, (error: unknown) => this.fleetOutput.appendLine({ text: String(error), severity: 'error' })));
		this.commandRegistration = this._register(commands.registerMany([]));
		this.languageRegistration = this._register(languageFeatures.registerProviderBatch({}));
		this.taskRegistration = this._register(tasks.registerTaskProviders([]));
		this.debugAdapterRegistration = this._register(adapters.registerFactories([]));
		this.debugConfigurationRegistration = this._register(debug.registerDebugConfigurationProviders([]));
		this.debugTrackerRegistration = this._register(debug.registerDebugAdapterTrackerFactories([]));
		this.testRegistration = this._register(testing.registerTestProfileProviders([]));
		this.remoteRegistration = this._register(this.remoteConnections.registerResolvers([]));
		this._register(toDisposable(() => {
			this.activationController.abort('Extension API was disposed');
			this.retireContributions(this.activeContributions, undefined, 'Extension API was disposed');
			this.activeContributions = undefined;
			this.remoteSources.clear();
			this.outputCursors.clear();
			this.namedOutputCursors.clear();
		}));
	}

	public get hasContributions(): boolean {
		return this.activeContributions !== undefined;
	}

	private async handleClientOperation(operation: ExtensionClientOperation, signal: AbortSignal, source: ExtensionClientSource): Promise<ExtensionClientResult> {
		this.assertNotDisposed();
		throwIfCancelled(signal);
		switch (operation.operation) {
			case 'createTerminal': case 'readTerminal': case 'disposeTerminal': return this.terminalApi.handle(operation, signal, source);
			case 'scmUpdate': this.scmApi.set(source, operation.registrationId, operation.revision, operation.providers); return { result: 'done' };
			case 'backendRequest': return { result: 'value', value: await this.backendApi.handle(source, operation.capability, operation.method, operation.params, 0, signal, operation.progress) };
			case 'backendState': return { result: 'value', value: await this.backendApi.handle(source, operation.capability, undefined, {}, operation.after, signal, undefined, operation.waitForChange === true) };
			case 'editorOperation':
				if (operation.payload && typeof operation.payload === 'object' && 'method' in operation.payload && operation.payload.method === 'commentsChanged') {
					if (!this.comments) throw new Error('Comment controllers are unavailable');
					this.comments.handleChange(operation.payload, source);
					return { result: 'value', value: null };
				}
				if (operation.payload && typeof operation.payload === 'object' && !Array.isArray(operation.payload) && 'method' in operation.payload
					&& (operation.payload.method === 'chatSessionsChanged' || operation.payload.method === 'chatSessionProgress' || operation.payload.method === 'chatSessionRequest')) {
					if (!this.chatSessions) throw new Error('Chat session providers are unavailable');
					return { result: 'value', value: await this.chatSessions.handleEvent(operation.payload, source) ?? null };
				}
				if (operation.payload && typeof operation.payload === 'object' && !Array.isArray(operation.payload) && 'method' in operation.payload && operation.payload.method === 'chatContextChanged') {
					if (!this.chatContext) throw new Error('Chat context providers are unavailable');
					await this.chatContext.handleChange(operation.payload, source);
					return { result: 'value', value: null };
				}
				if (operation.payload && typeof operation.payload === 'object' && !Array.isArray(operation.payload) && 'method' in operation.payload && operation.payload.method === 'canvasChanged') {
					if (!this.canvases) { throw new Error('Canvas providers are unavailable'); }
					await this.canvases.handleChange(operation.payload, source);
					return { result: 'value', value: null };
				}
				if (operation.payload && typeof operation.payload === 'object' && !Array.isArray(operation.payload) && 'method' in operation.payload && operation.payload.method === 'jsonSchemaContributions') {
					if (Object.keys(operation.payload).length !== 1) throw new TypeError('Invalid JSON schema contribution request');
					return { result: 'value', value: this.configurationApi.getJsonSchemaContributions() };
				}
				if (operation.payload && typeof operation.payload === 'object' && !Array.isArray(operation.payload) && 'method' in operation.payload && operation.payload.method === 'showImageEditor') { await (this.imageEditors ??= this._register(this.instantiation.createInstance(MainThreadImageEditors, this.invocationTimeoutMillis))).show(operation.payload, signal, source); return { result: 'value', value: null }; }
				if (operation.payload && typeof operation.payload === 'object' && !Array.isArray(operation.payload) && 'method' in operation.payload && operation.payload.method === 'treeViewOperation') {
					if (!this.treeViews) { throw new Error('Tree providers are unavailable'); }
					await this.treeViews.handleOperation(operation.payload, source, signal);
					return { result: 'value', value: null };
				}
				return { result: 'value', value: (this.treeViews?.handleChange(operation.payload, source) || this.handleOutput(source, operation.payload)) ? null : await (this.editorsApi ??= this._register(this.instantiation.createInstance(MainThreadEditors))).handle(operation.payload, signal, source) };
			case 'addDebugBreakpoints':
			case 'removeDebugBreakpoints':
			case 'getDebugProtocolBreakpoint':
			case 'setDebugSessionName':
			case 'listDebugSessions':
			case 'startDebugging':
			case 'stopDebugging':
			case 'debugCustomRequest': return this.debugApi.handle(operation, signal);
			case 'fetchTasks':
			case 'executeTask':
			case 'terminateTask': return this.taskApi.handle(operation, signal, source);
			case 'openRemoteConnection': {
				const runtime = this.remoteSources.get(source.extensionId);
				if (!runtime || runtime.incarnation !== source.incarnation || runtime.activationGeneration !== source.activationGeneration) { throw new Error('Remote extension authority was revoked'); }
				const isStandard = runtime.registrations.some(entry => entry.kind === 'remoteAuthorityResolver' && entry.authorityPrefix === getRemoteAuthorityPrefix(operation.authority));
				const connection = isStandard ? undefined : await this.remoteConnections.resolveConnection(operation.authority, signal);
				throwIfCancelled(signal);
				const result = await this.dialogs.confirm({
					title: localize('remote.extension.openTitle', 'Open Remote Window'),
					message: localize('remote.extension.openMessage', "Extension '{0}' wants to open '{1}'.", source.extensionId, connection?.name ?? operation.authority),
					detail: connection ? `${connection.host}:${connection.workspace}` : operation.authority,
					primaryButton: localize('remote.extension.openButton', 'Open Remote Window'),
				});
				throwIfCancelled(signal);
				if (this.remoteSources.get(source.extensionId)?.incarnation !== runtime.incarnation || this.remoteSources.get(source.extensionId)?.activationGeneration !== runtime.activationGeneration) { throw new Error('Remote extension authority was revoked'); }
				if (!result.confirmed) { throw new CancellationError(); }
				// Acceptance hands the window lifetime to the host; retiring the callback does not close it.
				if (connection) { await this.remoteConnections.connect(connection.name, connection); }
				else { await this.host.openWindow({ remoteAuthority: operation.authority }); }
				return { result: 'done' };
			}
			case 'setStatusBarEntries':
				this.statusbar.set(source, operation.registrationId, operation.revision, operation.entries);
				return { result: 'done' };
			case 'setDiagnostics':
				this.diagnostics.set(source, operation.collection, operation.entries, operation.merge);
				return { result: 'done' };
			case 'executeCommand': {
				const value = await this.commandService.executeCommand(operation.command, ...this.scmApi.reviveCommandArguments(source, operation.arguments));
				return { result: 'command', value: value === undefined ? null : normalizeExtensionHostPayload(value), hasValue: value !== undefined };
			}
			case 'readResourceFile':
			case 'statResource':
			case 'readResourceDirectory': {
				const resource = URI.parse(operation.uri);
				// Filesystem permissions and virtual resource identity belong to the existing client provider.
				if (!this.workspace.getWorkspaceFolder(resource)) throw new Error('Resource is outside the workspace');
				const type = (kind: FileKind): number => kind === FileKind.Directory ? 2 : kind === FileKind.File ? 1 : kind === FileKind.SymbolicLink ? 64 : 0;
				if (operation.operation === 'readResourceFile') {
					const value = await this.files.readFileBytes(resource);
					throwIfCancelled(signal);
					return { result: 'resourceFile', bytes: Array.from(value.bytes) };
				}
				if (operation.operation === 'statResource') {
					const value = await this.files.stat(resource);
					throwIfCancelled(signal);
					return { result: 'resourceStat', fileType: type(value.kind), size: value.sizeBytes, mtime: value.modifiedAtMillis ?? 0 };
				}
				const entries = await this.files.readDirectory(resource);
				throwIfCancelled(signal);
				return { result: 'resourceDirectory', entries: entries.map(entry => [entry.name, type(entry.kind)] as const) };
			}
			case 'listDocuments':
				return { result: 'documents', documents: this.models.getModels().map(extensionDocumentSnapshot) };
			case 'readDocument': {
				const reference = await this.textModels.createModelReference(URI.parse(operation.uri));
				try {
					throwIfCancelled(signal);
					return { result: 'document', document: extensionDocumentSnapshot(reference.object.textEditorModel) };
				} finally {
					reference.dispose();
				}
			}
			case 'applyEdit': {
				const edits = operation.documents.flatMap(document => document.edits.map(edit => {
					if (!Number.isSafeInteger(document.version) || document.version < 1 ||
						[edit.start.line, edit.start.character, edit.end.line, edit.end.character].some(value => !Number.isSafeInteger(value) || value < 0) ||
						edit.start.line > edit.end.line || edit.start.line === edit.end.line && edit.start.character > edit.end.character) {
						throw new TypeError('Extension edit requires a version and an ordered UTF-16 range');
					}
					return new ResourceTextEdit(URI.parse(document.uri), {
						range: new Range(edit.start.line + 1, edit.start.character + 1, edit.end.line + 1, edit.end.character + 1),
						text: edit.text,
					}, document.version);
				}));
				using editSource = CancellationTokenSource.fromAbortSignal(signal);
				const result = await this.bulkEdits.apply(edits, { token: editSource.token });
				return { result: 'applied', applied: result.isApplied };
			}
			case 'readInitialization': {
				const initialization = createExtensionHostInitialization(this.workspace, this.configuration);
				const localization = await this.instantiation.createInstance(MainThreadLocalization).getLocalization(source.extensionId);
				return { result: 'initialization', initialization: localization ? { ...initialization, localization } : initialization };
			}
			case 'readConfiguration': {
				const value = this.configuration.getValue(operation.section, operation.resource === null ? {} : { resource: URI.parse(operation.resource) });
				return { result: 'configuration', value: value === undefined ? null : normalizeExtensionHostPayload(value) };
			}
			case 'inspectConfiguration': {
				const value = this.configuration.inspect(operation.section, operation.resource === null ? {} : { resource: URI.parse(operation.resource) });
				return { result: 'configuration', value: normalizeExtensionHostPayload(value) };
			}
			case 'resetConfiguration':
				await this.configuration.updateValue(operation.section, undefined, operation.target === 'user' ? ConfigurationTarget.USER_LOCAL : ConfigurationTarget.WORKSPACE);
				return { result: 'done' };
			case 'updateConfiguration':
				await this.configuration.updateValue(operation.section, operation.value, operation.target === 'user' ? ConfigurationTarget.USER_LOCAL : ConfigurationTarget.WORKSPACE);
				return { result: 'done' };
			case 'showMessage':
				return this.messages.handle(operation, source.extensionId, signal);
			case 'showQuickPick':
				return this.showQuickPick(operation.items, operation.placeholder, signal);
		}
	}

	private showQuickPick(items: readonly ExtensionQuickPickItem[], placeholder: string, signal: AbortSignal): Promise<ExtensionClientResult> {
		if (!Array.isArray(items) || typeof placeholder !== 'string' || items.some(item =>
			!item || typeof item.label !== 'string'
			|| item.description !== undefined && typeof item.description !== 'string'
			|| item.detail !== undefined && typeof item.detail !== 'string'
			|| item.separator !== undefined && typeof item.separator !== 'string'
			|| item.alwaysShow !== undefined && typeof item.alwaysShow !== 'boolean'
		)) { throw new TypeError('Invalid Quick Pick request'); }
		const pick = this.quickInput.createQuickPick<ExtensionQuickPickItem & { index: number; }>();
		const entries = items.map(({ label, description, detail, separator, alwaysShow }, index) => ({ label, description, detail, separator, alwaysShow, index }));
		const listeners = new DisposableStore();
		return new Promise<ExtensionClientResult>((resolve, reject) => {
			const finish = (index: number | null): void => resolve({ result: 'selection', index });
			const cancel = (): void => { reject(new CancellationError()); pick.hide(); };
			listeners.add(pick.onDidAccept(() => {
				const item = pick.selectedItems[0];
				if (!item) return;
				finish(item.index); pick.hide();
			}));
			listeners.add(pick.onDidHide(() => finish(null)));
			signal.addEventListener('abort', cancel, { once: true });
			listeners.add(toDisposable(() => signal.removeEventListener('abort', cancel)));
			// Group headings are not selectable and must not change the extension's indices.
			pick.sortByLabel = !items.some(item => item.separator !== undefined);
			const updateItems = (): void => {
				// Keep creation actions available after the filtered results, where they cannot steal Enter.
				const actions = entries.filter(item => item.alwaysShow);
				const ordered = pick.value ? [...entries.filter(item => !item.alwaysShow), ...actions] : entries;
				pick.items = ordered.flatMap<(ExtensionQuickPickItem & { index: number; }) | IQuickPickSeparator>(item => {
					const separator = pick.value && item === actions[0] ? '' : item.separator;
					return separator === undefined ? [item] : [{ type: 'separator', label: separator }, item];
				});
				pick.focus(QuickPickFocus.First);
			};
			listeners.add(pick.onDidChangeValue(updateItems));
			updateItems();
			pick.ariaLabel = placeholder;
			pick.placeholder = placeholder;
			pick.show();
		}).finally(() => { listeners.dispose(); pick.dispose(); });
	}

	public update(snapshot: ExtensionHostFleetSnapshot): readonly ExtensionApiIssue[] {
		this.assertNotDisposed();
		const identity = JSON.stringify(snapshot.extensions.map(runtimeContributionIdentity));
		// Status values and Output events can change during a command. Only executable
		// registrations and runtime identity may invalidate that command's lifetime.
		if (this.contributionIdentity !== identity) {
			const contributions = this.buildContributions(snapshot);
			try {
				this.replaceContributions(contributions);
			} catch (error) {
				this.retireContributions(contributions, this.activeContributions, error);
				throw error;
			}
			this.contributionIdentity = identity;
		}
		this.remoteSources.clear();
		for (const runtime of snapshot.extensions) {
			if (runtime.lifecycle === 'ready' && runtime.registrations.some(registration => registration.kind === 'remoteConnectionResolver' || registration.kind === 'remoteAuthorityResolver')
				|| ['dormant', 'starting', 'handshaking'].includes(runtime.lifecycle) && runtime.activation?.events.some(event => event.startsWith('onResolveRemoteAuthority:'))) this.remoteSources.set(runtime.id, runtime);
		}
		this.projectOutput(snapshot);
		this.updateOutputLevels(snapshot);
		this.speechApi.update(snapshot);
		if (this.chatSessions || snapshot.extensions.some(owner => owner.registrations.some(registration => registration.kind === 'dataChannel' && registration.channelId === 'chat.sessions.v1'))) {
			(this.chatSessions ??= this._register(this.instantiation.createInstance(MainThreadChatSessions, this.invocationTimeoutMillis))).update(snapshot);
		}
		if (this.instantiation.getOptional(IAgentHostCanvasCollection) && (this.canvases || snapshot.extensions.some(owner => owner.registrations.some(registration => registration.kind === 'dataChannel' && registration.channelId === 'canvas.provider.v1')))) {
			(this.canvases ??= this._register(this.instantiation.createInstance(MainThreadCanvases, this.invocationTimeoutMillis))).update(snapshot);
		}
		this.customEditors.update(snapshot);
		if (this.imageEditors || snapshot.extensions.some(owner => owner.activation?.events.includes('onCapability:image.editor.v1') || owner.registrations.some(registration => registration.kind === 'dataChannel' && registration.channelId === 'image.editor.v1'))) (this.imageEditors ??= this._register(this.instantiation.createInstance(MainThreadImageEditors, this.invocationTimeoutMillis))).update(snapshot);
		this.diagnostics.update(snapshot);
		this.documents.update(snapshot);
		this.configurationApi.update(snapshot);
		this.workspaceApi.update(snapshot);
		this.taskApi.update(snapshot);
		this.terminalApi.update(snapshot);
		this.debugApi.update(snapshot);
		this.statusbar.update(snapshot);
		this.scmApi.update(snapshot);
		const treeIssues = this.treeViews || snapshot.extensions.some(runtime => runtime.registrations.some(registration => registration.kind === 'treeDataProvider'))
			? (this.treeViews ??= this._register(this.instantiation.createInstance(MainThreadTreeViews, this.invocationTimeoutMillis))).update(snapshot)
			: [];
		this.editorsApi?.updateSources(snapshot);
		return [...this.activeContributions?.issues ?? [], ...treeIssues];
	}

	/** Project both channels from the same snapshot before awaiting either worker. */
	public async updateChatContextProviders(snapshot: ExtensionHostFleetSnapshot): Promise<void> {
		this.assertNotDisposed();
		const pending: Promise<void>[] = [];
		if (this.instantiation.getOptional(IModSurfaceService) && (this.mods || snapshot.extensions.some(owner => owner.registrations.some(registration => registration.kind === 'dataChannel' && registration.channelId === 'mod.ui.v1')))) {
			pending.push((this.mods ??= this._register(this.instantiation.createInstance(MainThreadMods, this.invocationTimeoutMillis))).update(snapshot));
		}
		if (this.comments || snapshot.extensions.some(owner => owner.registrations.some(registration => registration.kind === 'dataChannel' && registration.channelId === 'comments.v1'))) {
			pending.push((this.comments ??= this._register(this.instantiation.createInstance(MainThreadComments, this.invocationTimeoutMillis))).update(snapshot));
		}
		if (this.chatContext || snapshot.extensions.some(owner => owner.registrations.some(registration => registration.kind === 'dataChannel' && registration.channelId === 'chat.context.v1'))) {
			pending.push((this.chatContext ??= this._register(this.instantiation.createInstance(MainThreadChatContext, this.invocationTimeoutMillis))).update(snapshot));
		}
		await Promise.all(pending);
	}

	public clear(): void {
		this.assertNotDisposed();
		this.activationController.abort();
		this.activationController = new AbortController();
		this.revokeContributions();
		this.contributionIdentity = undefined;
		this.speechApi.clear();
		this.customEditors.clear();
		this.imageEditors?.clear();
		this.chatSessions?.clear();
		this.comments?.clear();
		this.chatContext?.clear();
		this.mods?.clear();
		this.canvases?.clear();
		this.documents.clear();
		this.configurationApi.clear();
		this.workspaceApi.clear();
		this.taskApi.clear();
		this.terminalApi.clearOwnedTerminals();
		this.terminalApi.replaceProfiles([]);
		this.terminalApi.clearPtys();
		this.terminalApi.replaceEnvironmentProviders([]);
		this.terminalApi.replaceLinkProviders([]);
		this.terminalApi.replaceCompletionProviders([]);
		this.terminalApi.replaceQuickFixProviders([]);
		this.debugApi.clear();
		this.diagnostics.clear();
		this.statusbar.clear();
		this.editorsApi?.clearAnnotations();
		this.scmApi.clear();
		this.treeViews?.clear();
		for (const key of this.namedOutputChannels.keys()) {
			this.namedOutputChannels.deleteAndDispose(key);
		}
		this.namedOutputCursors.clear();
	}

	private buildContributions(snapshot: ExtensionHostFleetSnapshot): ContributionSet {
		const owners = new Map<string, { readonly identity: string; readonly runtimeIdentity: string; readonly contributions: ExtensionContributionSet; }>();
		try {
			for (const runtime of snapshot.extensions) {
				const identity = runtimeContributionIdentity(runtime);
				const runtimeIdentity = runtimeLifetimeIdentity(runtime);
				const previous = this.activeContributions?.owners.get(runtime.id);
				// A dormant resolver is a declared selector, not an executable incarnation.
				// Preserve its first call while the actual registration replaces that selector.
				const resolverPrefixes = runtime.lifecycle === 'ready'
					? runtime.registrations.flatMap(registration => registration.kind === 'remoteConnectionResolver' ? [registration.authorityPrefix] : [])
					: ['dormant', 'starting', 'handshaking'].includes(runtime.lifecycle)
						? runtime.activation?.events.flatMap(event => event.startsWith('onResolveRemoteAuthority:') ? [event.slice('onResolveRemoteAuthority:'.length)] : []) ?? []
						: [];
				const activatingResolver = resolverPrefixes.some(prefix => {
					const pending = previous?.contributions.registrations.get(`remoteResolver:${runtime.id}:${prefix}`);
					return pending?.remoteResolver && pending.incarnation === undefined && pending.identity === JSON.stringify([runtime.id, runtime.activationGeneration, runtime.packageDigest, prefix]);
				});
				owners.set(runtime.id, previous?.identity === identity ? previous : {
					identity, runtimeIdentity, contributions: this.buildExtensionContributions(
						{ ...snapshot, extensions: [runtime] },
						previous && (previous.runtimeIdentity === runtimeIdentity || activatingResolver) ? previous.contributions : undefined,
					),
				});
			}
		} catch (error) {
			for (const [id, owner] of owners) {
				retireExtensionContributions(owner.contributions, this.activeContributions?.owners.get(id)?.contributions, error);
			}
			throw error;
		}
		const contributions = [...owners.values()].map(owner => owner.contributions);
		const languages = mutableLanguageBatch();
		for (const entry of contributions) appendLanguageBatch(languages, entry.languages);
		return Object.freeze({
			owners, languages: freezeLanguageBatch(languages),
			menus: Object.freeze(contributions.flatMap(entry => entry.menus)),
			commands: Object.freeze(contributions.flatMap(entry => entry.commands)),
			tasks: Object.freeze(contributions.flatMap(entry => entry.tasks)),
			debugAdapters: Object.freeze(contributions.flatMap(entry => entry.debugAdapters)),
			debugConfigurations: Object.freeze(contributions.flatMap(entry => entry.debugConfigurations)),
			debugTrackers: Object.freeze(contributions.flatMap(entry => entry.debugTrackers)),
			tests: Object.freeze(contributions.flatMap(entry => entry.tests)),
			remoteResolvers: Object.freeze(contributions.flatMap(entry => entry.remoteResolvers)),
			terminalProfiles: Object.freeze(contributions.flatMap(entry => entry.terminalProfiles)),
			terminalEnvironments: Object.freeze(contributions.flatMap(entry => entry.terminalEnvironments)),
			terminalLinks: Object.freeze(contributions.flatMap(entry => entry.terminalLinks)),
			terminalCompletions: Object.freeze(contributions.flatMap(entry => entry.terminalCompletions)),
			terminalQuickFixes: Object.freeze(contributions.flatMap(entry => entry.terminalQuickFixes)),
			issues: Object.freeze(contributions.flatMap(entry => entry.issues)),
		});
	}

	private retireContributions(previous: ContributionSet | undefined, current: ContributionSet | undefined, reason: unknown): void {
		if (!previous) return;
		for (const [id, owner] of previous.owners) {
			retireExtensionContributions(owner.contributions, current?.owners.get(id)?.contributions, reason);
		}
	}

	private createRemoteConnectionResolver(owner: ExtensionHostRuntime, prefix: string, lifetime: AbortSignal): RemoteConnectionResolver {
		return {
			authorityPrefix: prefix,
			resolve: async (authority, signal) => {
				const requestSignal = AbortSignal.any([lifetime, signal, this.activationController.signal]);
				requestSignal.throwIfAborted();
				let current = this.remoteSources.get(owner.id);
				if (!current || current.activationGeneration !== owner.activationGeneration) throw new CancellationError();
				if (current.lifecycle !== 'ready') {
					const activated = await this.api.activateByEvent({
						extensionId: owner.id, activationGeneration: owner.activationGeneration,
						event: { type: 'resolveAuthority', authorityPrefix: prefix },
					});
					current = activated.extensions.find(runtime => runtime.id === owner.id);
				}
				requestSignal.throwIfAborted();
				const registration = current?.registrations.find(entry => entry.kind === 'remoteConnectionResolver' && entry.authorityPrefix === prefix);
				if (current?.lifecycle !== 'ready' || current.incarnation === undefined || current.activationGeneration !== owner.activationGeneration || current.packageDigest !== owner.packageDigest || !registration) throw new CancellationError();
				const result = await this.registrationInvoker(current, registration, requestSignal)('resolveConnection', { authority }, requestSignal);
				if (!result || typeof result !== 'object' || Array.isArray(result) || !('connectionName' in result) || Object.keys(result).join(',') !== 'connectionName' || typeof result.connectionName !== 'string') throw new TypeError('Invalid Remote resolver result');
				return { connectionName: result.connectionName };
			},
		};
	}

	private buildExtensionContributions(snapshot: ExtensionHostFleetSnapshot, previous?: ExtensionContributionSet): ExtensionContributionSet {
		const controller = previous?.controller ?? new AbortController();
		const registrations = new Map<string, RegistrationLifetime>();
		const commands: CommandDefinition[] = [];
		const menus: { id: MenuId; item: IMenuItem; }[] = [];
		const languages = mutableLanguageBatch();
		const tasks: TaskProvider[] = [];
		const debugAdapters: DebugAdapterFactory[] = [];
		const debugConfigurations: IDebugConfigurationProvider[] = [];
		const debugTrackers: IDebugAdapterTrackerFactory[] = [];
		const tests: TestProfileProvider[] = [];
		const remoteResolvers: RemoteConnectionResolver[] = [];
		const terminalProfiles: ExtensionTerminalProfileRegistration[] = [];
		const terminalEnvironments: ExtensionTerminalEnvironmentRegistration[] = [];
		const terminalLinks: ExtensionTerminalLinkRegistration[] = [];
		const terminalCompletions: ExtensionTerminalCompletionRegistration[] = [];
		const terminalQuickFixes: ExtensionTerminalQuickFixRegistration[] = [];
		const issues: ExtensionApiIssue[] = [];
		const taskProviders = new Map<string, Map<string, string>>();
		for (const runtime of snapshot.extensions) {
			const providers = new Map<string, string>();
			for (const registration of runtime.registrations) if (registration.kind === 'taskProvider') providers.set(registration.registrationId, extensionHostWorkflowProviderId(runtime.id, registration.registrationId));
			taskProviders.set(runtime.id, providers);
		}
		for (const runtime of snapshot.extensions) {
			const extensionId = runtime.id;
			const activationGeneration = runtime.activationGeneration;
			const remotePrefixes = ['dormant', 'starting', 'handshaking'].includes(runtime.lifecycle)
				? (runtime.activation?.events ?? []).filter(event => event.startsWith('onResolveRemoteAuthority:')).map(event => event.slice('onResolveRemoteAuthority:'.length))
				: runtime.registrations.flatMap(registration => registration.kind === 'remoteConnectionResolver' ? [registration.authorityPrefix] : []);
			for (const prefix of remotePrefixes) {
				const key = `remoteResolver:${extensionId}:${prefix}`;
				const identity = JSON.stringify([extensionId, activationGeneration, runtime.packageDigest, prefix]);
				const previousLifetime = previous?.registrations.get(key);
				let lifetime = previousLifetime?.identity === identity && (previousLifetime.incarnation === undefined || previousLifetime.incarnation === runtime.incarnation) ? previousLifetime : undefined;
				if (!lifetime) {
					const resolverController = new AbortController();
					lifetime = {
						identity, controller: resolverController,
						remoteResolver: this.createRemoteConnectionResolver(runtime, prefix, AbortSignal.any([controller.signal, resolverController.signal])),
					};
				}
				lifetime.incarnation = runtime.lifecycle === 'ready' ? runtime.incarnation : undefined;
				registrations.set(key, lifetime);
				remoteResolvers.push(lifetime.remoteResolver!);
			}

			if (runtime.lifecycle === 'dormant') {
				const signal = this.activationController.signal;
				const editorPlacements = runtime.activation!.events.includes('onCapability:image.editor.v1')
					? this.extensions.getExtensionPointContributions<readonly ExtensionImageEditorCommand[]>('imageEditorContextCommands')
						.find(owner => owner.description.id === extensionId && owner.description.packageSha256 === runtime.packageDigest)?.value : undefined;
				for (const command of runtime.activation!.commands) {
					commands.push({
						id: command.command, metadata: { description: command.title }, handler: async (accessor, ...args) => {
							signal.throwIfAborted();
							// Activation can outlive the originating editor focus. Capture
							// context now, then attach it if the real command owns editor menus.
							const activeEditor = this.commandEditorContext(accessor, args);
							const activated = await this.api.activateByEvent({
								extensionId, activationGeneration, event: { type: 'command', command: command.command }, initialization: createExtensionHostInitialization(this.workspace, this.configuration)
							});
							signal.throwIfAborted();
							const current = activated.extensions.find(candidate => candidate.id === extensionId && candidate.activationGeneration === activationGeneration && candidate.lifecycle === 'ready');
							const registration = current?.registrations.find(candidate => candidate.kind === 'command' && candidate.command === command.command);
							if (!current || !registration) { throw new Error(localize({ bundle: 'ash.workbench', key: 'missingCommandAfterActivation' }, "Extension command '{0}' was not registered after activation.", command.command)); }
							// Activating replaces process registrations. This command retains the connection
							// lifetime signal and uses the new process fence, rather than the retired batch.
							return this.registrationInvoker(current, registration, signal)('execute', normalizeExtensionHostPayload({ arguments: await this.scmApi.prepareCommandArguments(extensionId, args), ...(registration.kind === 'command' && registration.menus?.some(placement => placement.menu.startsWith('editor/')) ? { activeEditor } : {}) }), signal);
						}
					});
					for (const placement of editorPlacements ?? []) {
						if (placement.command !== command.command) continue;
						const [group, orderText] = (placement.group ?? '').split('@');
						const order = orderText === undefined ? undefined : Number(orderText);
						if (order !== undefined && !Number.isFinite(order)) continue;
						menus.push({ id: extensionMenuId('editor/context'), item: { command: { id: command.command, title: command.title }, when: placement.when ? ContextKeyExpr.deserialize(placement.when) : undefined, group, order } });
					}
				}
			}
			if (runtime.lifecycle !== 'ready' || runtime.incarnation === undefined) continue;
			for (const registration of runtime.registrations) {
				if (!ownsExecutableContribution(registration) || registration.kind === 'remoteConnectionResolver') continue;
				const runtimeId = runtime.id;
				// Relabeling a command must not cancel an invocation that is already running.
				const identity = JSON.stringify(registration.kind === 'command'
					? { ...registration, title: undefined, category: undefined } : registration);
				const oldLifetime = previous?.registrations.get(registration.registrationId);
				const lifetime = oldLifetime?.identity === identity ? oldLifetime : { identity, controller: new AbortController() };
				registrations.set(registration.registrationId, lifetime);
				const invoke = this.registrationInvoker(runtime, registration, AbortSignal.any([controller.signal, lifetime.controller.signal]));
				if (registration.kind === 'command') {
					commands.push(Object.freeze({
						id: registration.command, metadata: { description: registration.category ? `${registration.category}: ${registration.title}` : registration.title }, handler: async (accessor: ServicesAccessor, ...args: readonly unknown[]) => {
							if (!registration.menus?.some(placement => placement.menu.startsWith('editor/'))) {
								return invoke('execute', normalizeExtensionHostPayload({ arguments: await this.scmApi.prepareCommandArguments(runtimeId, args) }), controller.signal);
							}
							const activeEditor = this.commandEditorContext(accessor, args);
							return invoke('execute', normalizeExtensionHostPayload({ arguments: await this.scmApi.prepareCommandArguments(runtimeId, args), activeEditor }), controller.signal);
						}
					}));
					for (const placement of registration.menus ?? []) {
						const [group, orderText] = (placement.group ?? '').split('@');
						const order = orderText === undefined ? undefined : Number(orderText);
						if (order !== undefined && !Number.isFinite(order)) {
							throw new TypeError(`Invalid menu order for extension command '${registration.command}'`);
						}
						const alternate = runtime.registrations.find(candidate => candidate.kind === 'command' && candidate.command === placement.alt);
						const when = placement.when ? ContextKeyExpr.deserialize(placement.when) : undefined;
						// Controller ids and live menu arguments are local to an extension host.
						const commentMenu = placement.menu.startsWith('comments/') || placement.menu.startsWith('commentsView/');
						menus.push({
							id: extensionMenuId(placement.menu),
							item: {
								command: { id: registration.command, title: registration.title, precondition: registration.enablement ? ContextKeyExpr.deserialize(registration.enablement) : undefined, icon: registration.icon ? Icon.fromId(registration.icon) : undefined },
								alt: alternate?.kind === 'command' ? { id: alternate.command, title: alternate.title, precondition: alternate.enablement ? ContextKeyExpr.deserialize(alternate.enablement) : undefined, icon: alternate.icon ? Icon.fromId(alternate.icon) : undefined } : undefined,
								when: commentMenu ? ContextKeyExpr.and(ContextKeyExpr.equals('commentControllerExtension', runtime.id), when) : when,
								group,
								order,
							}
						});
					}
					continue;
				}
				if (registration.kind === 'languageProvider') {
					appendLanguageBatch(languages, createExtensionHostLanguageProviderBatch(registration, runtime.id, extensionHostLanguageProviderId(runtime.id, registration.registrationId), invoke));
					const unsupported = unsupportedExtensionHostLanguageOperations(registration);
					if (unsupported.length > 0) issues.push(unsupportedLanguageIssue(runtime, registration, unsupported));
					continue;
				}
				if (registration.kind === 'terminalCompletionProvider') {
					terminalCompletions.push({ runtimeId: runtime.id, packageDigest: runtime.packageDigest, registrationId: registration.registrationId, triggerCharacters: registration.triggerCharacters, invoke });
					continue;
				}
				if (registration.kind === 'terminalQuickFixProvider') {
					terminalQuickFixes.push({ runtimeId: runtime.id, packageDigest: runtime.packageDigest, registrationId: registration.registrationId, invoke });
					continue;
				}
				if (registration.kind === 'terminalLinkProvider') {
					terminalLinks.push({ runtimeId: runtime.id, packageDigest: runtime.packageDigest, registrationId: registration.registrationId, invoke });
					continue;
				}
				if (registration.kind === 'terminalEnvironment') {
					terminalEnvironments.push({ runtimeId: runtime.id, packageDigest: runtime.packageDigest, invoke });
					continue;
				}
				if (registration.kind === 'terminalProfileProvider') {
					// Issued PTYs use their own backend registration and the runtime's
					// authority signal; withdrawing this factory must not cancel their IO.
					const fence = { id: runtime.id, activationGeneration: runtime.activationGeneration, incarnation: runtime.incarnation };
					terminalProfiles.push({
						runtimeId: runtime.id, packageDigest: runtime.packageDigest, profileId: registration.profileId, title: registration.title, invoke,
						pty: {
							signal: controller.signal,
							invoker: registrationId => this.registrationInvoker(fence, { kind: 'terminalPty', registrationId }, controller.signal),
						},
					});
					continue;
				}
				if (registration.kind === 'taskProvider') {
					tasks.push(createExtensionHostTaskProvider(extensionHostWorkflowProviderId(runtime.id, registration.registrationId), invoke, this.workspace, registration.taskType));
					continue;
				}
				if (registration.kind === 'testProfileProvider') {
					const localTaskProviders = taskProviders.get(runtime.id)!;
					tests.push(createExtensionHostTestProfileProvider(extensionHostWorkflowProviderId(runtime.id, registration.registrationId), invoke, (taskProviderRegistrationId, taskId) => {
						const providerId = localTaskProviders.get(taskProviderRegistrationId);
						if (!providerId) throw new TypeError(`Test Profile references unknown Task provider registration '${taskProviderRegistrationId}' in extension '${extensionId}'`);
						return extensionHostCanonicalTaskId(providerId, taskId);
					}));
					continue;
				}
				if (registration.kind === 'debugAdapterTracker') {
					debugTrackers.push(createExtensionHostDebugAdapterTrackerFactory(registration.debuggerType, extensionHostWorkflowProviderId(runtime.id, registration.registrationId), invoke, this.workspace));
					continue;
				}
				if (registration.kind === 'debugConfigurationProvider') {
					debugConfigurations.push(createExtensionHostDebugConfigurationProvider(registration.debuggerType, extensionHostWorkflowProviderId(runtime.id, registration.registrationId), registration.triggerKind, invoke, this.workspace));
					continue;
				}
				debugAdapters.push(createExtensionHostDebugAdapterFactory(registration.debuggerType, extensionHostWorkflowProviderId(runtime.id, registration.registrationId), invoke, this.workspace));
			}
		}
		return Object.freeze({ registrations, menus: Object.freeze(menus), commands: Object.freeze(commands), languages: freezeLanguageBatch(languages), tasks: Object.freeze(tasks), debugAdapters: Object.freeze(debugAdapters), debugConfigurations: Object.freeze(debugConfigurations), debugTrackers: Object.freeze(debugTrackers), tests: Object.freeze(tests), remoteResolvers: Object.freeze(remoteResolvers), terminalProfiles: Object.freeze(terminalProfiles), terminalEnvironments: Object.freeze(terminalEnvironments), terminalLinks: Object.freeze(terminalLinks), terminalCompletions: Object.freeze(terminalCompletions), terminalQuickFixes: Object.freeze(terminalQuickFixes), issues: Object.freeze(issues), controller });
	}

	private commandEditorContext(accessor: ServicesAccessor, args: readonly unknown[]) {
		const part = accessor.get(IEditorPart);
		const context = args[0] as { groupId?: number; editorIndex?: number; } | undefined;
		const group = typeof context?.groupId === 'number' ? part.groups.find(group => group.id === context.groupId) : part.activeGroup;
		const input = typeof context?.editorIndex === 'number' ? group?.inputs[context.editorIndex] : group?.activeInput;
		return input && group ? { resource: input.resource.toJSON(), groupId: group.id, editorIndex: group.inputs.indexOf(input), viewColumn: editorGroupToColumn(part, group) + 1 } : null;
	}

	private registrationInvoker(runtime: Pick<ExtensionHostRuntime, 'id' | 'activationGeneration' | 'incarnation'>, registration: Pick<ExtensionHostRegistration, 'registrationId' | 'kind'>, generationSignal: AbortSignal): ExtensionHostProviderInvoker {
		// Provider callbacks outlive UI snapshots. Retain only their process fence,
		// so replacing a status value can release its previous command arguments.
		const { id: extensionId, activationGeneration, incarnation } = runtime;
		const { registrationId } = registration;
		return async (operation, payload, callerSignal) => {
			if (incarnation === undefined) throw new Error(`Extension '${extensionId}' has no active runtime incarnation`);
			const combined = combineSignals(generationSignal, callerSignal);
			try {
				combined.signal.throwIfAborted();
				const result = await this.api.invoke({
					extensionId,
					registrationId,
					activationGeneration,
					incarnation,
					operation,
					payload,
					// Adapter creation can prepare a runtime on first use. Cancellation still
					// follows this launch and the registration's activation generation.
					deadlineUnixMillis: Date.now() + (registration.kind === 'debugAdapter' ? Math.max(this.invocationTimeoutMillis, 300_000) : this.invocationTimeoutMillis),
				}, combined.signal);
				// A completed profile may already own an issued PTY. Let its caller
				// release that late result instead of hiding the resource on cancellation.
				if (operation !== 'createTerminalProfile') combined.signal.throwIfAborted();
				return result;
			} finally {
				combined.dispose();
			}
		};
	}

	private replaceContributions(next: ContributionSet): void {
		const previous = this.activeContributions;
		// Activating a task-only owner must preserve a debug launch already waiting
		// for that task. Registry updates and invocation cancellation belong only
		// to domains whose executable owners actually changed.
		const changed = {
			commands: !sameContributions(previous?.commands, next.commands),
			languages: !previous || (Object.keys(next.languages) as (keyof LanguageProviderBatch)[]).some(key => !sameContributions(previous.languages[key], next.languages[key])),
			tasks: !sameContributions(previous?.tasks, next.tasks),
			debugAdapters: !sameContributions(previous?.debugAdapters, next.debugAdapters),
			debugConfigurations: !sameContributions(previous?.debugConfigurations, next.debugConfigurations),
			debugTrackers: !sameContributions(previous?.debugTrackers, next.debugTrackers),
			tests: !sameContributions(previous?.tests, next.tests),
			remoteResolvers: !sameContributions(previous?.remoteResolvers, next.remoteResolvers),
			terminalProfiles: !sameContributions(previous?.terminalProfiles, next.terminalProfiles),
			terminalEnvironments: !sameContributions(previous?.terminalEnvironments, next.terminalEnvironments),
			terminalLinks: !sameContributions(previous?.terminalLinks, next.terminalLinks),
			terminalCompletions: !sameContributions(previous?.terminalCompletions, next.terminalCompletions),
			terminalQuickFixes: !sameContributions(previous?.terminalQuickFixes, next.terminalQuickFixes),
		};
		try {
			if (changed.commands) this.commandRegistration.replace(next.commands);
			if (changed.languages) this.languageRegistration.replace(next.languages);
			if (changed.tasks) this.taskRegistration.replace(next.tasks);
			if (changed.debugAdapters) this.debugAdapterRegistration.replace(next.debugAdapters);
			if (changed.debugConfigurations) this.debugConfigurationRegistration.replace(next.debugConfigurations);
			if (changed.debugTrackers) this.debugTrackerRegistration.replace(next.debugTrackers);
			if (changed.tests) this.testRegistration.replace(next.tests);
			if (changed.remoteResolvers) this.remoteRegistration.replace(next.remoteResolvers);
			if (changed.terminalProfiles) this.terminalApi.replaceProfiles(next.terminalProfiles);
			if (changed.terminalEnvironments) this.terminalApi.replaceEnvironmentProviders(next.terminalEnvironments);
			if (changed.terminalLinks) this.terminalApi.replaceLinkProviders(next.terminalLinks);
			if (changed.terminalCompletions) this.terminalApi.replaceCompletionProviders(next.terminalCompletions);
			if (changed.terminalQuickFixes) this.terminalApi.replaceQuickFixProviders(next.terminalQuickFixes);
		} catch (error) {
			try {
				if (changed.commands) this.commandRegistration.replace(previous?.commands ?? []);
				if (changed.languages) this.languageRegistration.replace(previous?.languages ?? {});
				if (changed.tasks) this.taskRegistration.replace(previous?.tasks ?? []);
				if (changed.debugAdapters) this.debugAdapterRegistration.replace(previous?.debugAdapters ?? []);
				if (changed.debugConfigurations) this.debugConfigurationRegistration.replace(previous?.debugConfigurations ?? []);
				if (changed.debugTrackers) this.debugTrackerRegistration.replace(previous?.debugTrackers ?? []);
				if (changed.tests) this.testRegistration.replace(previous?.tests ?? []);
				if (changed.remoteResolvers) this.remoteRegistration.replace(previous?.remoteResolvers ?? []);
				if (changed.terminalProfiles) this.terminalApi.replaceProfiles(previous?.terminalProfiles ?? []);
				if (changed.terminalEnvironments) this.terminalApi.replaceEnvironmentProviders(previous?.terminalEnvironments ?? []);
				if (changed.terminalLinks) this.terminalApi.replaceLinkProviders(previous?.terminalLinks ?? []);
				if (changed.terminalCompletions) this.terminalApi.replaceCompletionProviders(previous?.terminalCompletions ?? []);
				if (changed.terminalQuickFixes) this.terminalApi.replaceQuickFixProviders(previous?.terminalQuickFixes ?? []);
				this.activeContributions = previous;
			} catch (rollbackError) {
				this.commandRegistration.replace([]);
				this.commandMenus.clear();
				this.languageRegistration.replace({});
				this.taskRegistration.replace([]);
				this.debugAdapterRegistration.replace([]);
				this.debugConfigurationRegistration.replace([]);
				this.debugTrackerRegistration.replace([]);
				this.testRegistration.replace([]);
				this.remoteRegistration.replace([]);
				this.terminalApi.replaceProfiles([]);
				this.terminalApi.clearPtys();
				this.terminalApi.replaceEnvironmentProviders([]);
				this.terminalApi.replaceLinkProviders([]);
				this.terminalApi.replaceCompletionProviders([]);
				this.terminalApi.replaceQuickFixProviders([]);
				this.activeContributions = undefined;
				this.retireContributions(previous, undefined, rollbackError);
				throw new AggregateError([error, rollbackError], 'Extension Host contribution commit and rollback both failed');
			}
			throw error;
		}
		this.activeContributions = next;
		this.commandMenus.clear();
		for (const command of next.commands) {
			if (command.metadata?.description === command.id || next.menus.some(placement => placement.id === MenuId.CommandPalette && placement.item.command.id === command.id)) continue;
			this.commandMenus.add(MenusRegistry.appendMenuItem(MenuId.CommandPalette, { command: { id: command.id, title: command.metadata!.description } }));
		}
		// Menu declarations belong to the activated package, and disappear with its command authority.
		this.commandMenus.add(MenusRegistry.appendMenuItems(next.menus));
		this.retireContributions(previous, next, 'Extension Host fleet generation was replaced');
	}

	private revokeContributions(): void {
		const active = this.activeContributions;
		this.activeContributions = undefined;
		this.commandRegistration.replace([]);
		this.commandMenus.clear();
		this.languageRegistration.replace({});
		this.taskRegistration.replace([]);
		this.debugAdapterRegistration.replace([]);
		this.debugConfigurationRegistration.replace([]);
		this.debugTrackerRegistration.replace([]);
		this.testRegistration.replace([]);
		this.remoteRegistration.replace([]);
		this.terminalApi.replaceProfiles([]);
		this.terminalApi.clearPtys();
		this.terminalApi.replaceEnvironmentProviders([]);
		this.terminalApi.replaceLinkProviders([]);
		this.terminalApi.replaceCompletionProviders([]);
		this.terminalApi.replaceQuickFixProviders([]);
		this.remoteSources.clear();
		this.retireContributions(active, undefined, 'Extension Host authority was revoked');
	}

	private projectOutput(snapshot: ExtensionHostFleetSnapshot): void {
		const runtimes = new Map(snapshot.extensions.map(runtime => [runtime.id, runtime]));
		for (const [extensionId, cursor] of this.namedOutputCursors) {
			const runtime = runtimes.get(extensionId);
			// Activation callbacks can create Output before the ready snapshot reaches this window.
			// Only retirement or a different process fence invalidates those registrations.
			if (!runtime || runtime.lifecycle === 'stopped' || runtime.lifecycle === 'failed' || runtime.lifecycle === 'crashLoop' || runtime.lifecycle === 'recovering'
				|| runtime.activationGeneration !== cursor.activationGeneration || runtime.incarnation !== undefined && runtime.incarnation !== cursor.incarnation) {
				this.disposeNamedOutputChannels(extensionId);
			}
		}
		for (const runtime of snapshot.extensions) {
			const channel = this.extensionOutput(runtime.id);
			const previous = this.outputCursors.get(runtime.id);
			if (!previous || previous.incarnation !== runtime.incarnation || previous.lifecycle !== runtime.lifecycle) {
				channel.appendLine({ severity: runtimeLifecycleSeverity(runtime.lifecycle), category: 'lifecycle', text: runtimeLifecycleMessage(runtime) });
			}
			const stderrStart = previous && previous.incarnation === runtime.incarnation && runtime.stderr.length >= previous.stderrLength ? previous.stderrLength : 0;
			const stderrDelta = runtime.stderr.slice(stderrStart);
			if (stderrDelta) channel.append({ severity: 'log', category: 'stderr', text: stderrDelta });
			const failureKey = runtime.failure ? `${runtime.failure.code}\0${runtime.failure.incarnation ?? ''}\0${runtime.failure.message}` : '';
			if (runtime.failure && failureKey !== previous?.failureKey) channel.appendLine({ severity: 'error', category: 'lifecycle', text: `${runtime.failure.code}: ${runtime.failure.message}` });
			this.outputCursors.set(runtime.id, { incarnation: runtime.incarnation, lifecycle: runtime.lifecycle, stderrLength: runtime.stderr.length, failureKey });
			if (runtime.lifecycle === 'ready') this.projectNamedOutput(runtime);
		}
	}

	private handleOutput(source: ExtensionClientSource, payload: JsonValue): boolean {
		if (!payload || typeof payload !== 'object' || Array.isArray(payload) || !('method' in payload) || payload.method !== 'output') { return false; }
		const value = payload as Record<string, JsonValue>;
		const text = (input: JsonValue, maximum: number): string => { if (typeof input !== 'string' || input.length > maximum || input.includes('\0')) { throw new TypeError('Invalid extension output text'); } return input; };
		const id = text(value.channelId, 256), key = namedOutputKey(source.extensionId, id);
		const cursor = this.namedOutputCursors.get(source.extensionId);
		if (cursor && (cursor.incarnation !== source.incarnation || cursor.activationGeneration !== source.activationGeneration)) this.disposeNamedOutputChannels(source.extensionId);
		this.namedOutputCursors.set(source.extensionId, { incarnation: source.incarnation, activationGeneration: source.activationGeneration, sequence: 0 });
		if (value.action === 'create') {
			if (this.namedOutputChannels.has(key)) throw new TypeError('Output channel is already registered');
			if ([...this.namedOutputChannels].filter(([, channel]) => channel.descriptor.extensionId === source.extensionId).length >= 128) throw new RangeError('Too many extension output channels');
			const label = text(value.label, 512).trim();
			if (!label || value.kind !== undefined && value.kind !== 'log' && value.kind !== 'output') throw new TypeError('Invalid output channel metadata');
			const languageId = value.languageId === undefined ? undefined : text(value.languageId, 256).trim();
			if (languageId === '') throw new TypeError('Invalid output channel language');
			const logger = value.kind === 'log' ? new LogService({ sinks: [{ log: entry => channel.appendLine({ text: entry.message, timestamp: entry.timestampMillis, severity: entry.level }) }] }) : undefined;
			const channel = this.outputService.createChannel({ id: `extension.${encodeURIComponent(source.extensionId)}.${encodeURIComponent(id)}`, label, kind: value.kind === 'log' ? 'log' : 'output', languageId, source: 'extension', extensionId: source.extensionId, logger: logger ? { label, control: logger } : undefined });
			this.namedOutputChannels.set(key, channel);
			if (logger) {
				this.outputLoggers.set(key, logger);
				const disposal = channel.onDidDispose(() => {
					disposal.dispose();
					this.outputLoggers.deleteAndDispose(key);
				});
			}
			return true;
		}
		const channel = this.namedOutputChannels.get(key);
		if (!channel) throw new TypeError('Output channel is unavailable');
		const logger = this.outputLoggers.get(key);
		if (value.action === 'log') {
			if (!logger || !isLogLevel(value.severity) || value.severity === LogLevel.Off) throw new TypeError('Invalid extension log entry');
			const message = text(value.text, 524_288);
			if (message.trim()) log(logger, value.severity, message);
		}
		else if (value.action === 'append') {
			const message = text(value.text, 524_288);
			if (!logger || canLog(logger.getLevel(), LogLevel.Info)) channel.append({ text: message, severity: logger ? 'information' : 'log' });
		}
		else if (value.action === 'replace') channel.replace({ text: text(value.text, 524_288) });
		else if (value.action === 'clear') channel.clear();
		else if (value.action === 'show') channel.show({ focus: value.preserveFocus === true ? 'preserve' : 'take' });
		else if (value.action === 'dispose') this.namedOutputChannels.deleteAndDispose(key);
		else if (value.action === 'hide') { if (this.outputService.activeChannel === channel && this.views.isViewVisible(OUTPUT_VIEW_ID)) this.views.closeView(OUTPUT_VIEW_ID); }
		else throw new TypeError('Invalid extension output operation');
		return true;
	}

	private updateOutputLevels(snapshot: ExtensionHostFleetSnapshot): void {
		const retained = new Set<string>();
		for (const runtime of snapshot.extensions) {
			if (runtime.lifecycle !== 'ready' || runtime.incarnation === undefined) continue;
			const registration = runtime.registrations.find(entry => entry.kind === 'outputEvents');
			if (!registration) continue;
			for (const [key, logger] of this.outputLoggers) {
				const channel = this.namedOutputChannels.get(key);
				if (channel?.descriptor.extensionId !== runtime.id) continue;
				const identity = JSON.stringify([key, runtime.incarnation, runtime.activationGeneration, registration.registrationId]);
				retained.add(identity);
				if (this.outputLevelBindings.has(identity)) continue;
				const lifetime = new DisposableStore();
				const controller = new AbortController();
				lifetime.add(toDisposable(() => controller.abort()));
				let queue = Promise.resolve();
				const { id: extensionId, incarnation, activationGeneration } = runtime;
				const channelId = key.slice(extensionId.length + 1);
				const send = (level: LogLevel): void => {
					const numericLevel = [LogLevel.Off, LogLevel.Trace, LogLevel.Debug, LogLevel.Info, LogLevel.Warning, LogLevel.Error].indexOf(level);
					queue = queue.then(async () => {
						if (controller.signal.aborted) return;
						await this.api.invoke({ extensionId, incarnation, activationGeneration, registrationId: registration.registrationId, operation: 'outputEvent', payload: { channelId, level: numericLevel }, deadlineUnixMillis: Date.now() + this.invocationTimeoutMillis }, controller.signal);
					}).catch(error => { if (!controller.signal.aborted) this.fleetOutput.appendLine({ severity: 'error', text: String(error) }); });
				};
				lifetime.add(logger.onDidChangeLogLevel(send));
				lifetime.add(channel.onDidDispose(() => this.outputLevelBindings.deleteAndDispose(identity)));
				this.outputLevelBindings.set(identity, lifetime);
				send(logger.getLevel());
			}
		}
		for (const key of this.outputLevelBindings.keys()) if (!retained.has(key)) this.outputLevelBindings.deleteAndDispose(key);
	}

	private projectNamedOutput(runtime: ExtensionHostRuntime): void {
		const previous = this.namedOutputCursors.get(runtime.id);
		const reset = previous !== undefined && (previous.activationGeneration !== runtime.activationGeneration || previous.incarnation !== runtime.incarnation);
		if (reset) this.disposeNamedOutputChannels(runtime.id);
		const initial = previous === undefined || reset;
		let sequence = reset ? 0 : previous?.sequence ?? 0;
		for (const event of runtime.outputEvents) {
			if (event.activationGeneration !== runtime.activationGeneration || event.incarnation !== runtime.incarnation || event.sequence <= sequence) continue;
			sequence = event.sequence;
			const operation = event.operation;
			const key = namedOutputKey(runtime.id, operation.channelId);
			if (operation.operation === 'create') {
				const existing = this.namedOutputChannels.get(key);
				if (existing && existing.label === operation.label && existing.kind === operation.kind) continue;
				this.namedOutputChannels.deleteAndDispose(key);
				const channel = this.outputService.createChannel({ id: `extension.${encodeURIComponent(runtime.id)}.${encodeURIComponent(operation.channelId)}`, label: operation.label, kind: operation.kind, source: 'extension', extensionId: runtime.id });
				this.namedOutputChannels.set(key, channel);
				continue;
			}
			const channel = this.namedOutputChannels.get(key);
			if (!channel) {
				this.fleetOutput?.appendLine({ severity: 'warning', category: 'output', text: `${runtime.id} emitted '${operation.operation}' for unknown Output channel '${operation.channelId}'.` });
				continue;
			}
			if (operation.operation === 'append') channel.append({ text: operation.text, severity: operation.severity, category: operation.category });
			else if (operation.operation === 'replace') channel.replace({ text: operation.text, severity: operation.severity, category: operation.category });
			else if (operation.operation === 'clear') channel.clear();
			else if (operation.operation === 'show') {
				if (!initial) channel.show({ focus: operation.preserveFocus ? 'preserve' : 'take' });
			} else {
				this.namedOutputChannels.deleteAndDispose(key);
			}
		}
		this.namedOutputCursors.set(runtime.id, { activationGeneration: runtime.activationGeneration, incarnation: runtime.incarnation, sequence });
	}

	private disposeNamedOutputChannels(extensionId: string): void {
		for (const [key, value] of this.namedOutputChannels) {
			if (value.descriptor.extensionId !== extensionId) continue;
			this.namedOutputChannels.deleteAndDispose(key);
		}
		this.namedOutputCursors.delete(extensionId);
	}

	private extensionOutput(extensionId: string): IOutputChannel {
		const existing = this.extensionOutputs.get(extensionId);
		if (existing) return existing;
		const channel = this.outputService.createChannel({ id: `extension-host.${encodeURIComponent(extensionId)}`, label: `${extensionId} (Extension Host)`, kind: 'log', source: 'extension', extensionId });
		this.extensionOutputs.set(extensionId, channel);
		return channel;
	}

}

function namedOutputKey(extensionId: string, channelId: string): string {
	return `${extensionId}\0${channelId}`;
}

function runtimeLifecycleSeverity(state: ExtensionHostRuntime['lifecycle']): OutputEntrySeverity {
	if (state === 'failed' || state === 'crashLoop') return 'error';
	if (state === 'recovering') return 'warning';
	return state === 'ready' ? 'information' : 'log';
}

function runtimeLifecycleMessage(runtime: ExtensionHostRuntime): string {
	const incarnation = runtime.incarnation === undefined ? '' : ` (incarnation ${runtime.incarnation})`;
	return `Extension Host ${runtime.lifecycle}${incarnation}.`;
}

function unsupportedLanguageIssue(runtime: ExtensionHostRuntime, registration: ExtensionHostLanguageRegistration, operations: readonly string[]): ExtensionApiIssue {
	return { extensionId: runtime.id, registrationId: registration.registrationId, message: `Language registration '${registration.registrationId}' operation(s) ${operations.join(', ')} were not projected because they do not yet have strict Workbench codecs; supported operations remain active` };
}

/** Process authority and provider data have separate lifetimes. */
function runtimeLifetimeIdentity(runtime: ExtensionHostRuntime): string {
	return JSON.stringify([
		runtime.id, runtime.version, runtime.packageDigest, runtime.runtimeApiVersion,
		runtime.activationGeneration, runtime.incarnation, runtime.lifecycle,
	]);
}

function runtimeContributionIdentity(runtime: ExtensionHostRuntime): string {
	return JSON.stringify([
		runtimeLifetimeIdentity(runtime), runtime.activation,
		// Only registrations installed by this owner affect its contribution batch.
		// Mutable SCM/status/output snapshots are reconciled by their own owners.
		runtime.registrations.filter(ownsExecutableContribution),
	]);
}

type ExecutableRegistration = Extract<ExtensionHostRegistration, {
	kind:
	'command' | 'languageProvider' | 'taskProvider' | 'testProfileProvider' | 'debugAdapter' |
	'debugConfigurationProvider' | 'debugAdapterTracker' | 'remoteConnectionResolver' |
	'terminalProfileProvider' | 'terminalEnvironment' | 'terminalLinkProvider' | 'terminalCompletionProvider' | 'terminalQuickFixProvider';
}>;

function ownsExecutableContribution(registration: ExtensionHostRegistration): registration is ExecutableRegistration {
	switch (registration.kind) {
		case 'command': case 'languageProvider': case 'taskProvider': case 'testProfileProvider':
		case 'debugAdapter': case 'debugConfigurationProvider': case 'debugAdapterTracker':
		case 'remoteConnectionResolver': case 'terminalProfileProvider': case 'terminalEnvironment': case 'terminalLinkProvider': case 'terminalCompletionProvider': case 'terminalQuickFixProvider':
			return true;
		case 'outputEvents': case 'remoteAuthorityResolver': case 'workspaceEvents': case 'statusBar':
		case 'sourceControl': case 'textDocumentEvents': case 'taskEvents': case 'debugEvents':
		case 'customTextEditor': case 'dataChannel': case 'speechProvider': case 'linkPresentationProvider': case 'externalUriOpener':
		case 'terminalPty': case 'treeDataProvider':
			return false;
	}
}

function retireExtensionContributions(previous: ExtensionContributionSet, current: ExtensionContributionSet | undefined, reason: unknown): void {
	if (previous.controller !== current?.controller) previous.controller.abort(reason);
	for (const [id, lifetime] of previous.registrations) {
		if (lifetime !== current?.registrations.get(id)) lifetime.controller.abort(reason);
	}
}

function sameContributions(previous: readonly unknown[] | undefined, current: readonly unknown[]): boolean {
	return previous !== undefined && previous.length === current.length && current.every((value, index) => value === previous[index]);
}

type MutableLanguageBatch = { -readonly [K in keyof Required<LanguageProviderBatch>]: NonNullable<LanguageProviderBatch[K]>[number][]; };

function mutableLanguageBatch(): MutableLanguageBatch {
	return {
		documentHighlights: [],
		completions: [],
		hovers: [],
		formatting: [],
		inlayHints: [],
		linkedEditing: [],
		parameterHints: [],
		syntax: [],
		workspaceSymbols: [],
		definitions: [],
		references: [],
		renames: [],
		documentSymbols: [],
		foldingRanges: [],
		documentLinks: [],
		codeActions: [],
		selectionRanges: [],
	};
}

function appendLanguageBatch(target: MutableLanguageBatch, source: LanguageProviderBatch): void {
	target.completions.push(...(source.completions ?? []));
	target.hovers.push(...(source.hovers ?? []));
	target.formatting.push(...(source.formatting ?? []));
	target.inlayHints.push(...(source.inlayHints ?? []));
	target.linkedEditing.push(...(source.linkedEditing ?? []));
	target.parameterHints.push(...(source.parameterHints ?? []));
	target.documentHighlights.push(...(source.documentHighlights ?? []));
	target.syntax.push(...(source.syntax ?? []));
	target.workspaceSymbols.push(...(source.workspaceSymbols ?? []));
	target.definitions.push(...(source.definitions ?? []));
	target.references.push(...(source.references ?? []));
	target.renames.push(...(source.renames ?? []));
	target.documentSymbols.push(...(source.documentSymbols ?? []));
	target.foldingRanges.push(...(source.foldingRanges ?? []));
	target.documentLinks.push(...(source.documentLinks ?? []));
	target.codeActions.push(...(source.codeActions ?? []));
	target.selectionRanges.push(...(source.selectionRanges ?? []));
}

function freezeLanguageBatch(value: MutableLanguageBatch): Required<LanguageProviderBatch> {
	return Object.freeze({
		documentHighlights: Object.freeze(value.documentHighlights),
		syntax: Object.freeze(value.syntax),
		workspaceSymbols: Object.freeze(value.workspaceSymbols),
		completions: Object.freeze(value.completions),
		hovers: Object.freeze(value.hovers),
		formatting: Object.freeze(value.formatting),
		inlayHints: Object.freeze(value.inlayHints),
		linkedEditing: Object.freeze(value.linkedEditing),
		parameterHints: Object.freeze(value.parameterHints),
		definitions: Object.freeze(value.definitions),
		references: Object.freeze(value.references),
		renames: Object.freeze(value.renames),
		documentSymbols: Object.freeze(value.documentSymbols),
		foldingRanges: Object.freeze(value.foldingRanges),
		documentLinks: Object.freeze(value.documentLinks),
		codeActions: Object.freeze(value.codeActions),
		selectionRanges: Object.freeze(value.selectionRanges),
	});
}

function combineSignals(first: AbortSignal, second: AbortSignal): { readonly signal: AbortSignal; dispose(): void; } {
	const controller = new AbortController();
	const abortFirst = (): void => controller.abort(first.reason);
	const abortSecond = (): void => controller.abort(second.reason);
	if (first.aborted) abortFirst();
	else first.addEventListener('abort', abortFirst, { once: true });
	if (second.aborted) abortSecond();
	else second.addEventListener('abort', abortSecond, { once: true });
	return {
		signal: controller.signal,
		dispose: () => {
			first.removeEventListener('abort', abortFirst);
			second.removeEventListener('abort', abortSecond);
		},
	};
}
