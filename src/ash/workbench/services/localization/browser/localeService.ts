import { builtinLanguagePackSources } from '../../../../../../.build/desktop/localization/localizationCatalogLoader.js';
import { getWindows } from '../../../../base/browser/window.js';
import { TaskQueue } from '../../../../base/common/async.js';
import { onUnexpectedError } from '../../../../base/common/errors.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { getNLSLanguage, setNlsMessages } from '../../../../nls.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { findBuiltinLanguage, resolveLanguagePackCatalog } from '../../../../platform/languagePacks/common/languagePackCatalog.js';
import type { LanguagePackCatalog } from '../../../../platform/languagePacks/common/languagePackContract.js';
import { ILanguagePackStore } from '../../../../platform/languagePacks/common/languagePackStore.js';
import { ILanguagePackService, type ILanguagePackItem } from '../../../../platform/languagePacks/common/languagePacks.js';
import { IHostService } from '../../host/browser/host.js';
import { LocalizationConfiguration, type ILocaleService } from '../common/locale.js';

/** Serialize selections from Settings and the Command Palette, including resets. */
export class WorkbenchLocaleService extends Disposable implements ILocaleService {
	declare readonly _serviceBrand: undefined;
	private readonly changes = new TaskQueue();
	public readonly whenReady: Promise<void>;

	constructor(
		@IConfigurationService private readonly configuration: IConfigurationService,
		@ILanguagePackService private readonly languagePacks: ILanguagePackService,
		@ILanguagePackStore private readonly store: ILanguagePackStore,
		@IHostService private readonly host: IHostService,
	) {
		super();
		this.whenReady = languagePacks.whenReady;
		// The profile settings watcher covers other windows and edits to settings.json.
		// Read the latest committed value when the queue drains, including after our own writes.
		this._register(configuration.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(LocalizationConfiguration.locale)) {
				void this.changes.schedule(() => this.syncPreference()).catch(onUnexpectedError);
			}
		}));
	}

	public get locale(): string { return getNLSLanguage(); }

	public setLocale(item: ILanguagePackItem): Promise<void> {
		return this.changes.schedule(() => this.applyLocale(item.id));
	}

	public clearLocalePreference(): Promise<void> {
		return this.changes.schedule(() => this.applyLocale(undefined));
	}

	private async syncPreference(): Promise<void> {
		if (this.isDisposed) return;
		const preference = this.configuration.getValue<string>(LocalizationConfiguration.locale) ?? 'en';
		if (preference === this.locale) return;
		const catalog = await resolveLanguagePackCatalog(preference, builtinLanguagePackSources, this.store);
		if (!this.isDisposed && preference === (this.configuration.getValue<string>(LocalizationConfiguration.locale) ?? 'en')) {
			await this.activate(catalog);
		}
	}

	private async applyLocale(preference: string | undefined): Promise<void> {
		const id = preference ?? 'en';
		const builtin = findBuiltinLanguage(builtinLanguagePackSources, id);
		if (!builtin) await this.whenReady;
		const catalog = builtin ? await builtin.load() : await this.languagePacks.getCatalog(id);
		if (!catalog) { throw new RangeError(`Locale '${id}' is not installed`); }
		this.assertNotDisposed();
		// Only downloaded catalogs need a durable copy before saving the preference.
		if (!builtin) await this.store.write(catalog);
		await this.configuration.updateValue(LocalizationConfiguration.locale, preference === undefined ? undefined : catalog.locale);
		await this.activate(catalog);
	}

	private async activate(catalog: LanguagePackCatalog): Promise<void> {
		if (this.isDisposed || catalog.locale === this.locale) return;
		this.languagePacks.activateCatalog?.(catalog);
		for (const { window } of getWindows()) window.document.documentElement.lang = catalog.locale;
		setNlsMessages(catalog.locale, catalog.bundles);
		await this.host.setDisplayLanguage?.(catalog);
	}
}
