import { SubmenuAction, type IAction } from '../../../../base/common/actions.js';
import { localize, localize2 } from '../../../../nls.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { registerLibraryToolbarActions } from '../../library/browser/libraryActions.js';
import type { SavedAsset } from './assetLibraryService.js';

export const assetFilterId = 'sessions.assets.filterMenu';
export type AssetFilter = 'all' | SavedAsset['kind'];

export function registerAssetsViewActions(): void {
	registerLibraryToolbarActions(Menus.AssetCatalogToolbar, assetFilterId, localize2('sessions.assets.filterMenu', 'Filter assets'), localize2('sessions.assets.layout', 'Asset view'));
}

export function createAssetFilterActions(filter: AssetFilter, select: (filter: AssetFilter) => void): readonly IAction[] {
	const choice = (id: AssetFilter, label: string): IAction => ({
		id: `assets.type.${id}`, label, tooltip: '', enabled: true, checked: filter === id,
		run: () => select(id),
	});
	return [new SubmenuAction('assets.type', localize('sessions.assets.type', 'Type'), [
		choice('all', localize('sessions.assets.anyType', 'Any')),
		choice('image', localize('sessions.assets.image', 'Image')),
		choice('file', localize('sessions.assets.file', 'File')),
		choice('text', localize('sessions.assets.text', 'Text')),
	])];
}
