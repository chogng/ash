import type { IDisposable } from '../../../../base/common/lifecycle.js';
import type { ISettableObservable } from '../../../../base/common/observable.js';
import { localize } from '../../../../nls.js';
import type { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import type { IAgentWindowEntryOpenOptions } from '../../../../workbench/services/sessions/common/agentWindowService.js';
import { libraryActivityContext, showLibraryCommand } from '../common/library.js';

export type LibraryLayout = 'grid' | 'list';

/** Library editors share an activity and return to the same page when restored. */
export const libraryEditorEntry = {
	agentWindowMode: 'chat', activityContext: libraryActivityContext, content: 'editor',
	restoreCommand: showLibraryCommand, focus: 'editor',
} as const;

export interface LibraryFolder {
	readonly id: string;
	readonly name: string;
}

export function requireFolder<T extends LibraryFolder>(folders: readonly T[], id: string): T {
	const folder = folders.find(item => item.id === id);
	if (!folder) throw new Error(localize('sessions.library.folderMissing', 'This folder no longer exists.'));
	return folder;
}

/** Check names against the latest catalog, including changes made in another window. */
export function validateFolderName(folders: readonly LibraryFolder[], name: string, exceptId?: string): string {
	name = name.trim();
	if (!name || name.length > 200 || /[\r\n\u0000]/u.test(name)) {
		throw new Error(localize('sessions.library.invalidFolderName', 'Enter a name of up to 200 characters.'));
	}
	const lower = name.toLocaleLowerCase();
	const existing = folders.find(folder => folder.id !== exceptId && folder.name.toLocaleLowerCase() === lower);
	if (existing) throw new Error(localize('sessions.library.folderExists', 'A folder named “{0}” already exists.', existing.name));
	return name;
}

export interface LibraryFolderProvider {
	readonly backLabel: string;
	readonly deleteDetail: string;
	create(name: string): string | Promise<string>;
	rename(id: string, name: string): void | Promise<void>;
	delete(id: string): void | Promise<void>;
	/** Wait for async catalog updates before restoring focus. */
	updated?(): Promise<void>;
	navigate(keepFilters: boolean): void;
	focusSearch(): void;
}

export interface ILibrarySectionHost {
	/** One data snapshot per section in this window. Never store controls or DOM nodes here. */
	getViewState<T extends object>(initial: T): T;
	/** One instance per library view, shared across its lazily mounted sections. */
	getShared<T extends IDisposable>(create: (services: IInstantiationService) => T): T;
	/** Follow the library layout unless this section only supports one presentation. */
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
	openTarget?(target: string): void;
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
