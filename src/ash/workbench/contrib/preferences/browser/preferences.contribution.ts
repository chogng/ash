import { chatDebugSettingsId } from '../../chat/common/chatDebug.js';
import { GitHubSettingsModel } from '../../github/browser/githubSettingsModel.js';
import { ChatDebugSettingsModel } from '../../chat/browser/chatDebug/chatDebugSettingsModel.js';
import { memorySettingsSection } from '../../memories/browser/memoriesEditor.js';
import { EditorPaneMatch } from '../../../browser/parts/editor/editorPane.js';
import { registerEditorPane } from '../../../browser/editor.js';
import { registerWorkbenchContribution, WorkbenchPhase } from '../../../common/contributions.js';
import { isSettingsEditorInput } from '../../../services/preferences/common/settingsEditorInput.js';
import { profileUsageSection } from '../../chat/browser/profileUsage.js';
import { SettingsEditor, SettingsEditorId } from './settingsEditor.js';
import { isKeybindingsEditorInput } from '../../../services/preferences/browser/keybindingsEditorInput.js';
import { KeybindingsEditor } from './keybindingsEditor.js';
import { PreferencesContribution } from '../common/preferencesContribution.js';
import '../common/settingsEditorColorRegistry.js';
import './keyboardLayoutPicker.js';
import './keybindingsEditorContribution.js';
import './keyboardShortcutsTroubleshooting.contribution.js';
import './preferencesActions.js';
import { AccessibleViewProviderId, AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { ManagementSnapshot } from '../../../services/management/browser/managementSections.js';
import { registerSettingsSection, type SettingsSectionContribution } from './settingsTreeModels.js';
import { localize, type LocalizationParameters } from '../../../../nls.js';
import type { AgentRoleCatalog } from '../../../../platform/agentHost/common/agent.js';
import { IAgentSessionService } from '../../../../platform/agentHost/common/agentService.js';
import { type ManagementFormField, type ManagementFormModel, type ManagementFormRecord, type ManagementReportBlock } from '../../../services/management/common/managementForms.js';
import { IAppServerRemoteAgentService } from '../../../services/remote/common/appServerRemoteAgentService.js';
import { AgentDefinitionsSettingsId, agentRoleSettingsItemId } from '../common/preferences.js';
import { addDisposableListener } from '../../../../base/browser/dom.js';
import { structuralEquals } from '../../../../base/common/equals.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { Extensions as ConfigurationExtensions, type IConfigurationRegistry, type IRegisteredConfiguration } from '../../../../platform/configuration/common/configurationRegistry.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { INetworkDiagnosticsService, type HttpCompatibilityMode, type NetworkDiagnostics, type NetworkFailure, type NetworkSnapshot, type NetworkTarget } from '../../../../platform/networkDiagnostics/common/networkDiagnosticsService.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IVoiceCodeTranscriptionBackendService, type DictationBackend } from '../../../../platform/dictation/common/dictation.js';
import { DictationModelState, ILocalTranscriptionModelService, isModelPreparing, preferredInstalledModel, type ILocalTranscriptionModelOperation, type ILocalTranscriptionModelSnapshot } from '../../../../platform/localTranscription/common/localTranscription.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { AgentsVoiceSettingId } from '../../agentsVoice/common/agentsVoice.js';
import { ChatAIDisabledSettingId } from '../../../../platform/chat/common/chatSettings.js';
import { CONFIGURE_DICTATION_INSTRUCTIONS_ACTION_ID } from '../../chat/browser/actions/configureVoiceInstructionsAction.js';
import { DictationSettingId, IChatSpeechToTextService } from '../../chat/browser/speechToText/chatSpeechToTextService.js';
import { readDictationMicrophones } from '../../chat/browser/speechToText/dictationInput.js';
import { DictationConfiguration, dictationBackend } from '../../chat/common/constants.js';
import { ILanguageModelsService } from '../../chat/common/languageModels.js';
import { ISpeechService } from '../../speech/common/speechService.js';
import type { ISelectSetting, ISelectSettingOption } from '../../../services/preferences/common/preferences.js';
import { configurationSettingBinding, DefaultSettings } from '../../../services/preferences/common/preferencesModels.js';
import type { SettingsCompositionItem, SettingsCompositionModel, SettingsSectionContext } from './settingsTree.js';
import { IAgentCapabilitiesService, type AgentCapabilitiesSnapshot } from '../../../../platform/agentCapabilities/common/agentCapabilitiesService.js';
import { IWorkspaceTrustApi, workspaceTrustPermissionNames, type WorkspaceTrustEntry } from '../../../../platform/workspace/common/workspaceTrust.js';
import { ILocalizationService } from '../../../services/localization/common/localizationService.js';
import { IAgentExecutionSettingsService, type ExecutionSettings, type ExecutionSettingsSnapshot } from '../../../../platform/agentHost/common/agentExecutionSettingsService.js';

class AgentDefinitionsSettings extends ManagementSnapshot<AgentRoleCatalog> implements ManagementFormModel {
	readonly categoryId = 'agents';
	readonly itemId = AgentDefinitionsSettingsId;
	readonly groupId = null;
	readonly showDescription = true;
	readonly loadForSearch = true;
	readonly keywords = ['roles', 'prompt', 'tools', 'skills'];

	constructor(
		@IAgentSessionService agents: IAgentSessionService,
		@IAppServerRemoteAgentService remote: IAppServerRemoteAgentService,
	) {
		super(() => agents.readRoleCatalog(), remote);
	}

	get title(): string { return localize({ bundle: 'ash.settings', key: 'roles.custom' }, 'Custom Agents'); }
	get description(): string { return localize({ bundle: 'ash.settings', key: 'roles.description' }, 'Edit Agents from .ash/agents in the authorized directory. Refresh after saving to apply changes to new runs.'); }
	get help(): string { return localize({ bundle: 'ash.settings', key: 'roles.help' }, 'Custom Agents\nUse Tab to reach a custom Agent. Press Enter or Space to expand its instructions and capabilities. Edit definition opens the file in the editor. Refresh definitions reloads saved files for new runs and reports invalid definitions. The accessible view lists custom Agents. Escape closes help and returns focus.'); }

	get ariaBusy(): boolean { return this.snapshot.kind === 'loading'; }

	get fields(): readonly ManagementFormField[] {
		return [
			{ id: 'refresh', kind: 'action', label: localize({ bundle: 'ash.settings', key: 'roles.refresh' }, 'Refresh definitions'), enabled: !this.ariaBusy && this.snapshot.kind !== 'disconnected', run: () => this.refresh() },
			{ id: 'status', kind: 'status', text: this.status },
		];
	}

	get records(): readonly ManagementFormRecord[] {
		const records = new Map<string, ManagementFormRecord>();
		for (const role of this.snapshot.value?.agents ?? []) {
			if (role.source.type !== 'directory') continue;
			const id = agentRoleSettingsItemId(role.source.id, role.name);
			if (records.has(id)) continue;
			records.set(id, {
				id, title: role.name, description: role.description,
				keywords: [role.source.id, role.resource?.path ?? ''],
				blocks: [
					{ kind: 'paragraph', text: role.resource?.toString() ?? role.source.id },
					{ kind: 'preformatted', label: localize({ bundle: 'ash.settings', key: 'roles.prompt' }, 'Role instructions'), text: role.prompt },
					{
						kind: 'preformatted', label: localize({ bundle: 'ash.settings', key: 'roles.declarations' }, 'Model, tools, Skills and instruction references'),
						text: JSON.stringify({
							launch: role.launch, callers: role.callers, delegates: role.delegates, model: role.model,
							tools: role.tools, disallowedTools: role.disallowedTools, requiredTools: role.requiredTools,
							delegationTools: role.delegationTools, disallowedDelegationTools: role.disallowedDelegationTools, requiredDelegationTools: role.requiredDelegationTools,
							skills: role.skills, requiredSkills: role.requiredSkills, instructions: role.instructions,
						}, null, 2),
					},
				],
				action: role.resource ? {
					label: localize({ bundle: 'ash.settings', key: 'roles.edit' }, 'Edit definition'),
					resource: role.resource,
					formatError: error => localize({ bundle: 'ash.settings', key: 'roles.openFailed' }, 'Could not open Agent definition: {0}', String(error)),
				} : undefined,
			});
		}
		return [...records.values()];
	}

	private get status(): string {
		const snapshot = this.snapshot;
		switch (snapshot.kind) {
			case 'idle': return '';
			case 'loading': return localize({ bundle: 'ash.settings', key: 'roles.loading' }, 'Loading Agent definitions…');
			case 'disconnected': return localize({ bundle: 'ash.settings', key: 'roles.disconnected' }, 'Connect to App Server to inspect Agent definitions.');
			case 'error': return localize({ bundle: 'ash.settings', key: 'roles.failed' }, 'Could not load Agent definitions: {0}', String(snapshot.error));
			case 'ready': return [
				snapshot.value.diagnostics.length ? localize({ bundle: 'ash.settings', key: 'roles.diagnostics' }, 'Some custom definitions could not be loaded: {0}', snapshot.value.diagnostics.join('\n')) : '',
				snapshot.value.agents.some(role => role.source.type === 'directory') ? '' : localize({ bundle: 'ash.settings', key: 'roles.empty' }, 'No custom Agents found.'),
			].filter(Boolean).join('\n');
		}
	}
}

const localDictationHelp = (): string => localize('dictation.models.help', 'Local dictation models\nUse the Dictation models selector to switch between installed models. Each model has its own Settings row. Press Tab to reach Install, Cancel, or Uninstall. Progress appears in the model row during preparation. Activate Cancel to stop preparation. Uninstall requires confirmation. Preparation continues after Settings closes.');

class LocalDictationModelsSettings extends Disposable implements SettingsCompositionModel {
	public readonly loadForSearch = true;
	private readonly changed = this._register(new Emitter<void>());
	public readonly onDidChange = this.changed.event;
	private readonly fieldsChanged = this._register(new Emitter<void>());
	private readonly forms = new Map<string, DictationForm>();
	private models = new Map<string, ILocalTranscriptionModelSnapshot>();
	private readonly installing = new Map<string, ILocalTranscriptionModelOperation>();
	private readonly cancelling = new Set<string>();
	private readonly removing = new Set<string>();
	private readonly confirmingRemoval = new Set<string>();
	private readonly errors = new Map<string, string>();
	private status = '';
	private readError = '';
	private savingSelection = false;
	private visible = false;
	private requestVersion = 0;
	private readonly selection: DictationForm;

	constructor(
		private readonly window: Window & typeof globalThis,
		@IConfigurationService private readonly configuration: IConfigurationService,
		@ILocalTranscriptionModelService private readonly localTranscription: ILocalTranscriptionModelService,
		@IDialogService private readonly dialogs: IDialogService,
	) {
		super();
		const owner = this;
		this.selection = {
			kind: 'form',
			model: {
				itemId: DictationConfiguration.model, categoryId: 'voice-input', groupId: null, focusable: true, showDescription: true,
				get title() { return localize('dictation.model.table', 'Local dictation models'); },
				get description() { return localize('dictation.model.tableDescription', 'Install a model, select it for dictation, or uninstall it.'); },
				get help() { return localDictationHelp(); },
				get accessibleContent() { return owner.catalogContent(); },
				get fields() { return owner.selectionFields(); },
				onDidChange: this.fieldsChanged.event,
			},
		};
		this._register(configuration.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(DictationConfiguration.backend)) {
				this.changed.fire();
				void this.refresh();
			} else if (event.affectsConfiguration(DictationConfiguration.model)) {
				this.fieldsChanged.fire();
				void this.refresh();
			}
		}));
		this._register(localTranscription.onDidChangeModels(() => { void this.refresh(); }));
	}

	private get backend() { return dictationBackend(this.configuration); }

	private get selectedModel(): string | undefined {
		const backend = this.backend;
		return backend.type === 'local' ? preferredInstalledModel([...this.models.values()], backend.modelId)?.model : undefined;
	}

	public getItems(): readonly SettingsCompositionItem[] {
		if (this.backend.type !== 'local') return [];
		return [{
			kind: 'group',
			group: {
				kind: 'group', id: 'dictation.models', title: this.selection.model.title, description: '', hideHeading: true,
				keywords: ['dictation', 'speech', localize('settings.dictation.group', 'Voice input'), this.selection.model.title],
			},
			children: [this.selection, ...this.forms.values()],
		}];
	}

	public setVisible(visible: boolean): void {
		if (this.visible === visible) return;
		this.visible = visible;
		void this.refresh();
	}

	private async refresh(): Promise<void> {
		const version = ++this.requestVersion;
		const backend = this.backend;
		if (!this.visible || backend.type !== 'local' || this.isDisposed) return;
		if (!this.localTranscription.isSupported) {
			this.readError = localize('dictation.connectionUnavailable', 'Dictation connection is unavailable');
			this.fieldsChanged.fire();
			return;
		}
		try {
			const inventory = await this.localTranscription.listModels();
			if (version !== this.requestVersion || this.isDisposed) return;
			// Keep a configured package visible even if it was removed outside Ash.
			const models = inventory.some(model => model.model === backend.modelId) ? inventory : [...inventory, await this.localTranscription.getModel(backend.modelId)];
			if (version !== this.requestVersion || this.isDisposed) return;
			const previous = this.models;
			this.readError = '';
			this.models = new Map(models.map(model => [model.model, model]));
			const layoutChanged = !structuralEquals([...previous.keys()], [...this.models.keys()])
				|| models.some(model => {
					const prior = previous.get(model.model);
					return model.downloadSizeBytes !== prior?.downloadSizeBytes || !structuralEquals(model.recommendedLanguages, prior?.recommendedLanguages);
				});
			if (layoutChanged) {
				const forms = new Map([...this.models].map(([id, model]) => [id, this.forms.get(id) ?? this.createModelForm(model)]));
				this.forms.clear();
				for (const [id, form] of forms) this.forms.set(id, form);
				this.changed.fire();
			}
			this.fieldsChanged.fire();
		} catch (error) {
			if (version !== this.requestVersion || this.isDisposed) return;
			this.readError = String(error);
			this.fieldsChanged.fire();
		}
	}

	private selectionFields(): readonly ManagementFormField[] {
		const installed = [...this.models.values()].filter(model => model.available);
		return [{
			id: 'selected-model', kind: 'select', label: localize('dictation.model.heading', 'Dictation models'),
			value: this.selectedModel ?? '',
			options: installed.length ? installed.map(model => ({ value: model.model, label: model.model })) : [{ value: '', label: localize('dictation.model.none', 'None') }],
			enabled: installed.length > 1 && !this.savingSelection,
			setValue: value => { void this.select(value); },
		}, { id: 'status', kind: 'status', text: this.readError || this.status }];
	}

	private async select(model: string): Promise<void> {
		if (this.savingSelection || !this.models.get(model)?.available) return;
		this.savingSelection = true;
		this.fieldsChanged.fire();
		try {
			await this.configuration.updateValue(DictationConfiguration.model, model);
		} catch (error) {
			this.status = String(error);
		} finally {
			this.savingSelection = false;
			if (!this.isDisposed) this.fieldsChanged.fire();
		}
	}

	private createModelForm(initial: ILocalTranscriptionModelSnapshot): DictationForm {
		const id = initial.model;
		const owner = this;
		const current = () => owner.models.get(id) ?? initial;
		return {
			kind: 'form', transient: true,
			model: {
				itemId: `dictation.model.${encodeURIComponent(id)}`, categoryId: 'voice-input', groupId: 'dictation.models', title: id, presentation: 'row',
				get description() { return owner.details(current()); },
				get help() { return localDictationHelp(); },
				get fields() { return owner.modelFields(current()); },
				onDidChange: owner.fieldsChanged.event,
			},
		};
	}

	private modelFields(model: ILocalTranscriptionModelSnapshot): readonly ManagementFormField[] {
		const id = model.model;
		const preparing = this.preparing(model);
		const removing = this.removing.has(id);
		const status = this.modelStatus(model);
		return [
			{ id: 'status', kind: 'status', text: status },
			{ id: 'progress', kind: 'progress', label: localize('dictation.model.progress', 'Voice model preparation'), value: modelDownloadProgress(model), hidden: !preparing },
			{
				id: 'action', kind: 'action',
				label: preparing ? localize('dictation.model.cancel', 'Cancel')
					: model.available ? localize('dictation.model.uninstall', 'Uninstall') : localize('dictation.model.install', 'Install'),
				ariaDescription: preparing ? `${id} · ${status}` : id,
				tone: model.available && !preparing ? 'danger' : undefined,
				enabled: !removing && (preparing || model.available || model.downloadSizeBytes !== undefined),
				run: () => preparing ? this.cancel(id) : model.available ? this.uninstall(id) : this.install(id),
			},
		];
	}

	private preparing(model: ILocalTranscriptionModelSnapshot): boolean {
		return this.installing.has(model.model) || isModelPreparing(model.status);
	}

	private modelStatus(model: ILocalTranscriptionModelSnapshot): string {
		if (this.removing.has(model.model)) return localize('dictation.model.uninstalling', 'Uninstalling…');
		if (isModelPreparing(model.status)) return modelProgressText(model);
		if (this.preparing(model)) return modelPreparationText(DictationModelState.Checking);
		if (model.status?.state === DictationModelState.Error || model.status?.state === DictationModelState.Cancelled) return modelProgressText(model);
		const error = this.errors.get(model.model);
		if (error) return error;
		if (!model.available) return localize('dictation.model.notInstalled', 'Not installed');
		return model.model === this.selectedModel ? localize('dictation.model.readyState', 'Ready') : localize('dictation.model.installedState', 'Installed');
	}

	private details(model: ILocalTranscriptionModelSnapshot | undefined): string {
		if (!model) return '';
		const languages = model.recommendedLanguages?.map(language => this.languageLabel(language)).join(', ');
		const size = model.downloadSizeBytes === undefined ? undefined : localize('dictation.model.size', '{0} MiB', (model.downloadSizeBytes / (1024 * 1024)).toFixed(1));
		return [
			languages && localize('dictation.model.languagesDetail', 'Best for {0}', languages),
			size && localize('dictation.model.sizeDetail', 'Download size {0}', size),
		].filter(Boolean).join(' · ');
	}

	private languageLabel(language: string): string {
		if (language === 'cmn') return localize('dictation.model.language.cmn', 'Mandarin Chinese');
		try {
			return new Intl.DisplayNames([this.window.document.documentElement.lang || 'en'], { type: 'language' }).of(language) ?? language;
		} catch {
			return language;
		}
	}

	private catalogContent(): string {
		return [this.selection.model.title, ...[...this.models.values()].map(model =>
			[model.model, this.details(model), this.modelStatus(model)].filter(Boolean).join(' · ')), this.readError || this.status].filter(Boolean).join('\n');
	}

	private async install(model: string): Promise<void> {
		const snapshot = this.models.get(model);
		if (!snapshot || snapshot.available || this.preparing(snapshot) || this.installing.has(model)) return;
		this.errors.delete(model);
		try {
			const operation = this.localTranscription.prepareModel(model, () => { });
			this.installing.set(model, operation);
			this.fieldsChanged.fire();
			// The service owns the operation. Leaving Settings must let the download finish.
			await operation.completed;
		} catch (error) {
			this.errors.set(model, String(error));
		} finally {
			this.installing.delete(model);
			if (!this.isDisposed) {
				this.fieldsChanged.fire();
				void this.refresh();
			}
		}
	}

	private async cancel(model: string): Promise<void> {
		if (this.cancelling.has(model)) return;
		this.cancelling.add(model);
		try {
			const operation = this.installing.get(model);
			if (operation) await operation.cancel();
			else await this.localTranscription.cancelModel(model);
		} catch (error) {
			this.status = String(error);
			if (!this.isDisposed) this.fieldsChanged.fire();
		} finally {
			this.cancelling.delete(model);
		}
	}

	private async uninstall(model: string): Promise<void> {
		if (this.confirmingRemoval.has(model)) return;
		this.confirmingRemoval.add(model);
		try {
			const result = await this.dialogs.confirm({
				message: localize('dictation.model.uninstallDetail', 'Uninstall {0}?', model),
				primaryButton: localize('dictation.model.uninstall', 'Uninstall'),
				custom: true, destructive: true,
			});
			if (!result.confirmed || this.isDisposed || !this.visible || this.backend.type !== 'local' || !this.models.get(model)?.available) return;
			this.errors.delete(model);
			this.removing.add(model);
			this.fieldsChanged.fire();
			await this.localTranscription.deleteModel(model);
			await this.refresh();
			if (!this.isDisposed && this.visible) {
				this.status = localize('dictation.model.uninstalled', '{0} was uninstalled.', model);
			}
		} catch (error) {
			this.errors.set(model, String(error));
		} finally {
			this.removing.delete(model);
			this.confirmingRemoval.delete(model);
			if (!this.isDisposed) this.fieldsChanged.fire();
		}
	}
}

export const localDictationModelsSection: SettingsSectionContribution = {
	id: 'dictation.models', categoryId: 'voice-input', order: 10,
	createModel: (instantiation, { container }) => instantiation.createInstance(LocalDictationModelsSettings, container.ownerDocument.defaultView!),
	accessibleViewProviderId: AccessibleViewProviderId.DictationModels,
	accessibilityVerbositySettingId: AccessibilityVerbositySettingId.DictationModels,
};
registerSettingsSection(localDictationModelsSection);

function modelDownloadProgress({ status, downloadSizeBytes }: ILocalTranscriptionModelSnapshot): number | undefined {
	if (status?.state === DictationModelState.Downloading && status.packageDownloadedBytes !== undefined && downloadSizeBytes) {
		return Math.min(1, status.packageDownloadedBytes / downloadSizeBytes);
	}
	return undefined;
}

function modelPreparationText(state: DictationModelState.Checking | DictationModelState.Downloading | DictationModelState.Loading, progress?: number): string {
	switch (state) {
		case DictationModelState.Checking: return localize('dictation.model.checking', 'Checking model files…');
		case DictationModelState.Downloading:
			return progress === undefined
				? localize('dictation.model.downloading', 'Downloading…')
				: localize('dictation.model.downloadingPercent', 'Downloading {0}%', Math.floor(progress * 100));
		case DictationModelState.Loading: return localize('dictation.model.loading', 'Loading model…');
	}
}

function modelProgressText(snapshot: ILocalTranscriptionModelSnapshot): string {
	const status = snapshot.status;
	switch (status?.state) {
		case DictationModelState.Checking:
		case DictationModelState.Downloading:
		case DictationModelState.Loading: return modelPreparationText(status.state, modelDownloadProgress(snapshot));
		case DictationModelState.Ready: return localize('dictation.model.ready', 'Model verified and ready to use.');
		case DictationModelState.Cancelled: return localize('dictation.model.cancelled', 'Model preparation cancelled.');
		case DictationModelState.Error: return localize('dictation.model.failed', 'Model preparation failed: {0}', status.error);
		case undefined: return '';
	}
}

const configurationRegistry = Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration);
configurationRegistry.registerConfiguration({
	key: AccessibilityVerbositySettingId.DictationModels,
	defaultValue: true,
	parse(value: unknown): boolean {
		if (typeof value !== 'boolean') { throw new TypeError('Dictation model accessibility verbosity must be boolean'); }
		return value;
	},
	setting: {
		valueType: 'boolean',
		title: localize('dictation.models.verbosityTitle', 'Dictation model accessibility help'),
		description: localize('dictation.models.verbosityDescription', 'Announce how to open accessibility help when the local model settings receive focus.'),
	},
});

type DictationForm = Extract<SettingsCompositionItem, { kind: 'form'; }>;

/** Supplies the settings available for the selected transcription service. */
class DictationSettingsModel extends Disposable implements SettingsCompositionModel {
	public readonly settingIds = [...Object.values(DictationConfiguration), DictationSettingId.ShowTranscript, AgentsVoiceSettingId.Model, AgentsVoiceSettingId.ShowButton];
	private readonly changed = this._register(new Emitter<void>());
	public readonly onDidChange = this.changed.event;
	private readonly window: Window & typeof globalThis;
	private readonly cloudModel: DictationForm;
	private readonly cloudConnection: DictationForm;
	private readonly instructions: DictationForm;
	private readonly subscription: DictationForm;
	private readonly cleanupSelector: DictationForm;
	private cleanupModels: readonly { value: string; label: string; }[] = [];
	private microphones: readonly ISelectSettingOption[] = [];
	private languages: readonly ISelectSettingOption[] = [];
	private connectionStatus = '';
	private subscriptionStatus = '';
	private visible = false;
	private requestVersion = 0;

	constructor(
		context: SettingsSectionContext,
		@IConfigurationService private readonly configuration: IConfigurationService,
		@ILanguageModelsService private readonly chat: ILanguageModelsService,
		@ICommandService private readonly commands: ICommandService,
		@ILocalTranscriptionModelService private readonly localTranscription: ILocalTranscriptionModelService,
		@ISpeechService private readonly speechProviders: ISpeechService,
		@IVoiceCodeTranscriptionBackendService private readonly backend: IVoiceCodeTranscriptionBackendService | undefined,
		@IChatSpeechToTextService private readonly speech: IChatSpeechToTextService,
		@INotificationService private readonly notifications: INotificationService,
	) {
		super();
		this.window = context.container.ownerDocument.defaultView!;
		const form = (itemId: string, title: string, description: string, fields: () => readonly ManagementFormField[], keywords?: readonly string[]): DictationForm => ({
			kind: 'form',
			model: {
				itemId, categoryId: 'voice-input', groupId: null, title, description, help: description, showDescription: true, keywords,
				get fields() { return fields(); },
			},
		});
		const cleanupId = DictationConfiguration.llmCleanupModel;
		const cleanupLabel = localize('dictation.cleanup.model', 'Cleanup model');
		this.cleanupSelector = form(cleanupId, cleanupLabel, '', () => {
			const options = [{ value: 'auto', label: localize('dictation.cleanup.default', 'Default chat model') }, ...this.cleanupModels];
			const value = this.configuration.getValue<string>(cleanupId);
			return [{
				id: 'model', settingId: cleanupId, kind: 'menu', label: cleanupLabel, enabled: true, options, value,
				valueLabel: options.find(option => option.value === value)?.label ?? value,
				setValue: next => { void this.configuration.updateValue(cleanupId, next); },
			}];
		});
		this.cloudModel = form('dictation.cloudModel', localize('dictation.cloudModel.title', 'Transcription model'),
			localize('dictation.cloudModel.description', 'The transcription model follows the selected service and is separate from the cleanup model.'),
			() => {
				const selected = dictationBackend(this.configuration);
				return [{
					id: 'model', kind: 'report', label: localize('dictation.cloudModel.title', 'Transcription model'),
					blocks: selected.type === 'cloud' ? [{ kind: 'paragraph', text: selected.modelId }] : []
				}];
			});
		this.cloudConnection = form('dictation.connection', localize('dictation.connections.title', 'Cloud connection'),
			localize('dictation.connections.description', 'Cloud dictation uses an API connection that supports transcription.'),
			() => [
				{ id: 'connection', kind: 'status', text: this.connectionStatus },
				{ id: 'manage', kind: 'action', label: localize('dictation.connections.manage', 'Manage API connections'), enabled: true, run: () => this.commands.executeCommand<void>('workbench.action.chat.manage') },
			]);
		this.instructions = form('dictation.instructions', localize('dictation.instructions.title', 'Dictation instructions'),
			localize('dictation.instructions.description', 'Specify names, terminology and formatting for AI cleanup. OpenAI transcription also receives these instructions with the audio.'),
			() => [{
				id: 'edit', kind: 'action', label: localize('dictation.instructions.edit', 'Edit instructions'),
				enabled: !!this.backend?.isConnected && !this.configuration.getValue<boolean>(ChatAIDisabledSettingId),
				run: async () => {
					const edit = () => this.commands.executeCommand<void>(CONFIGURE_DICTATION_INSTRUCTIONS_ACTION_ID);
					if (context.runAfterClose) return context.runAfterClose(edit);
					if (!context.closeSettings || await context.closeSettings()) await edit();
				},
			}]);
		this.subscription = form('dictation.subscription', localize('dictation.subscription.title', 'ChatGPT dictation'),
			localize('dictation.subscription.description', 'Uses your Codex login from Models to transcribe while you speak. Stop to review the final text.'),
			() => [{ id: 'subscription', kind: 'status', text: this.subscriptionStatus }], ['Codex', 'ChatGPT', 'subscription']);

		const mediaDevices = this.window.navigator.mediaDevices;
		if (mediaDevices) this._register(addDisposableListener(mediaDevices, 'devicechange', () => this.refresh()));
		if (backend) this._register(backend.onDidChangeConnection(() => { this.refresh(); this.changed.fire(); }));
		this._register(configuration.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(ChatAIDisabledSettingId)) this.changed.fire();
			const backendChanged = event.affectsConfiguration(DictationConfiguration.backend) || event.affectsConfiguration(DictationConfiguration.cloudProvider);
			if (backendChanged) this.languages = [];
			const cleanupChanged = event.affectsConfiguration(DictationConfiguration.llmCleanup) || event.affectsConfiguration(DictationConfiguration.llmCleanupModel);
			if (backendChanged || cleanupChanged || event.affectsConfiguration(DictationConfiguration.inputDevice) || event.affectsConfiguration(DictationConfiguration.language)) {
				this.refresh();
				this.changed.fire();
			}
		}));
		this._register(speech.onDidChangeState(() => this.refresh()));
		this._register(speechProviders.onDidChangeHasSpeechProvider(() => { this.refresh(); this.changed.fire(); }));
		this._register(chat.onDidChangeModels(() => this.refresh()));
	}

	public getItems(): readonly SettingsCompositionItem[] {
		const settings = new DefaultSettings();
		const setting = (id: string): SettingsCompositionItem => ({ kind: 'setting', setting: { ...settings.get(id), presentation: 'general' } });
		const items: SettingsCompositionItem[] = [
			setting(DictationConfiguration.enabled),
			setting(DictationConfiguration.showButton),
			setting(DictationSettingId.ShowTranscript),
			setting(DictationConfiguration.llmCleanup),
		];
		const cleanup = this.configuration.getValue<boolean>(DictationConfiguration.llmCleanup);
		if (cleanup) items.push(this.cleanupSelector);
		items.push(setting(DictationConfiguration.backend));
		if (!this.speechProviders.hasSpeechProvider) {
			items.push({ kind: 'setting', setting: this.selector(DictationConfiguration.inputDevice, localize({ bundle: 'ash', key: 'dictation.microphone' }, 'Microphone'), this.microphones) });
			if (this.languages.length) items.push({ kind: 'setting', setting: this.selector(DictationConfiguration.language, localize({ bundle: 'ash', key: 'dictation.language' }, 'Transcription language'), this.languages) });
		}
		const backend = dictationBackend(this.configuration);
		if (backend.type === 'cloud') {
			items.push(setting(DictationConfiguration.cloudProvider), this.cloudModel, this.cloudConnection);
		} else if (backend.type === 'local') {
			if (this.localTranscription.isSupported && !this.speechProviders.hasSpeechProvider) items.push(setting(DictationConfiguration.modelLoadTiming));

		} else {
			items.push(this.subscription);
		}
		if (cleanup || (backend.type === 'cloud' && backend.provider === 'openAi' && !this.speechProviders.hasSpeechProvider)) items.push(this.instructions);
		const title = localize('settings.dictation.group', 'Voice input');
		return [{
			kind: 'group', headingHost: 'workbench',
			group: {
				kind: 'group', id: 'dictation', title,
				description: localize('dictation.settings.description', 'Choose local or cloud transcription and manage local dictation models.'),
				keywords: ['dictation', 'speech', localize('sessions.settings.dictation', 'Dictation'), title],
			},
			children: items,
		}, ...[AgentsVoiceSettingId.Model, AgentsVoiceSettingId.ShowButton].filter(id => settings.all.some(setting => setting.id === id)).map(setting)];
	}

	private selector(id: string, title: string, options: readonly ISelectSettingOption[]): ISelectSetting {
		const configuration = configurationRegistry.getConfiguration(id) as IRegisteredConfiguration<string | boolean>;
		const binding = configurationSettingBinding(this.configuration, configuration);
		return {
			id, title, description: '', valueType: 'select', presentation: 'general', configuration, options,
			binding: {
				...binding,
				onDidChange: this.onDidChange,
				updateValue: value => this.configure(id, String(value), () => binding.updateValue(value)),
				resetValue: () => this.configure(id, String(binding.defaultValue), binding.resetValue),
			},
		};
	}

	public setVisible(visible: boolean): void {
		if (this.visible === visible) return;
		this.visible = visible;
		this.refresh();
	}

	private refresh(): void {
		const version = ++this.requestVersion;
		if (!this.visible) return;
		const backend = dictationBackend(this.configuration);
		if (this.configuration.getValue<boolean>(DictationConfiguration.llmCleanup)) void this.readCleanupModels(version);
		if (backend.type !== 'local') void this.readConnection(backend, version);
		if (!this.speechProviders.hasSpeechProvider) void this.readMicrophones(version);
		void this.readLanguages(backend, version);
	}

	private async configure(key: string, value: string, write: () => Promise<void>): Promise<void> {
		if (key !== DictationConfiguration.llmCleanupModel && this.speech.isBusy && value !== this.configuration.getValue<string>(key)) {
			if (key === DictationConfiguration.inputDevice && this.speech.analyserNode) await this.speech.switchMicrophone(this.window, value);
			else await this.speech.stopAndTranscribe();
		}
		await write();
	}

	private async readCleanupModels(version: number): Promise<void> {
		const models = await this.chat.listModels().catch(() => []);
		if (!this.isCurrent(version)) return;
		const options = models.map(({ model, displayName }) => ({
			value: model.provider + '/' + model.model,
			label: localize('dictation.cleanup.modelLabel', '{0} ({1})', displayName, model.provider),
		}));
		if (!structuralEquals(this.cleanupModels, options)) {
			this.cleanupModels = options;
			this.changed.fire();
		}
	}

	private async readMicrophones(version: number): Promise<void> {
		try {
			const { choices } = await readDictationMicrophones(this.window, this.configuration);
			if (!this.isCurrent(version)) return;
			const options = choices.map(({ id, label }) => ({ value: id, label }));
			if (!structuralEquals(this.microphones, options)) {
				this.microphones = options;
				this.changed.fire();
			}
		} catch (error) {
			if (this.isCurrent(version)) this.notifications.error(String(error));
		}
	}

	private async readLanguages(backend: DictationBackend, version: number): Promise<void> {
		try {
			const options = backend.type !== 'local' && !this.speechProviders.hasSpeechProvider && this.backend?.isConnected
				? await this.backend.getOptions(backend)
				: undefined;
			if (!this.isCurrent(version)) return;
			const languages = options?.languages ?? [];
			const configuredLanguage = this.configuration.getValue<string>(DictationConfiguration.language);
			const unavailableLanguage = configuredLanguage !== 'auto' && !languages.includes(configuredLanguage) ? [{ value: configuredLanguage, label: localize('dictation.unavailableLanguage', 'Language {0} is unavailable with this service', configuredLanguage) }] : [];
			const displayNames = new Intl.DisplayNames([this.window.document.documentElement.lang || 'en'], { type: 'language' });
			const choices = languages.length ? [...unavailableLanguage, { value: 'auto', label: localize({ bundle: 'ash', key: 'dictation.autoLanguage' }, 'Automatic language detection') }, ...languages.map(value => ({ value, label: displayNames.of(value)! }))] : [];
			if (!structuralEquals(this.languages, choices)) {
				this.languages = choices;
				this.changed.fire();
			}
		} catch (error) { if (this.isCurrent(version)) this.notifications.error(String(error)); }
	}

	private async readConnection(backend: DictationBackend, version: number): Promise<void> {
		let status: string;
		try {
			const providers = await this.chat.listModelProviders();
			if (backend.type === 'codex') {
				status = this.backend?.isConnected && providers.some(provider => provider.connection === 'chatgpt-subscription' && provider.ready)
					? localize('dictation.subscription.available', 'Available with your Codex login.')
					: localize('dictation.subscription.unavailable', 'Unavailable. Check your Codex login in Models.');
			} else {
				const connection = backend.type === 'cloud' && backend.provider === 'xai' ? 'xai' : 'openai';
				const provider = providers.find(provider => provider.connection === connection);
				status = provider?.apiKeyConfigured
					? localize('dictation.connections.configured', 'API key configured. This connection is shared with chat.')
					: localize('dictation.connections.missing', 'This cloud API service requires an API key. Configure it in Models.');
			}
		} catch {
			status = localize('dictation.connections.failed', 'Could not read the dictation connection.');
		}
		if (!this.isCurrent(version)) return;
		const previous = backend.type === 'codex' ? this.subscriptionStatus : this.connectionStatus;
		if (status === previous) return;
		if (backend.type === 'codex') this.subscriptionStatus = status;
		else this.connectionStatus = status;
		this.changed.fire();
	}

	private isCurrent(version: number): boolean {
		return !this.isDisposed && this.visible && this.requestVersion === version;
	}
}

/** Edits command defaults in the backend profile; grants and effective policy stay backend-owned. */
export class SandboxDefaultsModel extends Disposable implements ManagementFormModel {
	readonly categoryId = 'sandbox';
	get title(): string { return localize({ bundle: 'ash.settings', key: 'sandbox.title' }, 'Sandbox'); }
	get description(): string { return localize({ bundle: 'ash.settings', key: 'sandbox.description' }, 'Set file and network access defaults for Agent commands on the connected host.'); }
	get help(): string { return localize({ bundle: 'ash.settings', key: 'sandbox.help' }, 'Sandbox settings\nUse Tab to choose command file and network access, then Save sandbox defaults. These controls save backend profile defaults. Named permission profiles, managed constraints, directory grants, execution rules and approvals determine effective access. The diagnostics below describe the running backend. Running commands are unchanged. Workbench terminals use a separate host execution path. Refresh discards unsaved changes. Changes from another window require refreshing before saving. Escape closes this help and returns focus.'); }
	private readonly changed = this._register(new Emitter<void>());
	readonly onDidChange = this.changed.event;
	private snapshot: ExecutionSettingsSnapshot | undefined;
	private draft: ExecutionSettings | undefined;
	private visible = false;
	private busy = false;
	private dirty = false;
	private stale = false;
	private refreshRequested = false;
	private generation = 0;
	private message = '';

	constructor(
		@IAgentExecutionSettingsService private readonly execution: IAgentExecutionSettingsService,
		@IAppServerRemoteAgentService private readonly remote: IAppServerRemoteAgentService,
	) {
		super();
		this._register(execution.onDidChange(() => {
			if (!this.visible) return;
			if (this.busy) { this.refreshRequested = true; return; }
			if (this.dirty) {
				this.stale = true;
				this.message = localize({ bundle: 'ash.settings', key: 'sandbox.changed' }, 'Backend settings changed. Refresh before saving; refresh discards your draft.');
				this.changed.fire();
			} else { void this.refresh(); }
		}));
		const connectionChanged = (): void => {
			this.generation++;
			this.snapshot = this.draft = undefined;
			this.dirty = this.stale = this.busy = false;
			this.message = '';
			if (this.visible) void this.refresh();
		};
		this._register(remote.onDidChangeConnection(connectionChanged));
		this._register(remote.onDidChangeConnectionState(connectionChanged));
	}

	get fields(): readonly ManagementFormField[] {
		const editable = !!this.snapshot && !this.busy && this.remote.connectionState === 'connected';
		return [
			{ id: 'files', kind: 'select', label: localize({ bundle: 'ash.settings', key: 'execution.files' }, 'Command file access'), value: this.draft?.commandFileAccess ?? 'readOnly', options: [{ value: 'readOnly', label: localize({ bundle: 'ash.settings', key: 'execution.readOnly' }, 'Read only') }, { value: 'directoryWrite', label: localize({ bundle: 'ash.settings', key: 'execution.directoryWrite' }, 'Write in authorized directories') }], enabled: editable, setValue: value => { if (this.draft && (value === 'readOnly' || value === 'directoryWrite')) this.edit({ ...this.draft, commandFileAccess: value }); } },
			{ id: 'network', kind: 'select', label: localize({ bundle: 'ash.settings', key: 'execution.network' }, 'Command network access'), value: this.draft?.commandNetworkAccess ?? 'denied', options: [{ value: 'denied', label: localize({ bundle: 'ash.settings', key: 'execution.denied' }, 'Blocked') }, { value: 'allowed', label: localize({ bundle: 'ash.settings', key: 'execution.allowed' }, 'Allowed') }], enabled: editable, setValue: value => { if (this.draft && (value === 'denied' || value === 'allowed')) this.edit({ ...this.draft, commandNetworkAccess: value }); } },
			{ id: 'save', kind: 'action', label: localize({ bundle: 'ash.settings', key: 'sandbox.save' }, 'Save sandbox defaults'), enabled: editable && this.dirty && !this.stale, run: () => this.save() },
			{ id: 'refresh', kind: 'action', label: localize({ bundle: 'ash.settings', key: 'execution.refresh' }, 'Refresh'), enabled: !this.busy, run: () => this.refresh() },
			{ id: 'scope', kind: 'status', text: localize({ bundle: 'ash.settings', key: 'sandbox.scope' }, 'Saved defaults apply to newly prepared Agent commands after backend reload. A selected permission profile overrides these defaults; managed constraints and directory grants still apply. Approvals and execution rules can change individual requests. Workbench terminals are separate. Running commands are not stopped.') },
			{ id: 'status', kind: 'status', text: this.message },
		];
	}

	setVisible(visible: boolean): void {
		if (this.visible === visible) return;
		this.visible = visible;
		if (visible) void this.refresh();
		else { this.generation++; this.busy = false; }
	}

	private current(generation: number): boolean { return !this.isDisposed && this.visible && this.generation === generation; }
	private edit(draft: ExecutionSettings): void { this.draft = draft; this.dirty = true; this.changed.fire(); }
	private async refresh(): Promise<void> {
		if (!this.visible || this.remote.connectionState !== 'connected') { this.changed.fire(); return; }
		const generation = ++this.generation;
		this.busy = true; this.message = ''; this.changed.fire();
		try {
			do {
				this.refreshRequested = false;
				const snapshot = await this.execution.read();
				if (!this.current(generation)) return;
				this.snapshot = snapshot; this.draft = snapshot.settings;
			} while (this.refreshRequested);
			this.dirty = this.stale = false;
		} catch (error) {
			if (this.current(generation)) { this.snapshot = undefined; this.message = localize({ bundle: 'ash.settings', key: 'sandbox.readFailed' }, 'Could not read sandbox defaults: {0}', String(error)); }
		} finally { if (this.current(generation)) { this.busy = false; this.changed.fire(); } }
	}

	private async save(): Promise<void> {
		if (!this.snapshot || !this.draft || this.busy || this.stale || !this.dirty) return;
		const generation = ++this.generation;
		this.busy = true; this.changed.fire();
		try {
			// Preserve the approval mode from the same revision; conflicts are never retried silently.
			await this.execution.configure(this.draft, this.snapshot.revision);
			if (this.current(generation)) await this.refresh();
		} catch (error) {
			if (this.current(generation)) { this.stale = true; this.message = localize({ bundle: 'ash.settings', key: 'sandbox.saveFailed' }, 'Could not save sandbox defaults. Refresh before trying again: {0}', String(error)); }
		} finally { if (this.current(generation)) { this.busy = false; this.changed.fire(); } }
	}
}

interface SandboxDiagnosticsSnapshot {
	readonly catalog: AgentCapabilitiesSnapshot;
	readonly directories: readonly WorkspaceTrustEntry[];
}

/** The effective backend policy is a read-only report, independent of the editable draft. */
export class SandboxDiagnosticsModel extends ManagementSnapshot<SandboxDiagnosticsSnapshot> implements ManagementFormModel {
	readonly categoryId = 'sandbox';
	readonly itemId = 'sandbox.diagnostics';
	readonly groupId = null;
	readonly keywords = ['diagnostics', 'isolation', 'directory grants'];

	constructor(
		@IAgentCapabilitiesService capabilities: IAgentCapabilitiesService,
		@IAppServerRemoteAgentService remote: IAppServerRemoteAgentService,
		@IWorkspaceTrustApi workspaceTrust: IWorkspaceTrustApi,
		@ILocalizationService private readonly localization: ILocalizationService,
		@IAgentExecutionSettingsService execution?: IAgentExecutionSettingsService,
	) {
		super(async token => {
			const catalog = await capabilities.read();
			const directories = catalog.directoryGrantsReadable && !token.isCancellationRequested
				? (await workspaceTrust.listDirectories()).entries : [];
			return { catalog, directories };
		}, remote);
		this._register(workspaceTrust.onDidChangeTrust(() => void this.refresh()));
		this._register(capabilities.onDidChange(() => void this.refresh()));
		if (execution) this._register(execution.onDidChange(() => void this.refresh()));
	}

	get title(): string { return this.label('categories.sandbox.label', 'Sandbox'); }
	get description(): string { return this.label('capabilities.sandbox.note', 'The process sandbox is selected for each command. Its policy controls filesystem writes, visible directories, and network access; the backend can reject a request before launch.'); }
	get help(): string { return this.description; }
	get fields(): readonly ManagementFormField[] {
		const snapshot = this.snapshot.value;
		return [
			{ id: 'status', kind: 'status', text: this.status },
			{ id: 'report', kind: 'report', label: this.title, blocks: snapshot ? this.report(snapshot) : [] },
		];
	}

	private get status(): string {
		switch (this.snapshot.kind) {
			case 'idle': case 'ready': return '';
			case 'loading': return this.label('capabilities.loading', 'Loading capabilities…');
			case 'error': return this.label('capabilities.failed', 'Could not load agent capabilities.');
			case 'disconnected': return this.label('capabilities.disconnected', 'App Server is disconnected.');
		}
	}

	private report({ catalog, directories }: SandboxDiagnosticsSnapshot): readonly ManagementReportBlock[] {
		const blocks: ManagementReportBlock[] = [];
		const paragraph = (text: string) => blocks.push({ kind: 'paragraph', text });
		const policy = catalog.sandboxPolicy;
		if (policy) {
			const files = policy.fileSystem === 'readOnly' ? this.label('sandbox.files.readOnly', 'Read only') : policy.fileSystem === 'directoryWrite' ? this.label('sandbox.files.directoryWrite', 'Write in authorized directories') : this.label('sandbox.files.fullAccess', 'Full access');
			paragraph(this.label('sandbox.effective', 'Current backend command policy: {0}; files: {1}; network: {2}.', { 0: policy.profile, 1: files, 2: this.networkLabel(policy.network) }));
			paragraph(policy.hostRead === 'host' ? this.label('sandbox.hostRead.host', 'Host files are readable, subject to path restrictions.') : this.label('sandbox.hostRead.grantedRoots', 'Host reads are limited to granted roots and required tooling.'));
			if (policy.managedConstraints) paragraph(this.label('sandbox.managed', 'Managed host constraints are applied to this policy.'));
			if (policy.pathRuleCount) paragraph(this.label('sandbox.pathRules', 'Resolved path rules: {0}.', { 0: policy.pathRuleCount }));
		}
		paragraph(this.description);
		paragraph(catalog.localProcessSandboxConfigured
			? this.label('capabilities.sandbox.backends', 'Configured backend candidates:') + ' ' + catalog.sandboxBackends.join(', ')
			: this.label('capabilities.sandbox.unavailable', 'Local process execution is not configured in this environment.'));
		if (catalog.sandboxDiagnostics.length) {
			paragraph(this.label('sandbox.preflight', 'Process preparation checks use the current file policy and isolation model, with each network mode checked separately. No command is launched. Workbench terminals use a separate execution path.'));
			const readiness = {
				ready: this.label('capabilities.sandbox.ready', 'Preparation passed'),
				unsupported: this.label('capabilities.sandbox.unsupported', 'Policy unsupported'),
				unavailable: this.label('capabilities.sandbox.backendUnavailable', 'Backend unavailable'),
			};
			blocks.push({
				kind: 'list', rows: catalog.sandboxDiagnostics.map(diagnostic => ({
					text: diagnostic.backend + ' · ' + this.networkLabel(diagnostic.network) + ' · ' + readiness[diagnostic.readiness.type] +
						(diagnostic.readiness.type === 'ready' ? '' : ': ' + diagnostic.readiness.reason),
				}))
			});
		}
		blocks.push({ kind: 'heading', text: this.label('capabilities.sandbox.directories', 'Configured directory grants') });
		if (!catalog.directoryGrantsReadable) {
			paragraph(this.label('capabilities.sandbox.hostOnly', 'Directory grants can only be inspected by the desktop host.'));
		} else {
			paragraph(this.label('capabilities.sandbox.directoryNote', 'These saved grants are an upper bound. A session can use a narrower selection, and each tool checks its requested path.'));
			if (directories.length) {
				blocks.push({
					kind: 'list', rows: directories.map(directory => ({
						title: directory.path ?? directory.dir,
						text: directory.permissions.map(permission => this.label('capabilities.permission.' + permission, workspaceTrustPermissionNames[permission])).join(', '),
					}))
				});
			} else {
				paragraph(this.label('capabilities.sandbox.noDirectories', 'No directory grants are configured.'));
			}
		}
		return blocks;
	}

	private networkLabel(network: 'denied' | 'managed' | 'allowed'): string {
		switch (network) {
			case 'denied': return this.label('capabilities.sandbox.network.denied', 'Network denied');
			case 'managed': return this.label('capabilities.sandbox.network.managed', 'Managed network');
			case 'allowed': return this.label('capabilities.sandbox.network.allowed', 'Network allowed');
		}
	}

	private label(key: string, fallback: string, parameters?: LocalizationParameters): string {
		return this.localization.translate('ash.settings', key, fallback, parameters);
	}
}

registerSettingsSection({
	id: AgentDefinitionsSettingsId, categoryId: 'agents',
	model: new SyncDescriptor(AgentDefinitionsSettings),
	accessibleViewProviderId: AccessibleViewProviderId.AgentRolesSettings,
	accessibilityVerbositySettingId: AccessibilityVerbositySettingId.AgentRolesSettings,
});
registerSettingsSection({
	id: 'dictation', categoryId: 'voice-input',
	createModel: (instantiation, context) => instantiation.createInstance(DictationSettingsModel, context),
	accessibleViewProviderId: AccessibleViewProviderId.DictationModels,
	accessibilityVerbositySettingId: AccessibilityVerbositySettingId.DictationModels,
});
registerSettingsSection({
	id: 'sandbox.section', categoryId: 'sandbox', host: 'workbench', loadOnMount: true,
	model: new SyncDescriptor(SandboxDefaultsModel),
	accessibleViewProviderId: AccessibleViewProviderId.SandboxSettings,
	accessibilityVerbositySettingId: AccessibilityVerbositySettingId.SandboxSettings,
});

registerSettingsSection({
	id: 'sandbox.diagnostics', categoryId: 'sandbox', host: 'workbench', loadOnMount: true,
	model: new SyncDescriptor(SandboxDiagnosticsModel),
	accessibleViewProviderId: AccessibleViewProviderId.SandboxSettings,
	accessibilityVerbositySettingId: AccessibilityVerbositySettingId.SandboxSettings,
});

registerEditorPane({
	id: SettingsEditorId,
	name: 'Settings',
	canOpen: input => isSettingsEditorInput(input) ? EditorPaneMatch.Default : EditorPaneMatch.None,
	create: options => {
		if (!options.instantiationService) throw new Error('Settings editor requires the Instantiation Service');
		return options.instantiationService.createInstance(SettingsEditor);
	},
});

registerWorkbenchContribution(PreferencesContribution.ID, WorkbenchPhase.BlockStartup, accessor => PreferencesContribution.create(accessor));

registerEditorPane({
	id: KeybindingsEditor.ID,
	name: 'Keyboard Shortcuts',
	canOpen: input => isKeybindingsEditorInput(input) ? EditorPaneMatch.Default : EditorPaneMatch.None,
	create: options => {
		if (!options.instantiationService) throw new Error('Keyboard Shortcuts requires the editor service scope');
		return options.instantiationService.createInstance(KeybindingsEditor);
	},
});

configurationRegistry.registerConfiguration({
	key: AccessibilityVerbositySettingId.NetworkSettings,
	defaultValue: true,
	parse(value: unknown): boolean {
		if (typeof value !== 'boolean') { throw new TypeError('Network accessibility verbosity must be boolean'); }
		return value;
	},
	setting: {
		valueType: 'boolean',
		get title() { return localize('network.verbosity', 'Network accessibility help'); },
		get description() { return localize('network.verbosityDescription', 'Announce how to open accessibility help in network settings.'); },
	},
});

/** Keeps transport state in App Server and supplies its Settings controls as service fields. */
class NetworkSettingsModel extends Disposable implements SettingsCompositionModel {
	private readonly changed = this._register(new Emitter<void>());
	public readonly onDidChange = this.changed.event;
	private statusMessage: (() => string) | undefined;
	private snapshot: NetworkSnapshot | undefined;
	private report: NetworkDiagnostics | undefined;
	private visible = false;
	private busy = false;
	private version = 0;
	private readonly forms: readonly SettingsCompositionItem[];

	constructor(
		@INetworkDiagnosticsService private readonly network: INetworkDiagnosticsService,
		@IClipboardService private readonly clipboard: IClipboardService,
		@IAppServerRemoteAgentService remote: IAppServerRemoteAgentService,
	) {
		super();
		const settings = this;
		const form = (id: string, title: () => string, description: () => string, keywords: readonly string[], fields: () => readonly ManagementFormField[]): SettingsCompositionItem => ({
			kind: 'form',
			model: {
				categoryId: 'network', itemId: id, groupId: 'network.services', keywords,
				get title() { return title(); },
				get description() { return description(); },
				get help() { return localize('network.help', 'Network settings\nUse Tab to reach HTTP compatibility mode, Copy domains, Show, Refresh, and Run diagnostic. HTTP/2 negotiates the supported protocol; HTTP/1.1 restricts subsequent application HTTP requests. Existing requests continue. Show lists configured service hosts and routes. An HTTP response proves reachability, including 401 and 404; account checks are separate. Refresh reads the current backend configuration. Use the accessible view to read domains and diagnostic results.'); },
				get accessibleContent() { return settings.accessibleContent; },
				get ariaBusy() { return settings.busy; },
				get fields() { return fields(); },
			},
		});
		this.forms = [
			form('network.http', () => localize('network.http.title', 'HTTP compatibility mode'),
				() => localize('network.http.description', 'Prefer HTTP/2 for application HTTP requests. Select HTTP/1.1 for incompatible proxies or VPNs. Changes apply to subsequent requests; existing requests continue.'),
				['HTTP/2', 'HTTP/1.1', 'proxy', 'VPN'], () => [{
					id: 'mode', kind: 'select', label: localize('network.http.title', 'HTTP compatibility mode'),
					value: this.snapshot?.httpMode ?? 'http2', enabled: this.canChange,
					options: [{ value: 'http2', label: localize('network.http2', 'HTTP/2 (recommended)') }, { value: 'http1', label: 'HTTP/1.1' }],
					setValue: value => { void this.configure(value as HttpCompatibilityMode); },
				}]),
			form('network.domains', () => localize('network.domains.title', 'Required domains'),
				() => localize('network.domains.description', 'Service hosts used by configured model connections and Ash services. Add them to your firewall or proxy allowlist.'),
				['firewall', 'hosts', 'allowlist', 'domains'], () => [
					{ id: 'copy', kind: 'action', label: localize('network.copy', 'Copy domains'), enabled: this.canChange && !!this.snapshot?.targets.length, run: () => this.copyDomains() },
					{ id: 'refresh', kind: 'action', label: localize('network.refresh', 'Refresh'), enabled: !this.busy, run: () => this.refresh() },
					{ id: 'domains', kind: 'details', label: localize('network.show', 'Show'), expandedLabel: localize('network.hide', 'Hide'), lines: this.domainLines },
				]),
			form('network.diagnostics', () => localize('network.diagnostics.title', 'Network diagnostics'),
				() => localize('network.diagnostics.description', 'Check connectivity through the application transport. HTTP reachability and signed-in account checks are reported separately.'),
				['DNS', 'TLS', 'certificate', 'connectivity', 'diagnostic'], () => [
					{ id: 'run', kind: 'action', label: localize('network.run', 'Run diagnostic'), enabled: this.canChange, run: () => this.run() },
					{ id: 'status', kind: 'status', text: this.statusText },
					{ id: 'results', kind: 'report', label: '', blocks: this.results.length ? [{ kind: 'list', rows: this.results.map(text => ({ text })) }] : [] },
				]),
		];
		this._register(remote.onDidChangeConnectionState(state => {
			if (state !== 'connected') this.invalidate();
			else if (this.visible && !this.snapshot) void this.refresh();
		}));
		this._register(remote.onDidChangeConnection(() => {
			this.invalidate();
			if (this.visible) void this.refresh();
		}));
	}

	public getItems(): readonly SettingsCompositionItem[] {
		const title = localize('network.group', 'Network');
		return [{ kind: 'group', group: { kind: 'group', id: 'network.services', title, description: '', keywords: ['network', title] }, children: this.forms }];
	}

	private get canChange(): boolean { return !!this.snapshot && !this.busy; }
	private get domainLines(): readonly string[] { return this.snapshot?.targets.map(target => this.targetText(target)) ?? []; }
	private get statusText(): string { return this.statusMessage?.() ?? ''; }

	private get accessibleContent(): string {
		const mode = this.snapshot ? this.snapshot.httpMode === 'http1' ? 'HTTP/1.1' : 'HTTP/2' : '';
		return [mode, ...this.domainLines, this.statusText, ...this.results].join('\n');
	}

	private get results(): readonly string[] {
		const report = this.report;
		return report?.checks.map(check => {
			const target = report.network.targets.find(target => target.id === check.targetId);
			const name = target ? this.targetText(target) : localize('network.account', '{0} account', check.connection);
			const outcome = check.outcome;
			switch (outcome.type) {
				case 'reachable': return `${name} — ${localize('network.reachable', 'Reachable (HTTP {0})', outcome.httpStatus)}`;
				case 'accountAvailable': return `${name} — ${localize('network.accountAvailable', 'Account available')}`;
				case 'failed': return `${name} — ${this.failureText(outcome.failure)}`;
			}
		}) ?? [];
	}

	public setVisible(visible: boolean): void {
		if (this.visible === visible) { return; }
		this.visible = visible;
		if (visible && !this.busy) { void this.refresh(); }
	}

	private invalidate(): void {
		this.version++;
		this.snapshot = undefined;
		this.report = undefined;
		this.busy = false;
		this.statusMessage = () => localize('network.disconnected', 'App Server is disconnected.');
		this.changed.fire();
	}

	private async refresh(): Promise<void> {
		if (this.busy) { return; }
		const version = ++this.version;
		this.busy = true;
		this.statusMessage = () => localize('network.loading', 'Reading network configuration…');
		this.changed.fire();
		try {
			const snapshot = await this.network.read();
			if (this.isDisposed || version !== this.version) { return; }
			this.snapshot = snapshot;
			this.report = undefined;
			if (snapshot.targets.length) { this.statusMessage = undefined; }
			else { this.statusMessage = () => localize('network.empty', 'No service hosts are configured.'); }
		} catch {
			if (this.isDisposed || version !== this.version) { return; }
			this.snapshot = undefined;
			this.report = undefined;
			this.statusMessage = () => localize('network.readFailed', 'Could not read network configuration. Connect to App Server and refresh.');
		} finally {
			if (!this.isDisposed && version === this.version) { this.busy = false; this.changed.fire(); }
		}
	}

	private async configure(mode: HttpCompatibilityMode): Promise<void> {
		if (!this.snapshot || this.busy) { return; }
		const version = ++this.version;
		this.busy = true;
		this.statusMessage = () => localize('network.saving', 'Saving HTTP compatibility mode…');
		this.changed.fire();
		try {
			await this.network.configureHttp(mode, this.snapshot.revision);
			const snapshot = await this.network.read();
			if (this.isDisposed || version !== this.version) { return; }
			this.snapshot = snapshot;
			this.report = undefined;
			this.statusMessage = () => localize('network.saved', 'HTTP compatibility mode saved. Subsequent requests use the selected mode.');
		} catch {
			if (this.isDisposed || version !== this.version) { return; }
			this.statusMessage = () => localize('network.saveFailed', 'Could not save HTTP compatibility mode. Refresh the configuration before trying again.');
		} finally {
			if (!this.isDisposed && version === this.version) { this.busy = false; this.changed.fire(); }
		}
	}

	private async run(): Promise<void> {
		if (!this.snapshot || this.busy) { return; }
		const version = ++this.version;
		this.busy = true;
		this.report = undefined;
		this.statusMessage = () => localize('network.running', 'Checking service connectivity…');
		this.changed.fire();
		try {
			const report = await this.network.run();
			if (this.isDisposed || version !== this.version) { return; }
			this.report = report;
			this.snapshot = report.network;
			this.statusMessage = () => localize('network.completed', 'Network diagnostic completed.');
		} catch {
			if (this.isDisposed || version !== this.version) { return; }
			this.statusMessage = () => localize('network.runFailed', 'Could not complete the network diagnostic.');
		} finally {
			if (!this.isDisposed && version === this.version) { this.busy = false; this.changed.fire(); }
		}
	}

	private async copyDomains(): Promise<void> {
		if (!this.snapshot) { return; }
		const version = this.version;
		try {
			await this.clipboard.writeText([...new Set(this.snapshot.targets.map(target => target.host))].sort().join('\n'));
			if (!this.isDisposed && version === this.version) { this.statusMessage = () => localize('network.copied', 'Domains copied.'); this.changed.fire(); }
		} catch {
			if (!this.isDisposed && version === this.version) { this.statusMessage = () => localize('network.copyFailed', 'Could not copy domains.'); this.changed.fire(); }
		}
	}

	private targetText(target: NetworkTarget): string {
		const purposes = {
			model: localize('network.purpose.model', 'Model'), signIn: localize('network.purpose.signIn', 'Sign-in'),
			usage: localize('network.purpose.usage', 'Usage'), service: localize('network.purpose.service', 'Service'),
		};
		let route: string;
		switch (target.route.type) {
			case 'direct': route = localize('network.route.direct', 'Direct'); break;
			case 'blocked': route = localize('network.route.blocked', 'Blocked by policy'); break;
			case 'proxy': route = localize('network.route.proxy', 'Proxy {0}:{1}', target.route.host, target.route.port); break;
		}
		return localize('network.target', '{0}:{1} · {2} · {3} · {4}', target.host, target.port, target.displayName, purposes[target.purpose], route);
	}

	private failureText(failure: NetworkFailure): string {
		const failures: Record<NetworkFailure, string> = {
			dns: localize('network.failure.dns', 'DNS lookup failed'), proxy: localize('network.failure.proxy', 'Proxy connection failed'),
			tls: localize('network.failure.tls', 'TLS handshake failed'), certificateConfiguration: localize('network.failure.certificateConfiguration', 'Certificate configuration failed'),
			connect: localize('network.failure.connect', 'Connection failed'), timeout: localize('network.failure.timeout', 'Request timed out'),
			policy: localize('network.failure.policy', 'Blocked by network policy'), configuration: localize('network.failure.configuration', 'Invalid transport configuration'),
			request: localize('network.failure.request', 'Request failed'), authentication: localize('network.failure.authentication', 'Sign-in required'),
			accountChanged: localize('network.failure.accountChanged', 'Account changed during the check'), accountOperation: localize('network.failure.accountOperation', 'Account check failed'),
		};
		return failures[failure];
	}

}

registerSettingsSection({
	id: 'network', categoryId: 'network', host: 'workbench',
	createModel: instantiation => instantiation.createInstance(NetworkSettingsModel),
	accessibleViewProviderId: AccessibleViewProviderId.NetworkSettings,
	accessibilityVerbositySettingId: AccessibilityVerbositySettingId.NetworkSettings,
});

registerSettingsSection({
	id: 'github', categoryId: 'github',
	createForm: (instantiation, context, owner) => owner.add(instantiation.createInstance(GitHubSettingsModel, context.closeSettings ?? (async () => true))),
	accessibleViewProviderId: AccessibleViewProviderId.GitHubSettings,
	accessibilityVerbositySettingId: AccessibilityVerbositySettingId.GitHubSettings,
});
registerSettingsSection({
	id: chatDebugSettingsId, categoryId: chatDebugSettingsId, host: 'workbench', model: new SyncDescriptor(ChatDebugSettingsModel),
	accessibleViewProviderId: AccessibleViewProviderId.ChatDebugSettings,
	accessibilityVerbositySettingId: AccessibilityVerbositySettingId.ChatDebugSettings,
});
registerSettingsSection(profileUsageSection);
registerSettingsSection(memorySettingsSection);
