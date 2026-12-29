import { IFileService } from '../../../../platform/files/common/files.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { registerWorkbenchContribution, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { libraryAssetScheme } from '../../../common/artifactEditors.js';
import { librarySectionRegistry } from '../../library/browser/library.js';
import { ArtifactAssetContextService, IArtifactAssetContextService } from './artifactAssetContextService.js';
import { AssetLibraryService, IAssetLibraryService } from './assetLibraryService.js';
import { registerAssetsActions, registerChatAssetActions } from './assetsActions.js';
import { registerAssetsViewActions } from './assetsViewActions.js';
import { AssetsWidget } from './assetsWidget.js';
import { registerAssetEditor } from './assetEditor.js';
import { AssetFileSystemProvider } from './assetFileSystemProvider.js';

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
registerWorkbenchContribution('sessions.library.assetFiles', WorkbenchPhase.BlockRestore, accessor =>
	accessor.get(IFileService).registerProvider(libraryAssetScheme, new AssetFileSystemProvider(accessor.get(IAssetLibraryService))));
