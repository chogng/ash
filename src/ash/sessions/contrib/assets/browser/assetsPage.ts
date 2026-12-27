import { h } from '../../../../base/browser/dom.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize, localize2 } from '../../../../nls.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { SessionsSearchBox } from '../../../../workbench/contrib/sessions/browser/ui/sessionsSearchBox.js';
import type { ILibraryPage, LibraryPageHost } from '../../library/browser/library.js';
import { registerLibraryToolbarActions } from '../../library/browser/libraryActions.js';
import { LibraryToolbar } from '../../library/browser/libraryWidgets.js';
import { SavedAssetsView } from './savedAssetsView.js';

const filterId = 'sessions.assets.filterMenu';

export function registerAssetCatalogActions(): void {
	registerLibraryToolbarActions(Menus.AssetCatalogToolbar, filterId, localize2('sessions.assets.filterMenu', 'Filter assets'), localize2('sessions.assets.layout', 'Asset view'));
}

/** The library supplies the slots. The page retains its own search, filters and edit state between visits. */
export class AssetsPage extends Disposable implements ILibraryPage {
	static get title(): string { return localize('sessions.assets.title', 'Assets'); }
	private readonly results: HTMLElement;
	private readonly view: SavedAssetsView;

	constructor(
		{ scope, search, actions, content, panelId, layout }: LibraryPageHost,
		@IInstantiationService instantiation: IInstantiationService,
	) {
		super();
		const tools = h(content.ownerDocument, 'div', { className: 'ash-catalog-tools' });
		actions.append(tools);
		this.results = content;
		content.id = panelId + '-asset-results';
		const input = this._register(new SessionsSearchBox(search, localize('sessions.assets.search', 'Search assets'), { ariaControls: panelId }));
		const toolbar = this._register(instantiation.createInstance(LibraryToolbar, tools, content, layout, {
			menu: Menus.AssetCatalogToolbar, filterId, buttonClassName: 'ash-assets-filter',
			ariaLabel: localize('sessions.assets.actions', 'Asset actions'),
			activeLabel: localize('sessions.assets.filterActive', 'Filter assets, filter active'),
			actions: () => this.view.filterActions(),
		}));
		this.view = this._register(instantiation.createInstance(SavedAssetsView, content, {
			scope, tools, toolbar, search: input,
		}));
	}

	setVisible(visible: boolean): void {
		this.view.setVisible(visible);
	}

	getAccessibilityHelp(): string {
		return localize('sessions.assets.help', 'In Assets, import files or paste text. Open Filter assets and choose Type to filter by image, file or text. Open a card to edit its name or text, or save a copy of a file. Choose Grid view or List view. Hover or focus an asset to select its checkbox, or press Shift+F10 for pin and removal actions. Select multiple assets to add them to a collection. Open a folder to browse a collection. An asset can belong to several collections. Removing it from the last one returns it to the Assets tab alongside the folders.');
	}

	getAccessibleContent(): string {
		return [AssetsPage.title, this.results.innerText].join('\n');
	}
}
