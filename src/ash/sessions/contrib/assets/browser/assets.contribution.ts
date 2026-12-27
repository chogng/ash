import { registerLibraryPage } from '../../library/browser/libraryPage.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { ArtifactAssetAccess, IArtifactAssetAccess } from './artifactAssetAccess.js';
import { registerAssetCardActions } from './assetCardActions.js';
import { AssetsPage, registerAssetCatalogActions } from './assetsPage.js';
import { ISavedAssets, SavedAssets } from './savedAssets.js';
import './saveChatAsset.contribution.js';

registerLibraryPage({
	id: 'assets', order: 30, get title() { return AssetsPage.title; },
	mount: (instantiation, host) => instantiation.createInstance(AssetsPage, host),
});

registerAssetCatalogActions();
registerAssetCardActions();
registerSingleton(ISavedAssets, SavedAssets, InstantiationType.Delayed);
registerSingleton(IArtifactAssetAccess, ArtifactAssetAccess, InstantiationType.Delayed);
