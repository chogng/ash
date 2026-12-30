import type { ModelRef } from '../../../services/chat/common/chatService.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { equalSets } from '../../../../base/common/collections.js';
import { isRecord } from '../../../../base/common/types.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import type { ModelCatalogEntry } from '../../../services/chat/common/modelCatalog.js';
import { modelRefIdentity } from '../../../services/chat/common/modelCatalog.js';
import { ModelCatalogConfiguration, type ModelVisibilityPreference } from '../common/languageModelsConfiguration.js';
import type { ILanguageModelsConfigurationService } from '../common/languageModelsConfiguration.js';

export const ChatModelPreferences = Object.freeze({ selectedModelStorageKey: 'chat.currentLanguageModel.chat' });

// Ash stores the default IDE and Agents profiles separately. Both use application storage here.
const visibilityKey = 'chatModelVisibility';

export class LanguageModelsConfigurationService extends Disposable implements ILanguageModelsConfigurationService {
	declare readonly _serviceBrand: undefined;
	private readonly changed = this._register(new Emitter<void>());
	public readonly onDidChangeModels = this.changed.event;
	private hiddenModels: ReadonlySet<string>;

	constructor(private readonly preferences: { readonly selectedModelStorageKey: string; }, @IConfigurationService private readonly configuration: IConfigurationService, @IStorageService private readonly storage: IStorageService) {
		super();
		this.hiddenModels = this.readHiddenModels();
		this._register(storage.onDidChangeValue(event => {
			if (event.scope === StorageScope.PROFILE && event.key === this.preferences.selectedModelStorageKey) { this.changed.fire(); }
			if (event.scope === StorageScope.APPLICATION && event.key === visibilityKey) { this.reloadVisibility(); }
		}));
		this._register(configuration.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(ModelCatalogConfiguration.hiddenModels)) { this.reloadVisibility(); }
		}));
	}

	public getDefaultNewChatModel(models: readonly ModelCatalogEntry[], savedModel?: ModelRef | null): ModelRef | undefined {
		const remembered = this.storage.get(this.preferences.selectedModelStorageKey, StorageScope.PROFILE);
		// Manual picker choices are saved in the backend; the UI profile only overrides that choice with Auto.
		if (remembered?.toLowerCase() === 'auto') { return undefined; }
		if (savedModel !== undefined) { return savedModel ?? undefined; }
		if (!remembered) { return undefined; }
		const match = models.find(entry => `${entry.model.provider}/${entry.model.model}`.toLowerCase() === remembered.toLowerCase());
		if (match) { return match.model; }
		const unqualified = models.filter(entry => entry.model.model.toLowerCase() === remembered.toLowerCase());
		return unqualified.length === 1 ? unqualified[0].model : undefined;
	}

	public rememberSelectedModel(model: ModelRef | undefined | null): void {
		if (model === null) { this.storage.remove(this.preferences.selectedModelStorageKey, StorageScope.PROFILE); return; }
		const value = model ? `${model.provider}/${model.model}` : 'auto';
		this.storage.store(this.preferences.selectedModelStorageKey, value, StorageScope.PROFILE, StorageTarget.USER);
	}

	public isModelVisible(model: ModelRef): boolean {
		return !this.hiddenModels.has(modelRefIdentity(model));
	}

	public async setModelVisible(model: ModelRef, visible: boolean): Promise<void> {
		if (visible === this.isModelVisible(model)) { return; }
		const hidden = new Set(this.hiddenModels);
		const id = modelRefIdentity(model);
		if (visible) { hidden.delete(id); } else { hidden.add(id); }
		this.saveVisibility(hidden);
	}

	public async removeProviderPreferences(connection: string): Promise<void> {
		const prefix = modelRefIdentity({ provider: connection, model: '' });
		const retained = [...this.hiddenModels].filter(id => !id.startsWith(prefix));
		if (retained.length !== this.hiddenModels.size) { this.saveVisibility(retained); }
	}

	private saveVisibility(hidden: Iterable<string>): void {
		// Keep an empty list so restoring the last model supersedes legacy settings too.
		this.storage.store(visibilityKey, JSON.stringify({ hiddenModels: [...hidden] }), StorageScope.APPLICATION, StorageTarget.USER);
	}

	private reloadVisibility(): void {
		const next = this.readHiddenModels();
		if (equalSets(this.hiddenModels, next)) { return; }
		this.hiddenModels = next;
		this.changed.fire();
	}

	private readHiddenModels(): ReadonlySet<string> {
		const raw = this.storage.get(visibilityKey, StorageScope.APPLICATION);
		if (raw !== undefined) {
			try {
				const value: unknown = JSON.parse(raw);
				if (isRecord(value) && Array.isArray(value.hiddenModels)) {
					return new Set(value.hiddenModels.filter((id): id is string => typeof id === 'string'));
				}
			} catch { /* Fall back to the old setting if storage is corrupt. */ }
		}
		const legacy = this.configuration.getValue<readonly ModelVisibilityPreference[]>(ModelCatalogConfiguration.hiddenModels);
		return new Set(legacy.filter(model => !model.visible).map(modelRefIdentity));
	}
}
