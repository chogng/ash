import { localize } from '../../../../nls.js';
import { TaskQueue } from '../../../../base/common/async.js';
import { Emitter } from '../../../../base/common/event.js';
import { editJsonObjectProperty, parseJsonDocument } from '../../../../base/common/json.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { extUriBiasedIgnorePathCase, extUriIgnorePathCase } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { TernarySearchTree } from '../../../../base/common/ternarySearchTree.js';
import { WellDefinedPrefixTree } from '../../../../base/common/prefixTree.js';
import { equals } from '../../../../base/common/objects.js';
import { CancellationError, isCancellationError } from '../../../../base/common/errors.js';
import { ConfigurationModel, ConfigurationModelParser, UserSettings } from '../../../../platform/configuration/common/configurationModels.js';
import { ConfigurationTarget, getConfigurationValue, isConfigurationOverrides, isConfigurationUpdateOverrides, withOverrideIdentifiers, type IConfigurationChange, type IConfigurationChangeEvent, type IConfigurationData, type IConfigurationModel, type IConfigurationOverrides, type IConfigurationService, type IConfigurationUpdateOptions, type IConfigurationUpdateOverrides, type IConfigurationValue } from '../../../../platform/configuration/common/configuration.js';
import { Extensions as ConfigurationExtensions, type IConfigurationRegistry, type IRegisteredConfiguration, ConfigurationScope, keyFromOverrideIdentifiers, overrideIdentifiersFromKey } from '../../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { ILogService, NullLoggerService } from '../../../../platform/log/common/log.js';
import { WorkbenchState, workbenchStateFromWorkspace, workspaceFromIdentifier, type IAnyWorkspaceIdentifier, type IWorkspace, type IWorkspaceChangeEvent, type IWorkspaceFoldersChangeEvent, type IWorkspaceContextService, type IWorkspaceFolder } from '../../../../platform/workspace/common/workspace.js';
import { IFileService, FileSystemProviderErrorCode, toFileSystemProviderErrorCode, type IFileContent } from '../../../../platform/files/common/files.js';
import { IUserDataProfileService } from '../../userDataProfile/common/userDataProfile.js';
import { dirname } from '../../../../base/common/resources.js';
import { NullPolicyService, type IPolicyService } from '../../../../platform/policy/common/policy.js';
import { PolicyConfiguration } from '../../../../platform/configuration/common/configurations.js';
import { FolderConfiguration, WorkspaceConfiguration, migrateSettings } from './configuration.js';
import type { IWorkingCopyService } from '../../workingCopy/common/workingCopyService.js';

const configurationModelLog = new NullLoggerService();

export interface WorkspaceServiceOptions {
	readonly workspace?: IAnyWorkspaceIdentifier | IWorkspace;
	readonly initialWorkspaceReady?: Promise<void>;
	readonly initialConfiguration?: IConfigurationModel;
	readonly registry?: IConfigurationRegistry;
	readonly onError?: (error: unknown) => void;
	readonly defaults?: ReadonlyMap<string, unknown>;
	readonly readOnlyKeys?: ReadonlySet<string>;
}

interface ConfigurationOverrideBlock {
	readonly key: string;
	readonly identifiers: readonly string[];
	readonly values: ReadonlyMap<string, unknown>;
}

export class WorkspaceService extends Disposable implements IConfigurationService, IWorkspaceContextService {
	readonly _serviceBrand = undefined;

	private readonly userSettings: UserSettings;
	private readonly userWrites = new TaskQueue();
	private readonly settingsResource: URI;
	protected readonly registry: IConfigurationRegistry;
	private readonly onError: (error: unknown) => void;
	private readonly defaults: ReadonlyMap<string, unknown>;
	private readonly readOnlyKeys: ReadonlySet<string>;
	private readonly changeEmitter = this._register(new Emitter<IConfigurationChangeEvent>());
	private defaultConfiguration = ConfigurationModel.createEmptyModel(configurationModelLog);
	private userConfiguration = this.defaultConfiguration;
	private effectiveConfiguration = this.defaultConfiguration;
	private consolidated: { base: ConfigurationModel; workspace: ConfigurationModel; policy: ConfigurationModel; read: ReturnType<typeof scopedConfigurationReader>; } | undefined;
	private workspaceConfiguration = this.defaultConfiguration;
	private policyConfiguration = this.defaultConfiguration;
	private readonly folderConfigurations = new Map<string, { root: URI; resource: FolderConfiguration; model: ConfigurationModel; }>();
	private readonly workspaceResources = this._register(new DisposableStore());
	private workspaceResource: WorkspaceConfiguration | FolderConfiguration | undefined;
	private workspaceInitialized = false;
	private workspace: IWorkspace;
	private readonly initialWorkspaceReady: Promise<void> | undefined;
	private workspaceFolders: TernarySearchTree<URI, IWorkspaceFolder>;
	private readonly workspaceChanged = this._register(new Emitter<IWorkspaceChangeEvent>());
	readonly onDidChangeWorkspace = this.workspaceChanged.event;
	private readonly foldersChanged = this._register(new Emitter<IWorkspaceFoldersChangeEvent>());
	readonly onDidChangeWorkspaceFolders = this.foldersChanged.event;
	private readonly workbenchStateChanged = this._register(new Emitter<WorkbenchState>());
	readonly onDidChangeWorkbenchState = this.workbenchStateChanged.event;
	private readonly workspaceNameChanged = this._register(new Emitter<void>());
	readonly onDidChangeWorkspaceName = this.workspaceNameChanged.event;
	private workspaceLoad: Promise<void> = Promise.resolve();
	private loadedWorkspace: IWorkspace | undefined;
	private stopped = false;
	private workingCopies: IWorkingCopyService | undefined;
	private document = ConfigurationModel.createEmptyModel(configurationModelLog);

	protected readonly configurationChanges = this.changeEmitter.event;
	readonly onDidChangeConfiguration = this.configurationChanges;

	constructor(
		options: WorkspaceServiceOptions = {},
		@IFileService private readonly userFiles: IFileService,
		@ILogService log: ILogService,
		@IUserDataProfileService profile: IUserDataProfileService,
	) {
		super();
		this.workspace = resolveWorkspace(options.workspace ?? { id: 'empty-window' });
		this.initialWorkspaceReady = options.initialWorkspaceReady;
		this.workspaceFolders = indexWorkspaceFolders(this.workspace);
		this.settingsResource = profile.currentProfile.settingsResource;
		this.userSettings = this._register(new UserSettings(
			this.settingsResource, {}, extUriBiasedIgnorePathCase, userFiles, log, file => this.migrateUserSettings(file),
		));
		this.registry = options.registry ?? Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration);
		this.defaults = options.defaults ?? new Map();
		this.readOnlyKeys = options.readOnlyKeys ?? new Set();
		this.onError = options.onError ?? (error => console.error('Failed to apply configuration', error));
		if (options.initialConfiguration) {
			const initial = options.initialConfiguration;
			this.document = new ConfigurationModel(initial.contents, initial.keys, initial.overrides, initial.raw, configurationModelLog);
		}
		this.rebuildValues();
		this._register(this.registry.onDidUpdateConfiguration(event => {
			const previous = this.state();
			this.rebuildValues();
			this.changeEmitter.fire(configurationChangeEvent({ keys: [...event.properties], overrides: [] }, previous, this.state(), ConfigurationTarget.DEFAULT));
		}));
		this._register(this.userSettings.onDidChange(() => {
			try {
				this.applyConfiguration(this.userSettings.reparse());
			} catch (error) {
				if (!this.stopped) {
					this.onError(error);
				}
			}
		}));
	}

	async getCompleteWorkspace(): Promise<IWorkspace> {
		await this.initialWorkspaceReady;
		return this.getWorkspace();
	}

	getWorkspace(): IWorkspace {
		return this.workspace;
	}

	getWorkbenchState(): WorkbenchState {
		return workbenchStateFromWorkspace(this.workspace);
	}

	getWorkspaceFolder(resource: URI): IWorkspaceFolder | null {
		return this.workspaceFolders.findSubstr(extUriBiasedIgnorePathCase.normalizePath(resource)) ?? null;
	}

	/** Publishes one immutable snapshot of the workspace accepted by this window's host. */
	updateWorkspace(next: IAnyWorkspaceIdentifier | IWorkspace): void {
		const workspace = resolveWorkspace(next);
		const previous = this.workspace;
		if (sameWorkspace(previous, workspace)) return;
		const workspaceFolders = indexWorkspaceFolders(workspace);
		this.workspace = workspace;
		this.workspaceFolders = workspaceFolders;
		// Every listener observes the same immutable committed snapshot. Granular
		// events describe that commit; they never maintain a second folder list.
		const previousState = workbenchStateFromWorkspace(previous);
		if (previousState !== this.getWorkbenchState()) this.workbenchStateChanged.fire(this.getWorkbenchState());
		if (previous.id !== workspace.id || previous.name !== workspace.name || previous.configuration?.toString() !== workspace.configuration?.toString()) this.workspaceNameChanged.fire();
		const before = new Map(previous.folders.map(folder => [folder.id, folder]));
		const after = new Map(workspace.folders.map(folder => [folder.id, folder]));
		const added = workspace.folders.filter(folder => !before.has(folder.id));
		const removed = previous.folders.filter(folder => !after.has(folder.id));
		const changed = workspace.folders.filter(folder => {
			const old = before.get(folder.id);
			return old && (old.index !== folder.index || old.name !== folder.name || old.uri.toString() !== folder.uri.toString());
		});
		if (added.length || removed.length || changed.length) this.foldersChanged.fire({ added, removed, changed });
		this.workspaceChanged.fire({ previous, workspace });
	}

	/** Attach file and policy owners before restoring editors. */
	async initialize(files: IFileService, policies: IPolicyService = new NullPolicyService(), workingCopies?: IWorkingCopyService): Promise<void> {
		if (this.workspaceInitialized) throw new Error('Workspace service is already initialized');
		this.workspaceInitialized = true;
		const workspace = this;
		this.workingCopies = workingCopies;
		const policy = this._register(new PolicyConfiguration(this.registry, policies, configurationModelLog, this.onError));
		this._register(policy.onDidChangeConfiguration(model => {
			const previous = this.state();
			this.policyConfiguration = model;
			this.fireLayerChange(previous, ConfigurationTarget.DEFAULT);
		}));
		const loadWorkspace = (): Promise<void> => {
			const previous = this.state();
			this.workspaceResources.clear();
			this.folderConfigurations.clear();
			this.workspaceResource = undefined;
			this.workspaceConfiguration = ConfigurationModel.createEmptyModel(configurationModelLog);
			const current = workspace.getWorkspace();
			// A previous configuration read can fail after the host revokes its old
			// workspace file. It must not report an error against the replacement.
			const reportError = (error: unknown): void => {
				if (!this.stopped && workspace.getWorkspace() === current && !isCancellationError(error)) this.onError(error);
			};
			if (current.configuration) {
				this.workspaceResource = this.workspaceResources.add(new WorkspaceConfiguration(current.configuration, files, reportError));
			} else if (workspace.getWorkbenchState() === WorkbenchState.FOLDER && current.folders[0]) {
				this.workspaceResource = this.workspaceResources.add(new FolderConfiguration(URI.joinPath(current.folders[0].uri, '.vscode', 'settings.json'), files, reportError));
			}
			if (this.workspaceResource) {
				this.workspaceResources.add(this.workspaceResource.onDidUpdateConfiguration(() => this.updateWorkspaceModels(ConfigurationTarget.WORKSPACE)));
			}
			if (current.configuration) {
				for (const folder of current.folders) {
					const resource = this.workspaceResources.add(new FolderConfiguration(URI.joinPath(folder.uri, '.vscode', 'settings.json'), files, reportError));
					this.folderConfigurations.set(folder.uri.toString(), { root: folder.uri, resource, model: ConfigurationModel.createEmptyModel(configurationModelLog) });
					this.workspaceResources.add(resource.onDidUpdateConfiguration(() => this.updateWorkspaceModels(ConfigurationTarget.WORKSPACE_FOLDER)));
				}
			}
			const resources = [this.workspaceResource, ...[...this.folderConfigurations.values()].map(folder => folder.resource)].filter(resource => resource !== undefined);
			if (!resources.length) this.loadedWorkspace = current;
			this.fireLayerChange(previous, ConfigurationTarget.WORKSPACE);
			return Promise.all(resources.map(resource => resource.loadConfiguration().catch(reportError))).then(() => {
				if (this.workspace === current) this.loadedWorkspace = current;
			});
		};
		this._register(workspace.onDidChangeWorkspace(() => { this.workspaceLoad = loadWorkspace(); }));
		this.workspaceLoad = loadWorkspace();
		await Promise.all([this.workspaceLoad, policy.initialize(), this.reloadUserConfiguration()]);
		await this.waitForWorkspace();
	}

	getConfigurationData(): IConfigurationData {
		return Object.freeze({
			defaults: this.defaultConfiguration.toJSON(),
			policy: this.policyConfiguration.toJSON(),
			application: emptyConfigurationModel(),
			userLocal: this.userConfiguration.toJSON(),
			userRemote: emptyConfigurationModel(),
			workspace: this.workspaceConfiguration.toJSON(),
			folders: [...this.folderConfigurations.values()].map(folder => [folder.root.toJSON(), folder.model.toJSON()] as [ReturnType<URI['toJSON']>, IConfigurationModel]),
		});
	}

	getValue<T>(): T;
	getValue<T>(section: string): T;
	getValue<T>(overrides: IConfigurationOverrides): T;
	getValue<T>(section: string, overrides: IConfigurationOverrides): T;
	getValue<T>(sectionOrOverrides?: unknown, overrides?: unknown): T {
		const section = typeof sectionOrOverrides === 'string' ? sectionOrOverrides : undefined;
		if (sectionOrOverrides === undefined && overrides !== undefined) throw new TypeError('Configuration overrides require a configuration section');
		const resolvedOverrides = section === undefined ? sectionOrOverrides : overrides;
		if (resolvedOverrides !== undefined && !isConfigurationOverrides(resolvedOverrides)) throw new TypeError('Configuration overrides are invalid');
		// Reads use the current configuration domain; the resource identifies the consumer, not a write target.
		if (section !== undefined) return this.resolveSection(section, resolvedOverrides) as T;
		const result: Record<string, unknown> = {};
		for (const key of new Set(Object.values(this.keys()).flat())) {
			const value = this.resolveSection(key, resolvedOverrides);
			if (value !== undefined) setConfigurationValue(result, key, value);
		}
		return result as T;
	}

	updateValue(key: string, value: unknown): Promise<void>;
	updateValue(key: string, value: unknown, target: ConfigurationTarget): Promise<void>;
	updateValue(key: string, value: unknown, overrides: IConfigurationOverrides | IConfigurationUpdateOverrides): Promise<void>;
	updateValue(key: string, value: unknown, overrides: IConfigurationOverrides | IConfigurationUpdateOverrides, target: ConfigurationTarget, options?: IConfigurationUpdateOptions): Promise<void>;
	async updateValue(key: string, value: unknown, arg3?: unknown, arg4?: unknown, _options?: IConfigurationUpdateOptions): Promise<void> {
		const workspace = this.workspace;
		const configuration = this.requireConfiguration(key);
		if (this.isReadOnly(key)) throw new Error(localize('configuration.readOnly', 'Setting {0} is read-only in this window.', key));
		const { identifiers, overrides, target: requested } = parseUpdateArguments(arg3, arg4);
		const needsWorkspace = requested === undefined ? supportsTarget(configuration, ConfigurationTarget.WORKSPACE)
			: requested === ConfigurationTarget.WORKSPACE || requested === ConfigurationTarget.WORKSPACE_FOLDER;
		if (!this.workspaceInitialized) {
			assertNoResourceOverride(overrides, 'Workbench configuration');
			if (requested !== undefined && needsWorkspace) throw new Error(`Unable to write ${key} to target ${requested}.`);
		} else if (needsWorkspace && this.loadedWorkspace !== workspace) {
			await this.waitForWorkspace();
			if (workspace !== this.workspace) throw new CancellationError();
		}
		// Pin profile writes before reading settings. A window preference may have a workspace override.
		const unoverriddenWindowSetting = (configuration.scope ?? ConfigurationScope.WINDOW) === ConfigurationScope.WINDOW
			&& !overrides?.resource && !identifiers.length && this.workspaceConfiguration.getValue(key) === undefined;
		const target = requested ?? (!needsWorkspace || unoverriddenWindowSetting ? ConfigurationTarget.USER_LOCAL : undefined);
		const checkWritable = () => {
			if (this.stopped || this.registry.getConfiguration(key) !== configuration) throw new CancellationError();
			if (workspace !== this.workspace && target !== ConfigurationTarget.USER && target !== ConfigurationTarget.USER_LOCAL) throw new CancellationError();
			if (this.policyConfiguration.getValue(key) !== undefined) throw new Error(localize('configuration.policyReadOnly', 'Setting {0} is controlled by administrator policy.', key));
		};
		checkWritable();
		if (target !== undefined && ![ConfigurationTarget.USER, ConfigurationTarget.USER_LOCAL, ConfigurationTarget.WORKSPACE, ConfigurationTarget.WORKSPACE_FOLDER].includes(target)) throw new Error(`Unable to write ${key} to target ${target}.`);
		if (identifiers.length && configuration.scope !== undefined && configuration.scope !== ConfigurationScope.LANGUAGE_OVERRIDABLE) { throw new TypeError(localize('configuration.languageScopeError', 'Setting {0} does not support language overrides', key)); }
		const parsed = value === undefined ? undefined : configuration.parse(value);
		let serialized = parsed === undefined ? undefined : configuration.serialize(parsed);
		if (serialized === undefined && value !== undefined) throw new TypeError(`Configuration key '${key}' did not serialize to JSON`);
		await this.reloadUserConfiguration();
		// Never infer a workspace or folder target from a replacement workspace.
		checkWritable();
		const inspection = this.inspect(key, { resource: overrides?.resource, overrideIdentifier: identifiers[0] });
		const defined = [
			...(inspection.workspaceFolderValue === undefined ? [] : [ConfigurationTarget.WORKSPACE_FOLDER]),
			...(inspection.workspaceValue === undefined ? [] : [ConfigurationTarget.WORKSPACE]),
			...(inspection.userValue === undefined ? [] : [ConfigurationTarget.USER_LOCAL]),
		];
		const targets = target === undefined ? value === undefined ? defined : [defined[0] ?? ConfigurationTarget.USER_LOCAL] : [target];
		const matchesDefault = identifiers.length
			? identifiers.every(identifier => equals(parsed, this.defaultConfiguration.override(identifier).getValue(key)))
			: equals(parsed, this.defaultConfiguration.getValue(key));
		if (targets.length === 1 && (targets[0] === ConfigurationTarget.USER || targets[0] === ConfigurationTarget.USER_LOCAL) && matchesDefault) serialized = undefined;
		// Resolve all resources and validate all scopes before any removal crosses multiple targets.
		const writes = targets.map(target => {
			this.validateTargetScope(configuration, target);
			const resource = target === ConfigurationTarget.WORKSPACE ? this.workspaceResource
				: target === ConfigurationTarget.WORKSPACE_FOLDER ? this.folderResource(overrides?.resource) : undefined;
			if ((target === ConfigurationTarget.WORKSPACE || target === ConfigurationTarget.WORKSPACE_FOLDER) && !resource) throw new Error(localize('configuration.missingTarget', 'No settings resource is available for target {0}.', target));
			return { resource, settingsResource: resource?.resource ?? this.settingsResource };
		});
		if (!_options?.handleDirtyFile) {
			for (const { settingsResource } of writes) {
				if (this.workingCopies?.get(settingsResource).some(copy => copy.isDirty)) {
					throw new Error(localize('configuration.dirtyResource', 'Save or revert unsaved changes in {0} before updating settings.', settingsResource.toString()));
				}
			}
		}
		const write = async ({ resource, settingsResource }: typeof writes[number]) => {
			checkWritable();
			for (const copy of this.workingCopies?.get(settingsResource) ?? []) {
				if (!copy.isDirty) continue;
				if (_options?.handleDirtyFile === 'save') await copy.save(new AbortController().signal);
				else if (_options?.handleDirtyFile === 'revert') await copy.revert(new AbortController().signal);
				else throw new Error(localize('configuration.dirtyResource', 'Save or revert unsaved changes in {0} before updating settings.', settingsResource.toString()));
			}
			const transform = (source: string): string => editSetting(source, key, serialized, identifiers);
			if (resource) await resource.write(transform);
			else await this.writeUserSetting(transform);
		};
		// Workspace files own their queues. All user keys share a single settings file and revision.
		for (const entry of writes) {
			if (entry.resource) await write(entry);
			else await this.userWrites.schedule(() => write(entry));
		}
	}

	inspect<T>(key: string, overrides?: IConfigurationOverrides): IConfigurationValue<Readonly<T>> {
		if (overrides !== undefined && !isConfigurationOverrides(overrides)) throw new TypeError('Configuration overrides are invalid');
		this.requireConfiguration(key);
		const defaultValue = (overrides?.overrideIdentifier ? this.defaultConfiguration.override(overrides.overrideIdentifier) : this.defaultConfiguration).getValue<Readonly<T>>(key);
		const base = this.userConfiguration.getValue<Readonly<T>>(key);
		const hasBase = base !== undefined;
		const override = overrides?.overrideIdentifier
			? this.userConfiguration.getOverrideValue<Readonly<T>>(key, overrides.overrideIdentifier) : undefined;
		const hasOverride = override !== undefined;
		const userLocalValue = overrides?.overrideIdentifier
			? this.userConfiguration.override(overrides.overrideIdentifier).getValue<Readonly<T>>(key) : base;
		const overrideEntries = this.userConfiguration.overrides
			.filter(block => block.keys.includes(key))
			.map(block => Object.freeze({
				identifiers: block.identifiers,
				value: getConfigurationValue<Readonly<T>>(block.contents, key)!,
			}));
		const userLocal = hasBase || hasOverride || overrideEntries.length > 0
			? Object.freeze({
				...(hasBase ? { value: base } : {}),
				...(hasOverride ? { override } : {}),
				...(overrideEntries.length > 0 ? { overrides: overrideEntries } : {}),
			})
			: undefined;
		return Object.freeze(withOverrideIdentifiers<Readonly<T>>({
			defaultValue,
			...(userLocalValue === undefined ? {} : { userValue: userLocalValue, userLocalValue }),
			value: this.resolveSection(key, overrides) as Readonly<T>,
			default: Object.freeze({ value: defaultValue }),
			...(userLocal === undefined ? {} : { user: userLocal, userLocal }),
			...inspectModel<T>('workspace', this.workspaceConfiguration, key, overrides),
			...inspectModel<T>('workspaceFolder', this.folderModel(overrides?.resource), key, overrides),
			...(this.policyConfiguration.getValue(key) === undefined ? {} : { policyValue: this.policyConfiguration.getValue<Readonly<T>>(key), policy: { value: this.policyConfiguration.getValue<Readonly<T>>(key) } }),
		}));
	}

	async reloadConfiguration(target?: ConfigurationTarget | IWorkspaceFolder): Promise<void> {
		await this.waitForWorkspace();
		if (!this.workspaceInitialized && (target === ConfigurationTarget.WORKSPACE || target === ConfigurationTarget.WORKSPACE_FOLDER || typeof target === 'object')) throw new Error(`Unable to reload workbench configuration target ${typeof target === 'number' ? target : 'workspace folder'}.`);
		if (target === undefined || target === ConfigurationTarget.USER || target === ConfigurationTarget.USER_LOCAL) await this.reloadUserConfiguration();
		if (target === undefined || target === ConfigurationTarget.DEFAULT) {
			const previous = this.state();
			this.rebuildValues();
			this.fireLayerChange(previous, ConfigurationTarget.DEFAULT);
		}
		if (target === undefined || target === ConfigurationTarget.WORKSPACE) await this.workspaceResource?.loadConfiguration();
		if (target === undefined || target === ConfigurationTarget.WORKSPACE_FOLDER) await Promise.all([...this.folderConfigurations.values()].map(folder => folder.resource.loadConfiguration()));
		if (typeof target === 'object') await this.folderResource(target.uri)?.loadConfiguration();
		else if (target !== undefined && ![ConfigurationTarget.DEFAULT, ConfigurationTarget.USER, ConfigurationTarget.USER_LOCAL, ConfigurationTarget.WORKSPACE, ConfigurationTarget.WORKSPACE_FOLDER].includes(target)) throw new Error(`Unable to reload workbench configuration target ${target}.`);
	}

	private async reloadUserConfiguration(): Promise<void> {
		if (!this.stopped) {
			this.applyConfiguration(await this.userSettings.loadConfiguration());
		}
	}

	private async migrateUserSettings(file: IFileContent): Promise<string> {
		const output = await migrateSettings(file.content, this.onError);
		if (this.stopped || output === file.content) {
			return file.content;
		}
		if (this.workingCopies?.get(this.settingsResource).some(copy => copy.isDirty)) {
			throw new Error(localize('configuration.dirtyResource', 'Save or revert unsaved changes in {0} before updating settings.', this.settingsResource.toString()));
		}
		this.parseResourceSource(output);
		await this.userFiles.writeFile({ resource: this.settingsResource, content: output, expectedRevision: file.revision }, { create: true, overwrite: true });
		return output;
	}

	private async waitForWorkspace(): Promise<void> {
		// Selection can replace the load while callers await it; readiness follows the current owner.
		while (!this.stopped) {
			const loading = this.workspaceLoad;
			await loading;
			if (loading === this.workspaceLoad) return;
		}
	}

	keys(): { default: string[]; policy: string[]; user: string[]; workspace: string[]; workspaceFolder: string[]; memory?: string[]; } {
		return {
			default: [...this.registry.getConfigurations()],
			policy: this.policyConfiguration.keys,
			user: this.userConfiguration.keys,
			workspace: this.workspaceConfiguration.keys,
			workspaceFolder: [...new Set([...this.folderConfigurations.values()].flatMap(folder => folder.model.keys))],
			memory: [],
		};
	}

	protected resolveSection(section: string, overrides?: IConfigurationOverrides): unknown {
		const base = this.effectiveConfiguration, workspace = this.workspaceConfiguration, policy = this.policyConfiguration;
		// Layers are immutable snapshots. Compare their identities so that synchronous
		// readers inside change events also see the new configuration.
		if (!this.consolidated || this.consolidated.base !== base || this.consolidated.workspace !== workspace || this.consolidated.policy !== policy) {
			this.consolidated = { base, workspace, policy, read: scopedConfigurationReader(base.merge(workspace), policy) };
		}
		const resource = overrides?.resource;
		const folder = resource ? matchingFolder(this.folderConfigurations.values(), resource) : undefined;
		return this.consolidated.read(folder?.model, overrides?.overrideIdentifier).getValue(section);
	}

	private async writeUserSetting(transform: (source: string) => string): Promise<void> {
		let source = '{}\n';
		let revision: string | undefined;
		try {
			const file = await this.userFiles.readFile(this.settingsResource);
			source = file.content;
			revision = file.revision;
		} catch (error) {
			if (toFileSystemProviderErrorCode(error as Error) !== FileSystemProviderErrorCode.FileNotFound) throw error;
		}
		const output = transform(source);
		this.parseResourceSource(output);
		if (source !== output) {
			await this.userFiles.createDirectory(dirname(this.settingsResource));
			await this.userFiles.writeFile({ resource: this.settingsResource, content: output, expectedRevision: revision }, { create: true, overwrite: revision !== undefined });
		}
		await this.reloadUserConfiguration();
	}

	private applyConfiguration(document: ConfigurationModel): void {
		if (this.stopped || equals(this.document.toJSON(), document.toJSON())) return;
		for (const [key, value] of Object.entries(configurationValues(document))) {
			if (!this.isReadOnly(key)) this.validateRegisteredValue(key, value);
		}
		for (const block of configurationOverrideValues(document)) {
			for (const [key, value] of Object.entries(block.values)) {
				if (!this.isReadOnly(key)) this.validateRegisteredValue(key, value);
			}
		}
		const previous = this.state();
		const documentChange = changedConfiguration(this.document, document);
		const change: IConfigurationChange = {
			keys: documentChange.keys.filter(key => !this.isReadOnly(key)),
			overrides: documentChange.overrides.map(([identifier, keys]): [string, string[]] => [identifier, keys.filter(key => !this.isReadOnly(key))]).filter(([, keys]) => keys.length > 0),
		};
		this.document = document;
		this.rebuildValues();
		if (change.keys.length || change.overrides.length) this.changeEmitter.fire(configurationChangeEvent(change, previous, this.state()));
	}

	private rebuildValues(): void {
		const defaults = new Map<string, unknown>();
		const configuredValues = new Map<string, unknown>();
		const overrideBlocks: ConfigurationOverrideBlock[] = [];
		const configured = configurationValues(this.document);
		// Language servers interpret their own namespaces. Retain JSON settings even when
		// their provider has no Workbench schema; registered settings still own validation.
		for (const [key, value] of Object.entries(configured)) {
			if (!this.registry.getConfiguration(key) && !this.isReadOnly(key)) configuredValues.set(key, value);
		}
		for (const configuration of this.registry.getRegisteredConfigurations()) {
			defaults.set(configuration.key, this.defaultValue(configuration));
			const candidate = configured[configuration.key];
			if (candidate === undefined || this.isReadOnly(configuration.key)) {
				continue;
			}
			const value = this.parseConfigurationValue(configuration, candidate);
			configuredValues.set(configuration.key, value);
		}
		for (const entry of configurationOverrideValues(this.document)) {
			const blockValues = new Map<string, unknown>();
			for (const [key, candidate] of Object.entries(entry.values)) {
				const configuration = this.registry.getConfiguration(key);
				if (!this.isReadOnly(key)) {
					if (configuration?.scope !== undefined && configuration.scope !== ConfigurationScope.LANGUAGE_OVERRIDABLE) {
						this.onError(new TypeError(localize('configuration.languageScopeError', 'Setting {0} does not support language overrides', key)));
						continue;
					}
					blockValues.set(key, configuration ? this.parseConfigurationValue(configuration, candidate) : candidate);
				}
			}
			if (blockValues.size === 0) continue;
			overrideBlocks.push({ key: entry.key, identifiers: [...entry.identifiers], values: blockValues });
		}
		for (const [key, override] of this.registry.getConfigurationDefaultsOverrides()) {
			if (!this.defaults.has(key)) defaults.set(key, override.value);
		}
		this.defaultConfiguration = configurationModel(defaults);
		this.userConfiguration = configurationModel(configuredValues, overrideBlocks);
		this.effectiveConfiguration = this.defaultConfiguration.merge(this.userConfiguration);
		this.workspaceConfiguration = this.modelFor(this.workspaceResource?.getConfiguration(), ConfigurationTarget.WORKSPACE);
		for (const folder of this.folderConfigurations.values()) folder.model = this.modelFor(folder.resource.getConfiguration(), ConfigurationTarget.WORKSPACE_FOLDER);
	}

	private modelFor(document: ConfigurationModel | undefined, target: ConfigurationTarget): ConfigurationModel {
		if (!document) return ConfigurationModel.createEmptyModel(configurationModelLog);
		const values = new Map<string, unknown>();
		const blocks: ConfigurationOverrideBlock[] = [];
		const parse = (key: string, candidate: unknown, language: boolean): unknown => {
			const setting = this.registry.getConfiguration(key);
			if (this.isReadOnly(key)) return undefined;
			if (!setting) return candidate;
			if (!supportsTarget(setting, target)) return undefined;
			if (language && setting.scope !== ConfigurationScope.LANGUAGE_OVERRIDABLE) return undefined;
			try { return setting.parse(candidate); }
			catch (error) { this.onError(error); return undefined; }
		};
		for (const [key, candidate] of Object.entries(configurationValues(document))) {
			const value = parse(key, candidate, false);
			if (value !== undefined) values.set(key, value);
		}
		for (const block of configurationOverrideValues(document)) {
			const values = new Map<string, unknown>();
			for (const [key, candidate] of Object.entries(block.values)) {
				const value = parse(key, candidate, true);
				if (value !== undefined) values.set(key, value);
			}
			if (values.size) blocks.push({ key: block.key, identifiers: block.identifiers, values });
		}
		return configurationModel(values, blocks);
	}

	private state(): ConfigurationState {
		return {
			base: this.effectiveConfiguration, workspace: this.workspaceConfiguration, policy: this.policyConfiguration,
			folders: [...this.folderConfigurations.values()].map(folder => ({ root: folder.root, model: folder.model })),
		};
	}

	private updateWorkspaceModels(target: ConfigurationTarget): void {
		const previous = this.state();
		this.workspaceConfiguration = this.modelFor(this.workspaceResource?.getConfiguration(), ConfigurationTarget.WORKSPACE);
		for (const folder of this.folderConfigurations.values()) folder.model = this.modelFor(folder.resource.getConfiguration(), ConfigurationTarget.WORKSPACE_FOLDER);
		this.fireLayerChange(previous, target);
	}

	private fireLayerChange(previous: ConfigurationState, target: ConfigurationTarget): void {
		if (this.stopped) return;
		const current = this.state();
		// Switching between projects without settings cannot affect any default,
		// user or policy value. Avoid merging and comparing the entire registry.
		const workspaceModels = [previous.workspace, current.workspace, ...previous.folders.map(folder => folder.model), ...current.folders.map(folder => folder.model)];
		if (previous.base === current.base && previous.policy === current.policy
			&& workspaceModels.every(model => !model.keys.length && !model.overrides.length)) return;
		const models = [previous.base, previous.policy, current.base, current.policy, ...workspaceModels];
		const resources = [undefined, ...previous.folders.map(folder => folder.root), ...current.folders.map(folder => folder.root)];
		const identifiers = [...new Set(models.flatMap(model => model.overrides.flatMap(block => block.identifiers)))];
		// Each scope uses the same merged models for every key in this comparison.
		const before = configurationModelsByScope(previous);
		const after = configurationModelsByScope(current);
		// Policy changes also affect editability when every resource resolves to the same value.
		const changed = (key: string, identifier?: string): boolean =>
			!equals(previous.policy.getValue(key), current.policy.getValue(key)) ||
			resources.some(resource => !equals(before(resource, identifier).getValue(key), after(resource, identifier).getValue(key)));
		const keys = [...new Set(models.flatMap(model => model.keys))].filter(key => changed(key) || identifiers.some(identifier => changed(key, identifier)));
		const overrides: [string, string[]][] = identifiers.map(identifier => [identifier, keys.filter(key => changed(key, identifier))]);
		if (keys.length) this.changeEmitter.fire(configurationChangeEvent({ keys, overrides: overrides.filter(([, keys]) => keys.length) }, previous, current, target));
	}

	private folderResource(resource: URI | null | undefined): FolderConfiguration | undefined {
		if (!resource) return undefined;
		const root = this.getWorkspaceFolder(resource)?.uri;
		return root ? this.folderConfigurations.get(root.toString())?.resource
			?? (this.getWorkbenchState() === WorkbenchState.FOLDER ? this.workspaceResource as FolderConfiguration : undefined) : undefined;
	}

	private folderModel(resource: URI | null | undefined): ConfigurationModel {
		return matchingFolder(this.folderConfigurations.values(), resource)?.model ?? ConfigurationModel.createEmptyModel(configurationModelLog);
	}

	private validateTargetScope(setting: IRegisteredConfiguration, target: ConfigurationTarget): void {
		if (!supportsTarget(setting, target)) throw new Error(localize('configuration.invalidScope', 'Setting {0} cannot be written at target {1}.', setting.key, target));
	}

	override dispose(): void {
		this.stopped = true;
		this.userWrites.clearPending();
		super.dispose();
	}

	private parseConfigurationValue(configuration: IRegisteredConfiguration, value: unknown): unknown {
		try {
			return configuration.parse(value);
		} catch (error) {
			this.onError(new Error(`Invalid configuration value for '${configuration.key}'`, { cause: error }));
			return this.defaultValue(configuration);
		}
	}

	protected defaultValue(configuration: IRegisteredConfiguration): unknown {
		return this.defaults.has(configuration.key) ? this.defaults.get(configuration.key) : configuration.defaultValue;
	}

	protected isReadOnly(key: string): boolean {
		return this.readOnlyKeys.has(key);
	}

	private requireConfiguration(key: string): IRegisteredConfiguration {
		const configuration = this.registry.getConfiguration(key);
		if (!configuration) throw new Error(`Unknown configuration key: ${key}`);
		return configuration;
	}

	private parseResourceSource(source: string): ConfigurationModel {
		const document = parseSettings(source);
		for (const [key, value] of Object.entries(configurationValues(document))) this.validateRegisteredValue(key, value);
		for (const entry of configurationOverrideValues(document)) for (const [key, value] of Object.entries(entry.values)) {
			const configuration = this.registry.getConfiguration(key);
			if (configuration?.scope !== undefined && configuration.scope !== ConfigurationScope.LANGUAGE_OVERRIDABLE) throw new TypeError(localize('configuration.languageScopeError', 'Setting {0} does not support language overrides', key));
			this.validateRegisteredValue(key, value);
		}
		return document;
	}

	private validateRegisteredValue(key: string, value: unknown): void {
		const configuration = this.registry.getConfiguration(key);
		if (!configuration) return;
		try {
			configuration.serialize(configuration.parse(value));
		} catch (error) {
			throw new TypeError(`Invalid configuration value for '${key}': ${error instanceof Error ? error.message : String(error)}`);
		}
	}

}

function configurationChangeEvent(
	change: IConfigurationChange,
	previous: ConfigurationState,
	current: ConfigurationState,
	source: ConfigurationTarget = ConfigurationTarget.USER_LOCAL,
): IConfigurationChangeEvent {
	const affectedKeys = new Set([...change.keys, ...change.overrides.flatMap(([, keys]) => keys)]);
	// Each listener queries the same immutable event; index its dotted keys once.
	const affectedSections = new WellDefinedPrefixTree<boolean>();
	for (const key of affectedKeys) affectedSections.insert(key.split('.'), true);
	return Object.freeze({
		source,
		affectedKeys,
		change,
		affectsConfiguration(configuration: string, overrides?: IConfigurationOverrides): boolean {
			if (overrides !== undefined && !isConfigurationOverrides(overrides)) throw new TypeError('Configuration overrides are invalid');
			const sections = configuration.split('.');
			if (!affectedSections.hasKeyOrParent(sections) && !affectedSections.hasKeyOrChildren(sections)) return false;
			if (!overrides) return true;
			const before = resolveConfiguration(previous, configuration, overrides);
			const after = resolveConfiguration(current, configuration, overrides);
			return !equals(previous.policy.getValue(configuration), current.policy.getValue(configuration)) || !equals(before, after);
		},
	});
}

interface ConfigurationState {
	readonly base: ConfigurationModel;
	readonly workspace: ConfigurationModel;
	readonly policy: ConfigurationModel;
	readonly folders: readonly { root: URI; model: ConfigurationModel; }[];
}

function matchingFolder(folders: Iterable<ConfigurationState['folders'][number]>, resource: URI | null | undefined) {
	if (!resource) return undefined;
	let match: ConfigurationState['folders'][number] | undefined;
	for (const folder of folders) {
		if ((!match || folder.root.path.length > match.root.path.length) && extUriBiasedIgnorePathCase.isEqualOrParent(resource, folder.root)) match = folder;
	}
	return match;
}

function scopedConfigurationReader(workspace: ConfigurationModel, policy: ConfigurationModel) {
	const hasPolicy = policy.keys.length !== 0;
	const applyPolicy = (model: ConfigurationModel) => hasPolicy ? model.merge(policy) : model;
	function forScope(model: ConfigurationModel) {
		let unoverridden: ConfigurationModel | undefined;
		const languages = new Map<string, ConfigurationModel>();
		return (identifier?: string | null): ConfigurationModel => {
			if (identifier) {
				const cached = languages.get(identifier);
				if (cached) return cached;
				const overridden = model.override(identifier);
				// Only keep identifiers that have an override in this scope.
				if (overridden !== model) {
					const effective = applyPolicy(overridden);
					languages.set(identifier, effective);
					return effective;
				}
			}
			return unoverridden ??= applyPolicy(model);
		};
	}

	const workspaceRead = forScope(workspace);
	// All files in a folder share its configuration snapshot. Replaced snapshots
	// can be collected even while the workspace and policy layers stay current.
	const folderReads = new WeakMap<ConfigurationModel, ReturnType<typeof forScope>>();
	return (folder?: ConfigurationModel, identifier?: string | null): ConfigurationModel => {
		if (!folder) return workspaceRead(identifier);
		let read = folderReads.get(folder);
		if (!read) {
			read = forScope(workspace.merge(folder));
			folderReads.set(folder, read);
		}
		return read(identifier);
	};
}

function resolveConfiguration(state: ConfigurationState, section: string, overrides?: IConfigurationOverrides): unknown {
	const model = configurationForResource(state, overrides?.resource);
	return applyConfigurationOverride(model, state.policy, overrides?.overrideIdentifier).getValue(section);
}

function configurationForResource(state: ConfigurationState, resource: URI | null | undefined): ConfigurationModel {
	let model = state.base.merge(state.workspace);
	const folder = matchingFolder(state.folders, resource);
	if (folder) model = model.merge(folder.model);
	return model;
}

function applyConfigurationOverride(model: ConfigurationModel, policy: ConfigurationModel, identifier?: string | null): ConfigurationModel {
	return (identifier ? model.override(identifier) : model).merge(policy);
}

function configurationModelsByScope(state: ConfigurationState): (resource: URI | undefined, identifier?: string) => ConfigurationModel {
	const resources = new Map<URI | undefined, { base: ConfigurationModel; overrides: Map<string | undefined, ConfigurationModel>; }>();
	return (resource, identifier) => {
		let scope = resources.get(resource);
		if (!scope) {
			scope = { base: configurationForResource(state, resource), overrides: new Map() };
			resources.set(resource, scope);
		}
		let model = scope.overrides.get(identifier);
		if (!model) {
			model = applyConfigurationOverride(scope.base, state.policy, identifier);
			scope.overrides.set(identifier, model);
		}
		return model;
	};
}

function supportsTarget(setting: IRegisteredConfiguration, target: ConfigurationTarget): boolean {
	if (target !== ConfigurationTarget.WORKSPACE && target !== ConfigurationTarget.WORKSPACE_FOLDER) return true;
	const scope = setting.scope ?? ConfigurationScope.WINDOW;
	return scope === ConfigurationScope.RESOURCE || scope === ConfigurationScope.LANGUAGE_OVERRIDABLE || scope === ConfigurationScope.MACHINE_OVERRIDABLE
		|| target === ConfigurationTarget.WORKSPACE && scope === ConfigurationScope.WINDOW;
}

function inspectModel<T>(name: 'workspace' | 'workspaceFolder', model: ConfigurationModel, key: string, overrides?: IConfigurationOverrides): Record<string, unknown> {
	const value = model.getValue<Readonly<T>>(key);
	const override = overrides?.overrideIdentifier ? model.getOverrideValue<Readonly<T>>(key, overrides.overrideIdentifier) : undefined;
	const effective = overrides?.overrideIdentifier ? model.override(overrides.overrideIdentifier).getValue<Readonly<T>>(key) : value;
	const blocks = model.overrides.filter(block => block.keys.includes(key)).map(block => ({ identifiers: block.identifiers, value: getConfigurationValue(block.contents, key) }));
	return effective === undefined && blocks.length === 0 ? {} : {
		...(effective === undefined ? {} : { [`${name}Value`]: effective }),
		[name]: { ...(value === undefined ? {} : { value }), ...(override === undefined ? {} : { override }), ...(blocks.length ? { overrides: blocks } : {}) },
	};
}

function editSetting(source: string, key: string, value: unknown, identifiers: string[]): string {
	if (!identifiers.length) return editJsonObjectProperty(source, key, value);
	const entries = configurationOverrideValues(parseSettings(source));
	const block = entries.find(entry => equalIdentifierSets(entry.identifiers, identifiers));
	const overrideKey = block?.key ?? keyFromOverrideIdentifiers(identifiers);
	const next = { ...block?.values } as Record<string, unknown>;
	if (value === undefined) delete next[key];
	else next[key] = value;
	if (!Object.keys(next).length) return editJsonObjectProperty(source, overrideKey, undefined);
	const parsed = parseJsonDocument(source, { allowComments: true, allowTrailingComma: true });
	const node = parsed.root?.type === 'object' ? parsed.root.properties.find(property => property.key === overrideKey)?.valueNode : undefined;
	if (!node) return editJsonObjectProperty(source, overrideKey, next);
	const updated = editJsonObjectProperty(source.slice(node.offset, node.offset + node.length), key, value);
	return source.slice(0, node.offset) + updated + source.slice(node.offset + node.length);
}

function changedConfiguration(previous: ConfigurationModel, next: ConfigurationModel): IConfigurationChange {
	const keys = changedKeys(configurationValues(previous), configurationValues(next));
	const previousOverrides = overrideMap(previous);
	const nextOverrides = overrideMap(next);
	const identifiers = new Set([...previousOverrides.keys(), ...nextOverrides.keys()]);
	const overrides: [string, string[]][] = [];
	for (const identifier of identifiers) {
		const changed = changedKeys(previousOverrides.get(identifier) ?? {}, nextOverrides.get(identifier) ?? {});
		if (changed.length > 0) overrides.push([identifier, changed]);
	}
	return Object.freeze({ keys, overrides });
}

function overrideMap(document: ConfigurationModel): Map<string, Readonly<Record<string, unknown>>> {
	const blocks = configurationOverrideValues(document);
	const model = configurationModel(new Map(), blocks.map(block => ({
		key: block.key, identifiers: block.identifiers, values: new Map(Object.entries(block.values)),
	})));
	const result = new Map<string, Readonly<Record<string, unknown>>>();
	for (const identifier of new Set(blocks.flatMap(block => [...block.identifiers]))) {
		const keys = new Set(blocks.filter(block => block.identifiers.includes(identifier)).flatMap(block => Object.keys(block.values)));
		result.set(identifier, Object.fromEntries([...keys].map(key => [key, model.getOverrideValue(key, identifier)])));
	}
	return result;
}

function changedKeys(previous: Readonly<Record<string, unknown>>, next: Readonly<Record<string, unknown>>): string[] {
	const result: string[] = [];
	for (const key of new Set([...Object.keys(previous), ...Object.keys(next)])) if (!equals(previous[key], next[key])) result.push(key);
	return result.sort();
}

function configurationModel(values: ReadonlyMap<string, unknown>, overrideBlocks: readonly ConfigurationOverrideBlock[] = []): ConfigurationModel {
	const raw = Object.fromEntries(values);
	for (const block of overrideBlocks) raw[block.key] = Object.fromEntries(block.values);
	const parser = new ConfigurationModelParser('settings', configurationModelLog);
	parser.parseRaw(raw);
	return parser.configurationModel;
}

function emptyConfigurationModel(): IConfigurationModel {
	return Object.freeze({ contents: Object.freeze({}), keys: [], overrides: [] });
}

function setConfigurationValue(target: Record<string, unknown>, key: string, value: unknown): void {
	const segments = key.split('.');
	let node = target;
	for (let index = 0; index < segments.length - 1; index += 1) {
		const segment = segments[index]!;
		const existing = node[segment];
		if (!existing || typeof existing !== 'object' || Array.isArray(existing)) node[segment] = {};
		node = node[segment] as Record<string, unknown>;
	}
	node[segments.at(-1)!] = value;
}

interface ParsedUpdateArguments {
	readonly identifiers: string[];
	readonly overrides: IConfigurationUpdateOverrides | undefined;
	readonly target: ConfigurationTarget | undefined;
}

function parseUpdateArguments(arg3: unknown, arg4: unknown): ParsedUpdateArguments {
	let overrides: IConfigurationUpdateOverrides | undefined;
	if (arg3 !== undefined && typeof arg3 !== 'number') {
		if (Array.isArray(arg3)) throw new TypeError('Configuration update overrides are invalid');
		if (isConfigurationUpdateOverrides(arg3)) {
			overrides = { resource: arg3.resource, overrideIdentifiers: arg3.overrideIdentifiers };
		} else if (isConfigurationOverrides(arg3)) {
			overrides = { resource: arg3.resource, overrideIdentifiers: arg3.overrideIdentifier ? [arg3.overrideIdentifier] : undefined };
		} else {
			throw new TypeError('Configuration update overrides are invalid');
		}
	}
	if (overrides === undefined && arg4 !== undefined) throw new TypeError('Configuration target cannot be passed without configuration overrides');
	const target = (overrides === undefined ? arg3 : arg4) as unknown;
	if (target !== undefined && (typeof target !== 'number' || !isConfigurationTarget(target))) throw new TypeError(`Configuration target is invalid: ${String(target)}`);
	const identifiers = [...new Set(overrides?.overrideIdentifiers ?? [])].sort();
	return { identifiers, overrides, target };
}

function isConfigurationTarget(value: number): value is ConfigurationTarget {
	return Number.isInteger(value) && value >= ConfigurationTarget.APPLICATION && value <= ConfigurationTarget.MEMORY;
}

function assertNoResourceOverride(overrides: IConfigurationOverrides | IConfigurationUpdateOverrides | undefined, owner: string): void {
	if (overrides?.resource != null) throw new Error(`${owner} does not support resource overrides.`);
}

function equalIdentifierSets(left: readonly string[], right: readonly string[]): boolean {
	if (left.length !== right.length) return false;
	const sortedLeft = [...left].sort();
	const sortedRight = [...right].sort();
	return sortedLeft.every((identifier, index) => identifier === sortedRight[index]);
}

function parseSettings(source: string): ConfigurationModel {
	const parser = new ConfigurationModelParser('settings', configurationModelLog);
	parser.parse(source);
	if (parser.errors.length) throw new TypeError(`Settings JSONC is invalid: ${parser.errors[0].message}`);
	return parser.configurationModel;
}

function configurationValues(model: ConfigurationModel): Readonly<Record<string, unknown>> {
	return Object.fromEntries(model.keys.filter(key => !key.startsWith('[')).map(key => [key, model.getValue(key)]));
}

function configurationOverrideValues(model: ConfigurationModel) {
	return model.keys.filter(key => key.startsWith('[')).map(key => ({
		key, identifiers: overrideIdentifiersFromKey(key), values: model.contents[key] as Record<string, unknown>,
	}));
}

function sameWorkspace(left: IWorkspace, right: IWorkspace): boolean {
	return left.id === right.id &&
		left.configuration?.toString() === right.configuration?.toString() &&
		left.name === right.name &&
		left.remoteAuthority === right.remoteAuthority &&
		left.folders.length === right.folders.length &&
		left.folders.every((folder, index) => {
			const candidate = right.folders[index];
			return candidate !== undefined &&
				folder.id === candidate.id &&
				folder.uri.toString() === candidate.uri.toString() &&
				folder.name === candidate.name &&
				folder.index === candidate.index;
		});
}

function indexWorkspaceFolders(workspace: IWorkspace): TernarySearchTree<URI, IWorkspaceFolder> {
	const index = TernarySearchTree.forUris<IWorkspaceFolder>(resource => {
		// Drive and UNC roots retain Windows casing semantics on every renderer OS.
		const comparison = resource.scheme === 'file' && (resource.authority || /^\/[a-z]:($|\/)/i.test(resource.path))
			? extUriIgnorePathCase : extUriBiasedIgnorePathCase;
		return comparison.ignorePathCasing(resource);
	}, () => true);
	const ranked = [...workspace.folders].sort((left, right) => right.uri.toEncodedComponents().path.length - left.uri.toEncodedComponents().path.length);
	for (const folder of ranked) {
		// Membership ignores decorations on the candidate, never on a root. Keep
		// typed snapshots consistent with persisted roots, which reject them.
		if (folder.uri.query || folder.uri.fragment) continue;
		// Existing membership ranks encoded path length, then snapshot order. A
		// better ancestor always wins beneath this root, so this root cannot win.
		// Skipping it also preserves that policy for escaped or trailing slashes.
		const root = extUriBiasedIgnorePathCase.normalizePath(folder.uri);
		if (!index.findSubstr(root)) index.set(root, folder);
	}
	return index;
}

function resolveWorkspace(
	workspace: IAnyWorkspaceIdentifier | IWorkspace,
): IWorkspace {
	if (!('folders' in workspace)) return workspaceFromIdentifier(workspace);
	const folders: readonly IWorkspaceFolder[] = Object.freeze(workspace.folders.map(folder => Object.freeze({ ...folder })));
	return Object.freeze({ ...workspace, folders });
}
