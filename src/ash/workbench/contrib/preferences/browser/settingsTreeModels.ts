import { RunOnceScheduler } from '../../../../base/common/async.js';
import type { IAiSettingsSearchService, SettingsSearchDocument } from '../../../services/aiSettingsSearch/common/aiSettingsSearch.js';
import type { ISetting } from '../../../services/preferences/common/preferences.js';
import { ObjectTreeModel, type ObjectTreeElement, type ObjectTreeNode } from '../../../../base/browser/ui/tree/objectTreeModel.js';
import { TreeVisibility } from '../../../../base/browser/ui/tree/tree.js';
import { toDisposable, type DisposableStore, type IDisposable } from '../../../../base/common/lifecycle.js';
import type { AccessibleViewProviderId, AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import type { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import type { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import type { ManagementFormModel } from '../../../services/management/common/managementForms.js';
import type { SettingsSectionContext, SettingsCompositionModel } from './settingsTree.js';
import type { SettingsGroupDescriptor } from './settingsLayout.js';
import { ExtensionIdentifier } from '../../../../platform/extensions/common/extensions.js';
import { EXTENSION_SETTING_TAG } from '../common/preferences.js';
import { getFeatureMaturity } from '../../../common/featureMaturity.js';

export type SettingsHost = 'workbench' | 'sessions';

const settingGroups = new Map<string, Map<string, SettingsGroupDescriptor>>();

/** Places settings registered by an optional product contribution in an existing category. */
export function registerSettingsGroup(categoryId: string, group: SettingsGroupDescriptor): void {
	const groups = settingGroups.get(categoryId) ?? new Map();
	if (groups.has(group.id)) throw new Error(`Settings group already registered: ${categoryId}.${group.id}`);
	groups.set(group.id, group);
	settingGroups.set(categoryId, groups);
}

export function getSettingsGroups(categoryId: string): readonly SettingsGroupDescriptor[] {
	return [...settingGroups.get(categoryId)?.values() ?? []];
}

/** Both ordinary service forms and composite sections enter Settings through this registry. */
export type SettingsSectionContribution = {
	readonly id: string;
	readonly categoryId: string;
	readonly host?: SettingsHost;
	readonly order?: number;
	readonly isAvailable?: (services: ServicesAccessor) => boolean;
	/** Load only while attached to the Settings surface. */
	readonly loadOnMount?: boolean;
	readonly accessibleViewProviderId: AccessibleViewProviderId;
	readonly accessibilityVerbositySettingId: AccessibilityVerbositySettingId;
} & (({
	readonly model: SyncDescriptor<ManagementFormModel & IDisposable>;
} | {
	readonly createForm: (instantiation: IInstantiationService, context: SettingsSectionContext, owner: DisposableStore) => ManagementFormModel;
}) & {
	/** Renders the form's heading controls in the Agent Window editor toolbar. */
	readonly editorToolbar?: true;
} | {
	readonly createModel: (instantiation: IInstantiationService, context: SettingsSectionContext) => SettingsCompositionModel;
});

const sections = new Map<string, SettingsSectionContribution>();

export function registerSettingsSection(section: SettingsSectionContribution): IDisposable {
	if (sections.has(section.id)) throw new Error(`Settings section is already registered: ${section.id}`);
	sections.set(section.id, section);
	return toDisposable(() => sections.delete(section.id));
}

export function getSettingsSections(host: SettingsHost): readonly SettingsSectionContribution[] {
	return [...sections.values()].filter(section => !section.host || section.host === host).sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
}

export interface SettingsTreeItem<T> extends SettingsSearchTarget {
	readonly kind: 'item';
	/** Only registered schemas have public metadata suitable for semantic indexing. */
	readonly registeredSetting?: boolean;
	/** A complete section supplies its own layout and sits beside the row cards. */
	readonly layout?: 'section';
	readonly id: string;
	readonly value: T;
}

export interface SettingsTreeGroup {
	/** The Preferences renderer retains the interactive heading, independently of tree metadata. */
	readonly header?: SettingsSectionReference;
	/** A retained frame with a content slot for individually searchable rows. */
	readonly frame?: { readonly outer: SettingsSectionReference; readonly items: SettingsSectionReference; };
	/** The containing category already supplies the visible heading. */
	readonly hideHeading?: true;
	readonly kind: 'group';
	readonly id: string;
	readonly title: string;
	readonly description: string;
	readonly keywords?: readonly string[];
}

export type SettingsTreeElement<T> = SettingsTreeGroup | SettingsTreeItem<T>;
export type SettingsTreeNode<T> = ObjectTreeElement<SettingsTreeElement<T>>;

/** Identifies retained Preferences UI without placing DOM in searchable metadata. */
export interface SettingsSectionReference {
	readonly rendererId: string;
	readonly hidden?: boolean;
	readonly itemId: string;
}

const extensionFilterPattern = new RegExp(`(?:^|\\s)@${EXTENSION_SETTING_TAG}(?:"([^"]*)"|([^\\s"]*))(?=\\s|$)`, 'giu');

export interface SettingsSearchTarget {
	readonly id?: string;
	readonly extensionId?: string;
	readonly title: string;
	readonly description: string;
	readonly keywords?: readonly string[];
	readonly tags?: readonly string[];
}

/** Normalizes one Settings query and matches it against searchable setting metadata. */
export class SettingsSearchQuery {
	public readonly text: string;
	public readonly key: string;
	public readonly hasModifiedFilter: boolean;
	public readonly languageFilter: string | undefined;
	private readonly idFilter: string | undefined;
	private readonly terms: readonly string[];
	private readonly tagFilters: readonly string[];
	private readonly extensionFilters: readonly string[];
	private readonly stableOnly: boolean;

	constructor(value: string) {
		const textTokens: string[] = [];
		let idFilter: string | undefined;
		let hasModifiedFilter = false;
		const tagFilters = new Set<string>();
		const extensionFilters = new Set<string>();
		let stableOnly = false;
		let languageFilter: string | undefined;
		const remaining = value.replace(extensionFilterPattern, (_match, quoted: string | undefined, unquoted: string | undefined) => {
			for (const entry of (quoted ?? unquoted ?? '').split(',')) {
				const id = entry.trim();
				if (id) {
					extensionFilters.add(ExtensionIdentifier.toKey(id));
				}
			}
			return '';
		});
		for (const token of remaining.trim().split(/\s+/u).filter(Boolean)) {
			const normalized = token.toLocaleLowerCase();
			if (normalized.startsWith('@lang:')) {
				languageFilter ??= token.slice(6).replaceAll('"', '').split(',')[0] || undefined;
				continue;
			}
			if (normalized.startsWith('@tag:') && normalized.length > 5) {
				tagFilters.add(normalized.slice(5));
				continue;
			}
			if (normalized === '@stable') {
				stableOnly = true;
				continue;
			}
			if (normalized === '@modified') {
				hasModifiedFilter = true;
				continue;
			}
			if (normalized.startsWith('@id:')) {
				idFilter = normalized.slice('@id:'.length) || undefined;
				continue;
			}
			textTokens.push(token);
		}
		this.text = textTokens.join(' ')
			.replace(/[":]/gu, ' ')
			.replace(/\s+/gu, ' ')
			.trim()
			.toLocaleLowerCase();
		this.terms = this.text ? this.text.split(' ') : [];
		this.idFilter = idFilter;
		this.hasModifiedFilter = hasModifiedFilter;
		this.tagFilters = [...tagFilters].sort();
		this.extensionFilters = [...extensionFilters].sort();
		this.stableOnly = stableOnly;
		this.languageFilter = languageFilter;
		this.key = JSON.stringify([this.text, idFilter, hasModifiedFilter, this.tagFilters, this.extensionFilters, stableOnly, languageFilter]);
	}

	public get isEmpty(): boolean {
		return this.terms.length === 0 && !this.idFilter && !this.hasModifiedFilter && !this.tagFilters.length && !this.extensionFilters.length && !this.stableOnly && !this.languageFilter;
	}

	/** Structured filters and pasted setting IDs keep their exact local semantics. */
	public get semanticText(): string | undefined {
		if (this.idFilter || this.hasModifiedFilter || this.tagFilters.length || this.extensionFilters.length
			|| this.stableOnly || this.languageFilter || this.text.includes('@') || this.text.length < 2
			|| this.text.length > 512 || /^\S+\.\S+$/u.test(this.text)) return undefined;
		return this.text;
	}

	public matches(target: SettingsSearchTarget): boolean {
		if (this.extensionFilters.length > 0 && (!target.extensionId || !this.extensionFilters.includes(ExtensionIdentifier.toKey(target.extensionId)))) {
			return false;
		}
		const tags = target.tags?.map(tag => tag.toLocaleLowerCase());
		if (this.stableOnly && getFeatureMaturity(tags)) return false;
		if (this.tagFilters.some(tag => !tags?.includes(tag))) return false;
		if (this.idFilter) {
			const id = target.id?.toLocaleLowerCase();
			const matchesId = this.idFilter.endsWith('*')
				? id?.startsWith(this.idFilter.slice(0, -1))
				: id === this.idFilter;
			if (!matchesId) return false;
		}
		if (this.terms.length === 0) return true;
		const searchableText = [target.id, target.title, target.description, ...(target.keywords ?? []), ...(target.tags ?? [])]
			.join(' ')
			.toLocaleLowerCase();
		return this.terms.every(term => searchableText.includes(term));
	}
}

/** Settings group/item model with query filtering over canonical item metadata. */
export class SettingsTreeModel<T> extends ObjectTreeModel<SettingsTreeElement<T>> {
	private navigationScopeIds: ReadonlySet<string> | undefined;
	private navigationTargetId: string | undefined;
	private searchQuery = new SettingsSearchQuery('');

	private readonly semanticScheduler?: RunOnceScheduler;
	private semanticRequest?: AbortController;
	private semanticEnabled?: boolean;
	private semanticDocuments: SettingsSearchDocument[] = [];
	private semanticMatches = new Set<string>();

	constructor(
		private readonly isConfigured: (id: string) => boolean = () => false,
		private readonly aiSearch?: IAiSettingsSearchService,
	) {
		super({ identityProvider: { getId: (node) => node.id } });
		this.setFilter({ filter: (node) => this.filterNode(node) });
		if (aiSearch) {
			this.semanticScheduler = this._register(new RunOnceScheduler(() => void this.searchSettings(), 250));
			this._register(aiSearch.onDidChange(() => {
				this.semanticEnabled = undefined;
				if (!this.searchQuery.semanticText) return;
				this.resetSearch();
				this.scheduleSearch();
			}));
			this._register(toDisposable(() => this.semanticRequest?.abort()));
		}
	}

	get query(): string {
		return this.searchQuery.text;
	}

	get isSearching(): boolean {
		return !this.searchQuery.isEmpty;
	}

	get navigationTarget(): string | undefined {
		return this.navigationTargetId;
	}

	get visibleItems(): readonly SettingsTreeItem<T>[] {
		return this.visibleNodes
			.map((node) => node.element)
			.filter((node): node is SettingsTreeItem<T> => node.kind === 'item');
	}

	setChildren(children: readonly SettingsTreeNode<T>[]): void {
		validateSettingsNodes(children);
		super.setChildren(asNonCollapsibleSettingsTree(children));
		this.refreshNavigationScope();
		this.scheduleSearch();
	}

	setNodeChildren(parentId: string, children: readonly SettingsTreeNode<T>[]): void {
		validateSettingsNodes(children);
		super.setNodeChildren(parentId, asNonCollapsibleSettingsTree(children));
		this.refreshNavigationScope();
		this.scheduleSearch();
	}

	setQuery(query: string | SettingsSearchQuery): void {
		const next = typeof query === 'string' ? new SettingsSearchQuery(query) : query;
		if (next.key === this.searchQuery.key) return;
		this.searchQuery = next;
		this.resetSearch();
		this.scheduleSearch();
	}

	private resetSearch(): void {
		this.semanticScheduler?.cancel();
		this.semanticRequest?.abort();
		this.semanticDocuments = [];
		this.semanticMatches.clear();
		this.refilter();
	}

	private scheduleSearch(): void {
		if (!this.semanticScheduler || this.semanticEnabled === false || !this.searchQuery.semanticText) return;
		// The tree is rebuilt as settings pages load. Only reissue a live query for a new catalog.
		if (this.semanticDocuments.length) {
			const documents = this.searchDocuments();
			if (documents.length === this.semanticDocuments.length && documents.every((doc, i) => doc.text === this.semanticDocuments[i].text)) return;
			this.resetSearch();
		}
		if (!this.semanticScheduler.isScheduled()) this.semanticScheduler.schedule();
	}

	private searchDocuments(): SettingsSearchDocument[] {
		const documents: SettingsSearchDocument[] = [];
		const visit = (nodes: readonly ObjectTreeNode<SettingsTreeElement<T>>[]): void => {
			for (const { element, children } of nodes) {
				if (element.kind === 'group') {
					visit(children);
				} else if (element.registeredSetting) {
					const metadata = [element.id, element.title, element.description, ...(element.keywords ?? []), ...(element.tags ?? [])];
					const text = [...new Set(metadata)].join('\n');
					documents.push({ id: element.id, text: text.slice(0, 1024) });
				}
			}
		};
		visit(this.rootNodes);
		return documents;
	}

	private async searchSettings(): Promise<void> {
		const query = this.searchQuery.semanticText;
		if (!query || !this.aiSearch) return;
		const controller = new AbortController();
		this.semanticRequest = controller;
		const { signal } = controller;
		try {
			if (this.semanticEnabled === undefined) {
				const enabled = await this.aiSearch.isEnabled();
				if (signal.aborted) return;
				this.semanticEnabled = enabled;
			}
			if (!this.semanticEnabled) return;
			this.semanticDocuments = this.searchDocuments();
			if (!this.semanticDocuments.length) return;
			const ids = await this.aiSearch.search(query, this.semanticDocuments, signal);
			if (signal.aborted || !ids.length) return;
			this.semanticMatches = new Set(ids);
			this.refilter();
		} catch {
			// The keyword results are already visible, including on older or disconnected hosts.
			if (!signal.aborted) this.semanticEnabled = undefined;
		}
	}

	setNavigationTarget(targetId: string | undefined): void {
		if (targetId === this.navigationTargetId) return;
		if (targetId !== undefined && !this.has(targetId)) throw new RangeError(`Unknown Settings navigation target '${targetId}'`);
		this.navigationTargetId = targetId;
		this.navigationScopeIds = targetId === undefined ? undefined : collectNavigationScopeIds(this.getNode(targetId)!);
		this.refilter();
	}

	private refreshNavigationScope(): void {
		if (this.navigationTargetId === undefined) return;
		const target = this.getNode(this.navigationTargetId);
		if (!target) return;
		this.navigationScopeIds = collectNavigationScopeIds(target);
		this.refilter();
	}

	getGroup(id: string): SettingsTreeGroup | undefined {
		const node = this.getElement(id);
		return node?.kind === 'group' ? node : undefined;
	}

	getItem(id: string): SettingsTreeItem<T> | undefined {
		const node = this.getElement(id);
		return node?.kind === 'item' ? node : undefined;
	}

	countVisibleItems(groupId?: string): number {
		const roots = groupId === undefined
			? this.visibleChildren
			: this.getNode(groupId)?.children.filter((node) => node.visible) ?? [];
		return roots.reduce((count, node) => count + countVisibleItems(node), 0);
	}

	private filterNode(node: SettingsTreeElement<T>): boolean | TreeVisibility {
		if (this.navigationScopeIds && !this.navigationScopeIds.has(node.id)) return false;
		if (this.searchQuery.isEmpty) return TreeVisibility.Visible;
		if (node.kind === 'group') return TreeVisibility.Recurse;
		if (this.searchQuery.hasModifiedFilter && !this.isConfigured(node.id)) return false;
		return this.searchQuery.matches(node) || (node.registeredSetting === true && this.semanticMatches.has(node.id));
	}
}

function collectNavigationScopeIds<T>(target: ObjectTreeNode<SettingsTreeElement<T>>): ReadonlySet<string> {
	const ids = new Set<string>();
	let ancestor: ObjectTreeNode<SettingsTreeElement<T>> | undefined = target;
	while (ancestor) {
		if (ancestor.element === undefined) break;
		ids.add(ancestor.element.id);
		ancestor = ancestor.parent;
	}
	const visit = (node: ObjectTreeNode<SettingsTreeElement<T>>): void => {
		ids.add(node.element.id);
		for (const child of node.children) visit(child);
	};
	visit(target);
	return ids;
}

function countVisibleItems<T>(node: ObjectTreeNode<SettingsTreeElement<T>>): number {
	if (!node.visible) return 0;
	if (node.element.kind === 'item') return 1;
	return node.children.reduce((count, child) => count + countVisibleItems(child), 0);
}

function validateSettingsNodes<T>(nodes: readonly SettingsTreeNode<T>[]): void {
	const visit = (node: SettingsTreeNode<T>): void => {
		const element = node.element;
		if (!element.title.trim()) throw new TypeError(`Settings tree ${element.kind} '${element.id}' must have a title`);
		if (element.kind === 'item' && (node.children?.length ?? 0) > 0) {
			throw new TypeError(`Settings tree item '${element.id}' must not have children`);
		}
		for (const child of node.children ?? []) visit(child);
	};
	for (const node of nodes) visit(node);
}

function asNonCollapsibleSettingsTree<T>(nodes: readonly SettingsTreeNode<T>[]): readonly SettingsTreeNode<T>[] {
	return nodes.map((node) => ({
		element: node.element,
		collapsible: false,
		children: asNonCollapsibleSettingsTree(node.children ?? []),
	}));
}
