import type { IDisposable } from '../../../../base/common/lifecycle.js';
import type { ISettableObservable } from '../../../../base/common/observable.js';
import type { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import type { IAgentWindowEntryOpenOptions } from '../../../../workbench/services/sessions/common/agentWindowService.js';

export type LibraryLayout = 'grid' | 'list';

export interface LibraryPageHost {
	/** One instance per library editor, shared across its lazily mounted pages. */
	getShared<T extends IDisposable>(create: (services: IInstantiationService) => T): T;
	readonly layout: ISettableObservable<LibraryLayout>;
	readonly scope: HTMLElement;
	readonly viewport: HTMLElement;
	readonly panelId: string;
	readonly search: HTMLElement;
	readonly actions: HTMLElement;
	readonly content: HTMLElement;
}

export interface ILibraryPage extends IDisposable {
	setVisible(visible: boolean): void;
	onDidLeave?(): void;
	focus?(): void;
	getAccessibilityHelp(): string;
	getAccessibleContent(): string;
}

export interface LibraryPageDescriptor {
	readonly id: string;
	readonly title: string;
	readonly order: number;
	readonly isDefault?: boolean;
	mount(instantiation: IInstantiationService, host: LibraryPageHost): ILibraryPage;
	/** Capture the previous entry before navigation and apply it only after activation. */
	prepareOpen?(accessor: ServicesAccessor, options?: IAgentWindowEntryOpenOptions): () => void;
}

const pages = new Map<string, LibraryPageDescriptor>();

export function registerLibraryPage(page: LibraryPageDescriptor): void {
	pages.set(page.id, page);
}

export function getLibraryPages(): readonly LibraryPageDescriptor[] {
	return [...pages.values()].sort((a, b) => a.order - b.order);
}
