import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { librarySectionRegistry } from '../../library/browser/library.js';
import { ArtifactAssetContextService, IArtifactAssetContextService } from './artifactAssetContextService.js';
import { AssetLibraryService, IAssetLibraryService } from './assetLibraryService.js';
import { registerAssetsActions, registerChatAssetActions } from './assetsActions.js';
import { registerAssetsViewActions } from './assetsViewActions.js';
import { AssetsWidget } from './assetsWidget.js';
import { registerAssetEditor } from './assetEditor.js';

librarySectionRegistry.register({
	id: AssetsWidget.id, order: 10, get title() { return AssetsWidget.title; },
	create: (instantiation, host) => instantiation.createInstance(AssetsWidget, host),
});

registerAssetEditor();
registerAssetsViewActions();
registerAssetsActions();
registerChatAssetActions();
registerSingleton(IAssetLibraryService, AssetLibraryService, InstantiationType.Delayed);
registerSingleton(IArtifactAssetContextService, ArtifactAssetContextService, InstantiationType.Delayed);
