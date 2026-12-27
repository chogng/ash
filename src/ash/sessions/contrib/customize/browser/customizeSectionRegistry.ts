import type { EditorInput } from '../../../../workbench/common/editor/editorInput.js';
import type { CancellationToken } from '../../../../base/common/cancellation.js';
import type { Icon } from '../../../../base/common/icon.js';
import type { IDisposable } from '../../../../base/common/lifecycle.js';
import type { ICustomizationMarketplaceCursor } from '../../../../platform/customizationMarketplace/common/customizationMarketplaceService.js';
import type { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import type { CustomizeImporter } from './customizeImport.js';
import type { CustomizeItem } from './customizeItems.js';

export interface CustomizeCatalog {
	readonly items: readonly CustomizeItem[];
	/** Marketplace aliases of bundled resources that should not be offered for installation. */
	readonly hiddenRegistryIds?: ReadonlySet<string>;
	readonly note?: string;
	/** An incomplete read can be retried. A disabled source is an intentional change. */
	readonly sourceFailed?: boolean;
	readonly cursor?: ICustomizationMarketplaceCursor;
}

/** Each marketplace continuation must only be sent back to the section that issued it. */
export interface CustomizePage extends CustomizeCatalog {
	readonly continuations?: ReadonlyMap<string, ICustomizationMarketplaceCursor>;
}

export interface CustomizeDiscoveryQuery {
	readonly forceRefresh?: boolean;
	readonly query: string;
	readonly sourceId?: string;
	readonly cursor?: ICustomizationMarketplaceCursor;
	readonly token: CancellationToken;
}

export interface CustomizeAddAction {
	readonly id: string;
	readonly label: string;
	readonly icon: Icon;
	readonly group?: 'add' | 'create';
	readonly enabled?: boolean;
	run(): void | Promise<void>;
}

export interface CustomizeSectionHost {
	readonly document: Document;
	readonly browse: CustomizeAddAction;
	/** Share the pending catalog read when projecting related resources. */
	readInstalled(section: CustomizeSectionContribution): Promise<CustomizeCatalog>;
	isVisible(): boolean;
	refresh(): void;
	showInstalled(): void;
	openInput(input: EditorInput): Promise<void>;
}

/** One instance per editor, shared by both collections. */
export interface CustomizeSection extends IDisposable {
	readInstalled(sessionId: string | undefined): Promise<CustomizeCatalog>;
	readDiscover?(query: CustomizeDiscoveryQuery): Promise<CustomizeCatalog>;
	readonly importer?: CustomizeImporter;
	getAddActions?(): readonly CustomizeAddAction[];
}

export type CustomizeSectionContribution = {
	readonly id: string;
	readonly label: string;
	readonly icon: Icon;
	/** Override the resource fallback icon in the type filter only. */
	readonly filterIcon?: Icon;
	readonly sessionScoped?: boolean;
	/** Allow reuse of an unfiltered page within the current session. */
	readonly cacheDiscovery?: boolean;
	readonly supportsSourceFilter?: boolean;
	create(instantiationService: IInstantiationService, host: CustomizeSectionHost): CustomizeSection;
} & (
		| { readonly title: string; readonly description: string; readonly discoverySectionId?: never; }
		// Installed connections have their own management surface but share the plugin catalog.
		| { readonly discoverySectionId: string; }
	);

/** Registration order determines the order of type filters and the preferred rendition of a shared package. */
class CustomizeSectionRegistry {
	private readonly contributions = new Map<string, CustomizeSectionContribution>();

	public register(section: CustomizeSectionContribution): void {
		if (!section.id || section.id === 'all' || section.id === 'discover' || section.id === 'yours' || section.id.includes(':') || this.contributions.has(section.id)) {
			throw new Error(`Invalid or duplicate Customize section: ${section.id}`);
		}
		this.contributions.set(section.id, section);
	}

	public get all(): readonly CustomizeSectionContribution[] {
		return [...this.contributions.values()];
	}

	public get(id: string): CustomizeSectionContribution | undefined {
		return this.contributions.get(id);
	}
}

export const customizeSectionRegistry = new CustomizeSectionRegistry();
