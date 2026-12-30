import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { registerSingleton, InstantiationType } from '../../../../platform/instantiation/common/extensions.js';
import type { IPartsSplash } from '../../../../platform/theme/common/themeService.js';
import { ISplashStorageService, browserSplashStorageKey } from './splash.js';

class BrowserSplashStorageService implements ISplashStorageService {
	declare readonly _serviceBrand: undefined;
	constructor(@ILayoutService private readonly layoutService: ILayoutService) { }

	async saveWindowSplash(splash: IPartsSplash): Promise<void> {
		const ownerWindow = this.layoutService.mainContainer.ownerDocument.defaultView!;
		ownerWindow.localStorage.setItem(browserSplashStorageKey(ownerWindow), JSON.stringify(splash));
	}
}

registerSingleton(ISplashStorageService, BrowserSplashStorageService, InstantiationType.Delayed);
