import ignore from 'ignore';
import { InputBox } from '../../../../../base/browser/ui/inputbox/inputbox.js';
import { DataTransfers } from '../../../../../base/browser/dnd.js';
import { UriList } from '../../../../../base/common/dataTransfer.js';
import { Mimes } from '../../../../../base/common/mime.js';
import { Schemas } from '../../../../../base/common/network.js';
import { CodeDataTransfers } from '../../../../../platform/dnd/browser/dnd.js';
import { isMacintosh } from '../../../../../base/common/platform.js';
import { compareFileNames, compareFileNamesUnicode } from '../../../../../base/common/comparers.js';
import { basename, dirname, extUri, extUriBiasedIgnorePathCase } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { IPathService } from '../../../../../platform/path/common/pathService.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import type { TreeDragAndDrop, TreeDragData, TreeDragOverReaction } from '../../../../../base/browser/ui/tree/tree.js';
import { RunOnceScheduler } from '../../../../../base/common/async.js';
import { CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { isCancellationError } from '../../../../../base/common/errors.js';
import { status } from '../../../../../base/browser/ui/aria/aria.js';
import type { WorkbenchCompressibleAsyncDataTree } from '../../../../../platform/list/browser/listService.js';
import { addDisposableListener, h, stopEvent } from '../../../../../base/browser/dom.js';
import { AbstractDisposable, Disposable, DisposableMap, DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../nls.js';
import { FileKind, FileNotFoundError, FileSystemProviderCapabilities, type IFileEntry, IFileService } from '../../../../../platform/files/common/files.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IHoverService } from '../../../../../platform/hover/browser/hoverService.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IProgressService } from '../../../../../platform/progress/common/progress.js';
import { IDecorationsService } from '../../../../services/decorations/common/decorations.js';
import { IWorkingCopyFileService } from '../../../../services/workingCopy/common/workingCopyFileService.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { fillEditorsDragData } from '../../../../browser/dnd.js';
import { DEFAULT_LABELS_CONTAINER, ResourceLabels, IResourceIconRenderer } from '../../../../browser/labels.js';
import { ExplorerItem } from '../../common/explorerModel.js';
import { ExplorerFileNestingSettingId, ExplorerFileNestingTrie } from '../../common/explorerFileNestingTrie.js';
import { provideDecorations } from './explorerDecorationsProvider.js';
import { explorerFileContribRegistry } from '../explorerFileContrib.js';
import { availablePasteTarget, copyFileWithProgress, importLocalFile, resolveFolderConflicts } from '../fileImportExport.js';
import { parseExcludeExpression, type IExpression, type IParsedExcludeExpression } from '../../../../../base/common/glob.js';
import { ResourceMap } from '../../../../../base/common/map.js';
import { SortOrder, LexicographicOptions } from '../../common/files.js';

/** Finds workspace names using the tree's cache without changing folder expansion. */
export class ExplorerFindProvider extends Disposable {
	private readonly field: HTMLElement;
	private readonly input: HTMLInputElement;
	private searchGeneration = 0;
	private inline = false;
	private readonly search = this._register(new RunOnceScheduler(() => { void this.findWorkspaceNames(); }, 150));

	constructor(
		private readonly tree: WorkbenchCompressibleAsyncDataTree<ExplorerItem, ExplorerItem>,
		host: HTMLElement,
		presentation?: 'search' | 'filter',
	) {
		super();
		const label = localize('files.findInExplorer', 'Find files in Explorer');
		if (presentation) {
			const search = this._register(new InputBox(host, { presentation, ariaLabel: label }));
			this.field = search.element;
			host.prepend(this.field);
			this.input = search.inputElement;
		} else {
			this.field = this.input = h(host.ownerDocument, 'input');
			this.input.type = 'search';
			this.input.className = 'ash-explorer-find-input';
			this.input.setAttribute('aria-label', label);
			this.input.placeholder = label;
			host.append(this.input);
			this._register(toDisposable(() => this.input.remove()));
		}
		this.field.hidden = true;
		this._register(addDisposableListener(tree.element, 'keydown', (event: KeyboardEvent) => {
			if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'f') return;
			stopEvent(event);
			this.field.hidden = false;
			this.input.focus();
			this.input.select();
		}));
		let root = tree.getInput();
		this._register(tree.onDidChangeLoadState(() => {
			if (tree.getInput() === root) return;
			root = tree.getInput();
			this.searchGeneration++;
			this.search.cancel();
			this.input.value = '';
			this.field.hidden = !this.inline;
			tree.clearFind();
		}));
		this._register(addDisposableListener(this.input, 'input', () => {
			this.searchGeneration++;
			tree.setFindPattern(this.input.value);
			this.search.schedule();
		}));
		this._register(addDisposableListener(this.input, 'keydown', (event: KeyboardEvent) => {
			if (event.key === 'Escape') {
				stopEvent(event);
				this.searchGeneration++;
				this.search.cancel();
				this.input.value = '';
				this.field.hidden = !this.inline;
				tree.clearFind();
				tree.domFocus();
			} else if (event.key === 'Enter') {
				stopEvent(event);
				tree.findNext();
			}
		}));
	}

	/** An inline field remains available when the tree changes workspace or find is dismissed. */
	public setPresentation(host: HTMLElement, presentation: 'inline' | 'overlay'): void {
		this.inline = presentation === 'inline';
		host.prepend(this.field);
		this.field.hidden = !this.inline;
	}

	private async findWorkspaceNames(): Promise<void> {
		const generation = this.searchGeneration;
		const root = this.tree.getInput();
		const pattern = this.input.value;
		if (!root || !pattern) return;
		const queue = [root];
		const visited = new Set<string>();
		while (queue.length && !this.isDisposed && generation === this.searchGeneration && this.tree.getInput() === root) {
			const directory = queue.shift()!;
			if (visited.has(directory.resource.toString())) continue;
			visited.add(directory.resource.toString());
			try {
				if (this.tree.getNode(directory).children === undefined) await this.tree.updateChildren(directory, { recursive: false });
				if (this.isDisposed || generation !== this.searchGeneration || this.tree.getInput() !== root) return;
				for (const node of this.tree.getNode(directory).children ?? []) {
					const item = node.element as ExplorerItem;
					if (item.kind === FileKind.Directory || item.children?.length) queue.push(item);
				}
			} catch {
				// An inaccessible folder must not prevent finding files in other roots.
			}
		}
		if (this.isDisposed || generation !== this.searchGeneration || this.tree.getInput() !== root) return;
		this.tree.setFindPattern(pattern);
		status(localize('accessibility.explorerSearchComplete', 'Finished finding workspace file names.'));
	}
}

export class FileSorter {
	private readonly names = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

	constructor(@IConfigurationService private readonly configurationService: IConfigurationService) { }

	public compare(left: ExplorerItem, right: ExplorerItem): number {
		const order = this.configurationService.getValue<SortOrder>('explorer.sortOrder') ?? SortOrder.Default;
		const leftDirectory = left.kind === FileKind.Directory;
		const rightDirectory = right.kind === FileKind.Directory;
		if (order !== SortOrder.Mixed && leftDirectory !== rightDirectory) {
			return (leftDirectory ? -1 : 1) * (order === SortOrder.FilesFirst ? -1 : 1);
		}
		let result = 0;
		if (order === SortOrder.Modified) {
			result = (right.mtime ?? 0) - (left.mtime ?? 0);
		} else if (order === SortOrder.Type && !leftDirectory) {
			result = this.names.compare(extension(left.name), extension(right.name));
		} else if (order === SortOrder.FoldersNestsFiles && !leftDirectory) {
			result = Number(!!right.children?.length) - Number(!!left.children?.length);
		}
		const lexical = this.configurationService.getValue<LexicographicOptions>('explorer.sortOrderLexicographicOptions') ?? LexicographicOptions.Default;
		if (!result && lexical === LexicographicOptions.Unicode) {
			result = compareFileNamesUnicode(left.name, right.name);
		} else if (!result) {
			if (lexical !== LexicographicOptions.Default) {
				const leftUpper = /^\p{Lu}/u.test(left.name);
				const rightUpper = /^\p{Lu}/u.test(right.name);
				if (/^\p{L}/u.test(left.name) && /^\p{L}/u.test(right.name)) result = (Number(rightUpper) - Number(leftUpper)) * (lexical === LexicographicOptions.Lower ? -1 : 1);
			}
			if (!result) result = compareFileNames(left.name, right.name);
		}
		return this.configurationService.getValue<boolean>('explorer.sortOrderReverse') ? -result : result;
	}
}

function extension(name: string): string {
	const dot = name.lastIndexOf('.');
	return dot > 0 ? name.slice(dot + 1) : '';
}

/** One workspace root owns its glob rules and the ignore files encountered below it. */
export class FilesFilter extends Disposable {
	private readonly excludes: IParsedExcludeExpression;
	private readonly absolute: boolean;
	private readonly ignoreFiles = new ResourceMap<Promise<ignore.Ignore | undefined>>();
	private readonly excludedParents = new Set<string>();
	private readonly useIgnoreFiles: boolean;

	constructor(
		private readonly root: URI,
		readonly ignoreCase: boolean,
		private readonly files: IFileService,
		configuration: IConfigurationService,
	) {
		super();
		const expression = configuration.getValue<IExpression>('files.exclude', { resource: root }) ?? {};
		this.excludes = parseExcludeExpression(expression, { ignoreCase });
		this.absolute = Object.keys(expression).some(pattern => /^(?:[\\/]|[a-z]:[\\/])/i.test(pattern));
		this.useIgnoreFiles = configuration.getValue<boolean>('explorer.excludeGitIgnore', { resource: root });
		if (this.useIgnoreFiles) {
			this._register(files.onDidChangeFiles(event => {
				for (const resource of this.ignoreFiles.keys()) {
					if (event.contains(resource)) this.ignoreFiles.delete(resource);
				}
			}));
		}
	}

	private async readIgnoreFile(resource: URI): Promise<ignore.Ignore | undefined> {
		try {
			const { content } = await this.files.readFile(resource);
			return ignore({ ignoreCase: this.ignoreCase }).add(content);
		} catch (error) {
			// A missing or unreadable ignore file must not hide the directory itself.
			if (!(error instanceof FileNotFoundError)) console.warn('Could not load Explorer ignore rules', error);
			return undefined;
		}
	}

	private async rulesFor(directory: URI, entries: readonly IFileEntry[]) {
		const rules: Promise<{ start: number; matcher: ignore.Ignore | undefined; }>[] = [];
		for (let folder = directory; ; folder = dirname(folder)) {
			const resource = folder.joinPathSegment('.gitignore');
			let pending = this.ignoreFiles.get(resource);
			if (!pending) {
				const missing = extUri.isEqual(folder, directory) && !entries.some(entry => entry.kind === FileKind.File &&
					(this.ignoreCase ? entry.name.toLowerCase() : entry.name) === '.gitignore');
				pending = missing ? Promise.resolve(undefined) : this.readIgnoreFile(resource);
				this.ignoreFiles.set(resource, pending);
			}
			const start = folder.path.replace(/\/$/, '').length + 1;
			rules.push(pending.then(matcher => ({ start, matcher })));
			if (folder.path.length <= this.root.path.length) break;
		}
		return Promise.all(rules);
	}

	async filter(parent: ExplorerItem, entries: readonly IFileEntry[]): Promise<ExplorerItem[]> {
		const rules = this.useIgnoreFiles ? await this.rulesFor(parent.resource, entries) : [];
		const normalize = (name: string) => this.ignoreCase ? name.toLowerCase() : name;
		const siblings = new Set(entries.map(entry => normalize(entry.name)));
		const hasSibling = (name: string) => siblings.has(normalize(name));
		const result: ExplorerItem[] = [];
		const start = this.root.path.replace(/\/$/, '').length + 1;
		const parentExcluded = this.excludedParents.has(parent.resource.path.slice(start));
		const ignored = (entry: IFileEntry) => {
			for (const rule of rules) {
				const match = rule.matcher?.test(entry.resource.path.slice(rule.start) + (entry.kind === FileKind.Directory ? '/' : ''));
				if (match?.ignored || match?.unignored) return match.ignored;
			}
			return false;
		};
		for (const entry of entries) {
			const relative = entry.resource.path.slice(start);
			const directory = entry.kind === FileKind.Directory;
			const hidden = !this.excludes.isExcepted(relative) && (
				parentExcluded || this.excludes.matchesExclude(relative, entry.name, hasSibling) !== null ||
				this.absolute && this.excludes.matchesExclude(entry.resource.fsPath, entry.name, hasSibling) !== null || ignored(entry)
			);
			if (hidden && !(directory && this.excludes.couldExceptionMatchBeneath(relative))) continue;
			if (hidden) this.excludedParents.add(relative);
			else if (directory) this.excludedParents.delete(relative);
			result.push(ExplorerItem.fromFileEntry(entry));
		}
		return result;
	}
}

export class ExplorerDataSource extends Disposable {
	private readonly filters = this._register(new DisposableMap<string, FilesFilter>());

	constructor(
		private readonly sorter: FileSorter,
		@IFileService private readonly fileService: IFileService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IWorkspaceContextService private readonly workspaceContextService: IWorkspaceContextService,
	) {
		super();
		const reset = () => this.filters.clearAndDisposeAll();
		this._register(workspaceContextService.onDidChangeWorkspace(reset));
		this._register(configurationService.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration('files.exclude') || event.affectsConfiguration('explorer.excludeGitIgnore')) reset();
		}));
	}

	public hasChildren(item: ExplorerItem): boolean {
		return item.kind === FileKind.Directory || !!item.children?.length;
	}

	public async getChildren(item: ExplorerItem): Promise<readonly ExplorerItem[]> {
		if (item.children) {
			return item.children;
		}
		const root = this.workspaceContextService.getWorkspaceFolder(item.resource)?.uri ?? item.resource;
		const ignoreCase = this.fileService.hasProvider(root) && !this.fileService.hasCapability(root, FileSystemProviderCapabilities.PathCaseSensitive);
		const key = extUri.getComparisonKey(root);
		let filter = this.filters.get(key);
		if (!filter || filter.ignoreCase !== ignoreCase) {
			filter = this.filters.set(key, new FilesFilter(root, ignoreCase, this.fileService, this.configurationService));
		}
		const raw = await this.fileService.readDirectory(item.resource);
		let entries = await filter.filter(item, raw);
		if (this.configurationService.getValue<SortOrder>('explorer.sortOrder') === SortOrder.Modified) {
			entries = await Promise.all(entries.map(async entry => {
				const stat = await this.fileService.stat(entry.resource);
				return new ExplorerItem(entry.resource, entry.name, entry.kind, entry.children, stat.modifiedAtMillis);
			}));
		}
		entries.sort((left, right) => this.sorter.compare(left, right));
		if (!this.configurationService.getValue<boolean>(ExplorerFileNestingSettingId.Enabled)) {
			return entries;
		}
		const patterns = this.configurationService.getValue<Record<string, string>>(ExplorerFileNestingSettingId.Patterns);
		const rules = Object.entries(patterns).map(([parent, children]) => [parent, children.split(',').map(child => child.trim()).filter(Boolean)] as const);
		const files = entries.filter(entry => entry.kind === FileKind.File);
		const filesByName = new Map(files.map(file => [file.name, file]));
		const nests = new ExplorerFileNestingTrie(rules).nest(files.map(file => file.name), item.name);
		const roots = entries.filter(entry => entry.kind !== FileKind.File);
		for (const [name, childNames] of nests) {
			const file = filesByName.get(name)!;
			const children = [...childNames].map(child => filesByName.get(child)!).sort((left, right) => this.sorter.compare(left, right));
			roots.push(children.length ? new ExplorerItem(file.resource, file.name, file.kind, children, file.mtime) : file);
		}
		return roots.sort((left, right) => this.sorter.compare(left, right));
	}
}

/** Owns the labels and hovers created for the currently rendered tree rows. */
export class FilesRenderer extends Disposable {
	private readonly labels: ResourceLabels;
	private readonly renderedRows = this._register(new DisposableMap<HTMLElement, DisposableStore>());

	constructor(
		private readonly document: Document,
		@IWorkspaceContextService workspaceContextService: IWorkspaceContextService,
		@IResourceIconRenderer resourceIconRenderer: IResourceIconRenderer,
		@IHoverService private readonly hoverService: IHoverService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IDecorationsService decorationsService: IDecorationsService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@ILabelService labelService: ILabelService,
	) {
		super();
		this.labels = this._register(new ResourceLabels(DEFAULT_LABELS_CONTAINER, {
			workspaceContextService,
			resourceIconRenderer,
			decorationsService,
			labelService,
		}));
	}

	public disposeRow(row: HTMLDivElement): void {
		const content = row.querySelector<HTMLElement>('.ash-explorer-row-content');
		if (content) this.renderedRows.deleteAndDispose(content);
	}

	public renderCompressedElements(items: readonly ExplorerItem[]): HTMLElement {
		const content = this.renderElement(items[items.length - 1]!, items.length > 1 ? items.map(item => item.name) : undefined);
		if (items.length > 1) {
			content.classList.add('ash-explorer-compressed');
			content.querySelectorAll<HTMLElement>('.ash-icon-label-segment').forEach((segment, index) => {
				segment.dataset.explorerSegment = String(index);
				segment.dataset.resource = items[index]!.resource.toString();
			});
		}
		return content;
	}

	public renderElement(item: ExplorerItem, names?: readonly string[]): HTMLElement {
		const content = h(this.document, 'span');
		content.className = `ash-explorer-row-content ash-explorer-${item.kind}`;
		content.dataset.resource = item.resource.toString();
		const resources = this.renderedRows.set(content, new DisposableStore());
		const label = resources.add(this.labels.create(content));
		const decoration = provideDecorations(item);
		const options = {
			hidePath: true,
			extraClasses: ['ash-icon-label-wide-gap'],
			fileKind: item.kind,
			fileDecorations: {
				colors: this.configurationService.getValue<boolean>('explorer.decorations.colors') ?? true,
				badges: this.configurationService.getValue<boolean>('explorer.decorations.badges') ?? true,
			},
			...(decoration ? {
				suffix: this.configurationService.getValue<boolean>('explorer.decorations.badges') === false ? undefined : decoration.letter,
				ariaLabel: localize('workbench.explorerDecoratedFile', '{0}, {1}', item.name, decoration.tooltip),
			} : {}),
		};
		if (names) label.setResource({ resource: item.resource, name: names }, options);
		else label.setFile(item.resource, options);
		const labelText = label.element.querySelector<HTMLElement>('.ash-icon-label-text');
		resources.add(this.hoverService.setupHover({
			target: label.element,
			appearance: { compact: true },
			content: () => labelText && labelText.scrollWidth > labelText.clientWidth ? names?.join('/') ?? item.name : undefined,
			groupId: 'explorer.items',
		}));
		if (item.kind === FileKind.File) {
			for (const contribution of explorerFileContribRegistry.create(this.instantiationService, content, resources)) {
				contribution.setResource(item.resource);
				resources.add(toDisposable(() => contribution.setResource(undefined)));
			}
		}
		return content;
	}
}

/** Applies Explorer file operations to browser drag payloads; the tree owns drag feedback. */
export class FileDragAndDrop extends AbstractDisposable implements TreeDragAndDrop<ExplorerItem> {
	private readonly lifetime = new CancellationTokenSource();
	constructor(
		private readonly onError: (error: unknown) => void,
		private readonly resolveItems: (items: readonly ExplorerItem[]) => readonly ExplorerItem[],
		@IFileService private readonly files: IFileService,
		@IWorkspaceContextService private readonly workspace: IWorkspaceContextService,
		@IConfigurationService private readonly configuration: IConfigurationService,
		@IDialogService private readonly dialogs: IDialogService,
		@IPathService private readonly paths: IPathService,
		@IProgressService private readonly progress: IProgressService,
		@IWorkingCopyFileService private readonly workingCopyFiles: IWorkingCopyFileService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
	) { super(); }

	protected disposeCore(): void { this.lifetime.dispose(true); }

	public getDragURI(item: ExplorerItem): string | undefined {
		const source = this.resolveItems([item])[0] ?? item;
		return this.isRoot(source) ? undefined : source.resource.toString();
	}

	public onDragStart(data: TreeDragData<ExplorerItem>, event: DragEvent): void {
		if (!event.dataTransfer) return;
		const resources = this.resolveItems(data.elements).map(item => ({ resource: item.resource, isDirectory: item.kind === FileKind.Directory }));
		this.instantiationService.invokeFunction(fillEditorsDragData, resources, event);
		const paths = resources.filter(({ resource }) => resource.scheme === Schemas.file).map(({ resource }) => resource.fsPath);
		if (paths.length) event.dataTransfer.setData(CodeDataTransfers.FILES, JSON.stringify(paths));
	}

	public onDragOver(data: TreeDragData<ExplorerItem>, target: ExplorerItem | undefined, _index: number | undefined, _sector: unknown, event: DragEvent): boolean | TreeDragOverReaction {
		const directory = this.getDirectory(this.segmentTarget(target, event));
		const copy = this.isCopy(event) || data.kind === 'native';
		if (!this.configuration.getValue<boolean>('explorer.enableDragAndDrop') || !directory || this.files.hasCapability(directory, FileSystemProviderCapabilities.Readonly)) return false;
		if (data.elements.some(item => !(item instanceof ExplorerItem)) || !data.elements.length && ![DataTransfers.FILES, Mimes.uriList, DataTransfers.INTERNAL_URI_LIST].some(type => data.types.includes(type))) return false;
		const sources = data.kind === 'internal' ? this.resolveItems(data.elements) : data.elements;
		if (sources.some(item => this.isRoot(item) || item.kind === FileKind.Directory && extUriBiasedIgnorePathCase.isEqualOrParent(directory, item.resource) || !copy && extUriBiasedIgnorePathCase.isEqual(dirname(item.resource), directory))) return false;
		return { accept: true, effect: copy ? 'copy' : 'move', autoExpand: true, ...(target?.kind === FileKind.File ? { bubble: 'up' as const } : {}) };
	}

	public drop(data: TreeDragData<ExplorerItem>, target: ExplorerItem | undefined, index: number | undefined, sector: unknown, event: DragEvent): void {
		if (!this.onDragOver(data, target, index, sector, event)) return;
		const directory = this.getDirectory(this.segmentTarget(target, event))!;
		const copy = this.isCopy(event) || data.kind === 'native';
		const workspaceId = this.workspace.getWorkspace().id;
		const uris = data.kind === 'native' && !data.files.length ? event.dataTransfer?.getData(DataTransfers.INTERNAL_URI_LIST) || event.dataTransfer?.getData(Mimes.uriList) || '' : '';
		void this.performDrop({ ...data, elements: data.kind === 'internal' ? this.resolveItems(data.elements) : data.elements }, directory, copy, workspaceId, uris).catch(error => {
			if (!isCancellationError(error)) this.onError(error);
		});
	}

	private segmentTarget(item: ExplorerItem | undefined, event: DragEvent): ExplorerItem | undefined {
		const segment = typeof Element !== 'undefined' && event.target instanceof Element ? event.target.closest<HTMLElement>('[data-explorer-segment]') : null;
		if (!item || item.kind !== FileKind.Directory || !segment?.dataset.resource) return item;
		const resource = URI.parse(segment.dataset.resource);
		return extUriBiasedIgnorePathCase.isEqualOrParent(item.resource, resource) ? new ExplorerItem(resource, basename(resource), FileKind.Directory) : item;
	}

	private getDirectory(item: ExplorerItem | undefined): URI | undefined {
		if (item?.resource.scheme === 'ash-workspace') return undefined;
		if (item) return item.kind === FileKind.Directory ? item.resource : dirname(item.resource);
		const folders = this.workspace.getWorkspace().folders;
		return folders.length === 1 ? folders[0]!.uri : undefined;
	}

	private isRoot(item: ExplorerItem): boolean {
		return item.resource.scheme === 'ash-workspace' || this.workspace.getWorkspace().folders.some(folder => extUriBiasedIgnorePathCase.isEqual(folder.uri, item.resource));
	}

	private isCopy(event: DragEvent): boolean {
		return isMacintosh ? event.altKey : event.ctrlKey;
	}

	private async performDrop(data: TreeDragData<ExplorerItem>, directory: URI, copy: boolean, workspaceId: string, uriList: string): Promise<void> {
		using transfer = new CancellationTokenSource(this.lifetime.token);
		using changed = this.workspace.onDidChangeWorkspace(() => {
			if (workspaceId !== this.workspace.getWorkspace().id) transfer.cancel();
		});
		const imported: ExplorerItem[] = [];
		for (const line of UriList.parse(uriList).filter(Boolean)) {
			const resource = URI.parse(line);
			if (resource.scheme !== 'file') throw new TypeError(localize('files.invalidDropURI', 'Invalid dropped file URI.'));
			const stat = await this.files.stat(resource);
			imported.push(new ExplorerItem(resource, basename(resource), stat.kind));
		}
		const sources = [...data.elements, ...imported];
		if (sources.some(item => item.kind === FileKind.Directory && extUriBiasedIgnorePathCase.isEqualOrParent(directory, item.resource))) throw new Error(localize('files.pasteIntoSelf', 'Cannot paste a folder into itself.'));
		const items = sources.filter(item => !sources.some(parent => parent !== item && parent.kind === FileKind.Directory && extUriBiasedIgnorePathCase.isEqualOrParent(item.resource, parent.resource)));
		if (!copy && this.configuration.getValue<boolean>('explorer.confirmDragAndDrop')) {
			const confirmed = await this.dialogs.confirm({ message: localize('files.dragMoveConfirm', 'Move {0} items to {1}?', items.length, basename(directory)), primaryButton: localize('files.dragMove', 'Move') });
			if (!confirmed.confirmed) return;
		}
		for (const item of items) {
			if (this.isDisposed || workspaceId !== this.workspace.getWorkspace().id) return;
			if (!await this.paths.hasValidBasename(directory, item.name)) throw new Error(localize('files.invalidDropName', 'Invalid file name: {0}', item.name));
		}
		const remaining = await resolveFolderConflicts(this.instantiationService, this.files, items, directory, copy, transfer.token);
		if (!remaining) return;
		for (const item of remaining) {
			const target = copy ? await availablePasteTarget(this.files, directory, item.name) : directory.joinPathSegment(item.name);
			if (this.isDisposed || workspaceId !== this.workspace.getWorkspace().id) return;
			if (!copy) await this.workingCopyFiles.move(item.resource, target);
			else if (item.kind !== FileKind.File) await this.files.copy(item.resource, target);
			else if (!await copyFileWithProgress(this.files, this.progress, item.resource, target, transfer.token)) return;
		}
		for (const file of data.files) {
			if (this.isDisposed || workspaceId !== this.workspace.getWorkspace().id) return;
			if (!await this.paths.hasValidBasename(directory, file.name)) throw new Error(localize('files.invalidDropName', 'Invalid file name: {0}', file.name));
			const target = await availablePasteTarget(this.files, directory, file.name);
			if (this.isDisposed || workspaceId !== this.workspace.getWorkspace().id) return;
			if (!await importLocalFile(this.files, this.progress, target, file, transfer.token)) return;
		}
		status(localize('accessibility.explorerDropComplete', 'Finished transferring files.'));
	}
}
