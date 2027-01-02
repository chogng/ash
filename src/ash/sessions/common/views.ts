import type { ISettableObservable } from '../../base/common/observable.js';
import { WorkbenchViewRegistry } from '../../workbench/common/views.js';

/** Keeps Sessions contributions out of the sibling Workbench window's view catalog. */
export const SessionsViewRegistry = new WorkbenchViewRegistry();

/** A page can share the same containers across independently restored selections. */
export interface DockedView {
	readonly host: 'page' | 'artifacts';
	readonly containerId: string;
	readonly selectedTab?: ISettableObservable<string | undefined>;
}

const dockedTabs = new Map<string, readonly string[]>();
const dockedTitles = new Set<string>();

/** The first container is the default when entering this set of docked views. */
export function registerDockedViewTabs(...ids: string[]): void {
	for (const id of ids) dockedTabs.set(id, ids);
}

export function getDockedViewTabs(id: string): readonly string[] | undefined {
	return dockedTabs.get(id);
}

/** Opt a single docked view container into displaying the shared part title header. */
export function registerDockedViewTitle(id: string): void {
	dockedTitles.add(id);
}

export function hasDockedViewTitle(id: string): boolean {
	return dockedTitles.has(id);
}
