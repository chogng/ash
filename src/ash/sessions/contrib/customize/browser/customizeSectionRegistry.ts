import type { EditorInput } from '../../../../workbench/common/editor/editorInput.js';
import type { CancellationToken } from '../../../../base/common/cancellation.js';
import type { Icon } from '../../../../base/common/icon.js';
import type { IDisposable } from '../../../../base/common/lifecycle.js';
import type { ICustomizationMarketplaceCursor } from '../../../../platform/customizationMarketplace/common/customizationMarketplaceService.js';
import type { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import type { CustomizeItem } from './customizeItems.js';

export interface CustomizeCatalog {
	readonly items: readonly CustomizeItem[];
	readonly note?: string;
	readonly cursor?: ICustomizationMarketplaceCursor;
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
	readonly enabled?: boolean;
	run(): void | Promise<void>;
}

export interface CustomizeSectionHost {
	readonly document: Document;
	readonly browse: CustomizeAddAction;
	/** Share the pending catalog read with the sidebar when projecting related resources. */
	readInstalled(section: CustomizeSectionContribution): Promise<CustomizeCatalog>;
	isVisible(): boolean;
	refresh(): void;
	showInstalled(): void;
	openAddPage(mount: (container: HTMLElement, signal: AbortSignal) => IDisposable): void;
	openInput(input: EditorInput): Promise<void>;
}

/** One instance per editor, shared by the sidebar and both collections. */
export interface CustomizeSection extends IDisposable {
	readInstalled(sessionId: string | undefined): Promise<CustomizeCatalog>;
	readDiscover(query: CustomizeDiscoveryQuery): Promise<CustomizeCatalog>;
	getAddActions(): readonly CustomizeAddAction[];
}

export interface CustomizeSectionContribution {
	readonly id: string;
	readonly label: string;
	readonly icon: Icon;
	readonly title: string;
	readonly description: string;
	readonly sidebarOrder: number;
	readonly installedLabel?: string;
	/** Grouped sections show installed rows in the sidebar and the catalog from one read. */
	readonly showInstalledInSidebar: boolean;
	readonly sessionScoped?: boolean;
	/** The unfiltered Discover page contains only profile-wide marketplace entries. */
	readonly cacheDiscovery?: boolean;
	readonly supportsSourceFilter?: boolean;
	create(instantiationService: IInstantiationService, host: CustomizeSectionHost): CustomizeSection;
}

/** Contributions register at startup in tab order. The first contribution is the initial catalog. */
class CustomizeSectionRegistry {
	private readonly contributions = new Map<string, CustomizeSectionContribution>();

	public register(section: CustomizeSectionContribution): void {
		if (!section.id || section.id === 'discover' || section.id === 'yours' || section.id.includes(':') || this.contributions.has(section.id)) {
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
