import type { IDisposable } from '../../../../base/common/lifecycle.js';
import type { ISettableObservable } from '../../../../base/common/observable.js';
import type { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import type { IAgentWindowEntryOpenOptions } from '../../../../workbench/services/sessions/common/agentWindowService.js';
import { libraryActivityContext, showLibraryCommand } from '../common/library.js';

export type LibraryLayout = 'grid' | 'list';

/** Library editors share an activity and return to the same page when restored. */
export const libraryEditorEntry = {
	agentWindowMode: 'chat', activityContext: libraryActivityContext, content: 'editor',
	restoreCommand: showLibraryCommand, focus: 'editor',
} as const;

export interface ILibrarySectionHost {
	/** One instance per library editor, shared across its lazily mounted sections. */
	getShared<T extends IDisposable>(create: (services: IInstantiationService) => T): T;
	/** Follow the editor layout unless this section only supports one presentation. */
	createItems(fixedLayout?: LibraryLayout): HTMLElement;
	readonly layout: ISettableObservable<LibraryLayout>;
	readonly scope: HTMLElement;
	readonly viewport: HTMLElement;
	readonly panelId: string;
	readonly search: HTMLElement;
	readonly actions: HTMLElement;
	readonly content: HTMLElement;
}

export interface ILibrarySectionWidget extends IDisposable {
	setVisible(visible: boolean): void;
	onDidLeave?(): void;
	focus?(): void;
	getAccessibilityHelp(): string;
	getAccessibleContent(): string;
}

export interface ILibrarySectionContribution {
	readonly id: string;
	readonly title: string;
	readonly order: number;
	readonly isDefault?: boolean;
	isAvailable?(services: IInstantiationService): boolean;
	create(instantiation: IInstantiationService, host: ILibrarySectionHost): ILibrarySectionWidget;
	/** Capture the previous entry before navigation and apply it only after activation. */
	prepareOpen?(accessor: ServicesAccessor, options?: IAgentWindowEntryOpenOptions): () => void;
}

class LibrarySectionRegistry {
	private readonly contributions = new Map<string, ILibrarySectionContribution>();

	register(section: ILibrarySectionContribution): void {
		this.contributions.set(section.id, section);
	}

	get all(): readonly ILibrarySectionContribution[] {
		return [...this.contributions.values()].sort((a, b) => a.order - b.order);
	}
}

export const librarySectionRegistry = new LibrarySectionRegistry();
