import { languagePackCatalog as chineseCatalog } from '../../../.build/desktop/localization/localizationCatalog.zh-CN.js';
import { setNlsMessages } from '../../../src/ash/nls.js';

export function setDisplayLanguage(locale: string): void {
	setNlsMessages(locale, locale === 'zh-CN' ? chineseCatalog.bundles : {});
}
