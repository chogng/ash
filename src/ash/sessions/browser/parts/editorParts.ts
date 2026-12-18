import '../../../workbench/contrib/modernUI/browser/media/tabs.css';
import './media/editorPart.css';
import { EditorInputCapabilities, isEditorPaneWithSelection } from '../../../workbench/common/editor.js';
import { isEditorPaneWithViewState } from '../../../workbench/browser/parts/editor/editorWithViewState.js';
import { DockedEditorInput } from '../../../workbench/browser/parts/editor/dockedEditorInput.js';
import { TextEditorSelectionSource } from '../../../platform/editor/common/editor.js';
import { isArtifactEditorInput } from '../../contrib/artifact/common/artifactWorkspace.js';
import { SessionSideChatEditorInput } from '../../contrib/chat/browser/sessionSideChatEditorInput.js';
import { Emitter } from '../../../base/common/event.js';
import { CancellationError, isCancellationError } from '../../../base/common/errors.js';
import { DisposableStore, toDisposable, type IDisposable } from '../../../base/common/lifecycle.js';
import type { SerializedGridDescriptor } from '../../../base/browser/ui/grid/grid.js';
import type { IDimension } from '../../../base/browser/dom.js';
import { isRecord } from '../../../base/common/types.js';
import { EditorParts as WorkbenchEditorParts } from '../../../workbench/browser/parts/editor/editorParts.js';
import { IEditorPart, EditorPart, type IEditorPartOptions } from '../../../workbench/browser/parts/editor/editorPart.js';
import type { IEditorGroupView } from '../../../workbench/browser/parts/editor/editor.js';
import type { IResourceEditorInput, IEditorPane } from '../../../workbench/common/editor.js';
import { GroupDirection } from '../../../workbench/services/editor/common/editorGroupsService.js';
import { findDefaultGroup, findGroup, type IEditorGroupScope } from '../../../workbench/services/editor/common/editorGroupFinder.js';
import type { EditorOpenOptions, EditorOpenTarget } from '../../../workbench/services/editor/common/editorService.js';
import { parseEditorWorkingSet, parseEditorWorkingSetLayout, type ApplyEditorWorkingSetOptions, type EditorWorkingSet, type EditorWorkingSetLayout, type EditorWorkingSetTarget, type EditorGroupWorkingSet } from '../../../workbench/services/editor/common/editorWorkingSet.js';
import { WorkbenchEditorToolsAvailable } from '../../../workbench/common/contextkeys.js';
import { TerminalEditorInput } from '../../../workbench/contrib/terminal/browser/terminalEditorInput.js';
import { EmptyFileEditorInput } from '../../../workbench/contrib/sessions/browser/emptyFileEditorInput.js';
import { isSearchEditorInput, SearchEditorID } from '../../../workbench/contrib/searchEditor/browser/constants.js';
import { URI } from '../../../base/common/uri.js';
import { BrowserViewUri } from '../../../platform/browserView/common/browserViewUri.js';
import type { Constructor } from '../../../platform/instantiation/common/descriptors.js';
import { IInstantiationService } from '../../../platform/instantiation/common/instantiation.js';
import { IConfigurationService } from '../../../platform/configuration/common/configuration.js';
import { IStorageService } from '../../../platform/storage/common/storage.js';
import { IAccessibilityService } from '../../../platform/accessibility/common/accessibility.js';
import { IContextKeyService } from '../../../platform/contextkey/browser/contextKeyService.js';
import { IAuxiliaryWindowService } from '../../../workbench/services/auxiliaryWindow/browser/auxiliaryWindowService.js';
import { DesktopMainEditorPart, SESSIONS_FILES_CONTAINER_ID } from './desktopEditorPart.js';
import { desktopEditorTools, SessionsEditorToolContext, type DesktopEditorTool } from '../../common/contextkeys.js';
import { Menus } from '../menus.js';
import { desktopEditorGroupOptions, EditorArea, type ToolSlot } from './editorPart.js';

/** Documents are serialized once. Sessions adds only their Part membership and geometry. */
export interface DesktopEditorWorkingSet extends EditorWorkingSet {
	readonly toolParts?: {
		readonly version: 1 | 2;
		readonly layout: SerializedGridDescriptor;
		readonly positioned?: readonly DesktopEditorTool[];
		readonly manuallyArranged?: boolean;
		readonly closedSlots?: Readonly<Partial<Record<DesktopEditorTool, ToolSlot>>>;
		readonly parts: Readonly<Record<DesktopEditorTool, {
			readonly groups: readonly number[];
			readonly layout?: EditorWorkingSetLayout;
		}>>;
	};
}

function editorTool(input: IResourceEditorInput): DesktopEditorTool {
	if (input instanceof SessionSideChatEditorInput) { return 'chat'; }
	if (input instanceof TerminalEditorInput) { return 'terminal'; }
	if (input.resource.scheme === BrowserViewUri.scheme) { return 'browser'; }
	if (isSearchEditorInput(input)) { return 'search'; }
	if (isArtifactEditorInput(input)) { return 'artifacts'; }
	return 'files';
}

function serializedTool(entry: EditorGroupWorkingSet['editors'][number]): DesktopEditorTool {
	if (entry.input.typeId === SessionSideChatEditorInput.ID) { return 'chat'; }
	if (entry.input.typeId === TerminalEditorInput.ID) { return 'terminal'; }
	if (entry.input.typeId === 'workbench.editorInput.browser') { return 'browser'; }
	if (entry.paneId === SearchEditorID) { return 'search'; }
	const resourceInput = entry.input.value;
	if (entry.input.typeId === 'workbench.editorInput.resource' && isRecord(resourceInput) && typeof resourceInput.resource === 'string'
		&& isSearchEditorInput({ resource: URI.parse(resourceInput.resource), editorId: typeof resourceInput.editorId === 'string' ? resourceInput.editorId : undefined })) {
		return 'search';
	}
	return 'files';
}

function projectLayout(layout: EditorWorkingSetLayout, ids: ReadonlySet<number>, groupIds?: ReadonlyMap<number, number>): EditorWorkingSetLayout | undefined {
	if (layout.type === 'leaf') {
		if (!ids.has(layout.data.groupId)) return undefined;
		const groupId = groupIds?.get(layout.data.groupId);
		return groupId === undefined ? layout : { ...layout, data: { groupId } };
	}
	const children = layout.children.map(child => projectLayout(child, ids, groupIds))
		.filter((child): child is EditorWorkingSetLayout => !!child)
		.flatMap(child => child.type === 'branch' && child.orientation === layout.orientation ? child.children : [child]);
	if (!children.length) { return undefined; }
	return children.length === 1 ? { ...children[0]!, size: layout.size } : { ...layout, children };
}

/** Fold the former group grid into tool positions; each Part keeps its own projected group layout. */
function legacyToolLayout(saved: EditorWorkingSet): SerializedGridDescriptor | undefined {
	if (!saved.layout) return undefined;
	const seen = new Set<DesktopEditorTool>();
	const groups = new Map(saved.groups.map(group => [group.id, group]));
	const project = (node: EditorWorkingSetLayout, parentOrientation?: number): SerializedGridDescriptor | undefined => {
		if (node.type === 'leaf') {
			const group = groups.get(node.data.groupId);
			if (!group) return undefined;
			const tools = group.editors.length ? [...new Set(group.editors.map(serializedTool))] : ['files' as const];
			const children = tools.filter(tool => !seen.has(tool)).map(tool => {
				seen.add(tool);
				return { ...node, data: tool, size: node.size / tools.length };
			});
			if (!children.length) return undefined;
			return children.length === 1 ? children[0] : {
				type: 'branch', orientation: parentOrientation === 1 ? 0 : 1,
				size: node.size, priority: node.priority, children,
			};
		}
		const children = node.children.map(child => project(child, node.orientation))
			.filter((child): child is SerializedGridDescriptor => !!child)
			.flatMap(child => child.type === 'branch' && child.orientation === node.orientation ? child.children : [child]);
		if (!children.length) return undefined;
		return children.length === 1 ? { ...children[0]!, size: node.size } : { ...node, children };
	};
	const projected = project(saved.layout);
	const missing: SerializedGridDescriptor[] = desktopEditorTools.filter(tool => !seen.has(tool))
		.map(tool => ({ type: 'leaf', data: tool, size: 300, priority: 0, visible: false }));
	if (projected && !missing.length) return projected;
	return {
		type: 'branch', orientation: 1, size: saved.layout.size, priority: 0,
		children: [...(projected?.type === 'branch' && projected.orientation === 1 ? projected.children : projected ? [projected] : []), ...missing],
	};
}

function restorePartLayout(part: EditorPart, layout: EditorWorkingSetLayout, groupIds: ReadonlyMap<number, number>): void {
	const ids = new Set<number>();
	const collect = (node: EditorWorkingSetLayout): void => {
		if (node.type === 'leaf') { ids.add(node.data.groupId); }
		else { node.children.forEach(collect); }
	};
	collect(layout);
	const mapping = new Map([...groupIds].filter(([saved, id]) => ids.has(saved) && part.groups.some(group => group.id === id)));
	const projected = projectLayout(layout, new Set(mapping.keys()));
	if (projected) { part.restoreLayout(projected, mapping); }
}

function hasVisibleGroup(layout: EditorWorkingSetLayout): boolean {
	return layout.type === 'leaf' ? layout.visible : layout.children.some(hasVisibleGroup);
}

/** Owns the Sessions tool Parts and their scoped contexts. */
export class EditorParts extends WorkbenchEditorParts {
	private readonly revealed = this._register(new Emitter<void>());
	public readonly onDidRevealActiveEditor = this.revealed.event;
	private inWorkingSet: (id: number) => boolean = () => true;
	private documentGroupsVisible = true;
	private coveredDocumentLayout: EditorWorkingSet | undefined;
	private coveredActiveGroup: number | undefined;
	private applying = false;
	private waitForWorkingSet = () => Promise.resolve();
	private readonly hosts: ReadonlyMap<DesktopEditorTool, EditorPart>;
	public readonly filesPart: DesktopMainEditorPart;
	public readonly artifactsPart: EditorPart;
	public readonly area: EditorArea;

	constructor(
		container: HTMLElement,
		options: IEditorPartOptions,
		@IAuxiliaryWindowService windows: IAuxiliaryWindowService,
		@IAccessibilityService accessibility: IAccessibilityService,
		@IStorageService storage: IStorageService,
		@IInstantiationService services: IInstantiationService,
		@IConfigurationService configuration: IConfigurationService,
		@IContextKeyService contextKeys: IContextKeyService,
	) {
		// The base coordinator needs the main Part at construction time.
		using pending = new DisposableStore();
		const resources = pending.add(new DisposableStore());
		const area = resources.add(services.createInstance(EditorArea, container));
		const createTool = <T extends EditorPart>(
			ctor: Constructor<T>,
			tool: DesktopEditorTool,
			partOptions: IEditorPartOptions,
		): T => {
			const container = area.domNode.ownerDocument.createElement('div');
			area.domNode.append(container);
			resources.add(toDisposable(() => container.remove()));
			const context = resources.add(contextKeys.createScoped(container));
			context.createKey(SessionsEditorToolContext.key, tool);
			const scope = services.createChild(undefined, resources);
			scope.registerInstance(IContextKeyService, context);
			const part = resources.add(scope.createInstance(ctor, container, {
				supportsGroupSplitting: WorkbenchEditorToolsAvailable,
				...partOptions,
				floatingBorder: false,
				contextKeyService: context,
			} satisfies IEditorPartOptions));
			scope.registerInstance(IEditorPart, part);
			return part;
		};
		const { modalContainer, titleActions, ...toolOptions } = options;
		const filesPart = createTool(DesktopMainEditorPart, 'files', {
			...toolOptions,
			modalContainer,
			titleActions,
			canDropEditor: input => !isArtifactEditorInput(input) && !isSearchEditorInput(input),
		});
		super(filesPart, windows, undefined, accessibility, storage, services, configuration);
		this.filesPart = filesPart;
		this.area = area;
		pending.delete(resources);
		this._register(resources);
		const hosts = new Map<DesktopEditorTool, EditorPart>([['files', filesPart]]);
		this.hosts = hosts;
		try {
			for (const tool of desktopEditorTools) {
				if (tool === 'files' || tool === 'artifacts') continue;
				hosts.set(tool, createTool(EditorPart, tool, {
					...toolOptions,
					groupViewOptions: desktopEditorGroupOptions,
					canDropEditor: input => !isArtifactEditorInput(input) && (tool === 'search') === isSearchEditorInput(input),
					titleActions,
				}));
			}
			this.artifactsPart = createTool(EditorPart, 'artifacts', {
				...toolOptions,
				groupViewOptions: {
					...desktopEditorGroupOptions,
					hostLayoutActionsWithTabs: true,
					menuIds: { tabsBarAddTab: Menus.AddArtifactToChat, editorActions: Menus.SessionsEditorTitle, headerLayout: Menus.EditorPartLayout },
				},
				titleActions, supportsGroupSplitting: false, canDropEditor: input => this.artifactsPart.activeGroup.inputs.includes(input),
			});
			hosts.set('artifacts', this.artifactsPart);
			for (const [tool, part] of hosts) {
				area.addTool(tool, part, part.domNode.parentElement!);
				for (const group of part.groups) {
					if (!group.inputs.length) { part.setGroupVisible(group.id, false); }
				}
				if (tool !== 'files') {
					this._register(this.registerEditorPart(part, input => editorTool(input) === tool, () => this.syncArea()));
				}
			}
			this._register(this.onDidChangeEditors(event => {
				if (this.applying) { return; }
				if (event.kind === 'groupChanged' && event.event.kind === 'editorClosed') {
					const host = [...this.hosts.values()].find(part => part.groups.some(group => group.id === event.groupId));
					const group = host?.groups.find(candidate => candidate.id === event.groupId);
					if (host && group && group.id !== this.pageGroupId && group.inputs.length === 0) { host.setGroupVisible(group.id, false); }
				}
				this.syncArea();
			}));
			this._register(filesPart.onDidChangeDetailsVisibility(() => this.syncArea()));
			this.syncArea();
		} catch (error) {
			this.dispose();
			throw error;
		}
	}

	public get pageGroupId(): number { return this.filesPart.pageGroupId; }
	public get artifactsGroup(): IEditorGroupView { return this.artifactsPart.activeGroup; }
	public isProductGroup(id: number): boolean { return id === this.pageGroupId || id === this.artifactsGroup.id; }

	/** Temporarily present a page without replacing the workspace's editor inputs or groups. */
	public async openCoveringPage(input: IResourceEditorInput, restoreTitle: () => boolean): Promise<{
		readonly pane: IEditorPane;
		close(): Promise<void>;
	}> {
		const part = this.filesPart;
		const page = part.groups.find(group => group.id === this.pageGroupId)!;
		const previousInput = page.activeInput;
		const previousGroup = this.activeGroup;
		const visible = new Set(part.groups.filter(group => part.isGroupVisible(group.id)));
		const close = async (): Promise<void> => {
			if (this.isDisposed) return;
			if (page.getEditorPane(input)) {
				await page.closeEditor(input, { skipConfirmation: true, reason: 'reset' });
			}
			if (this.isDisposed) return;
			if (previousInput && page.getEditorPane(previousInput) && page.activeInput !== previousInput) {
				await page.openEditor(previousInput, { preserveFocus: true });
			}
			if (this.isDisposed) return;
			for (const group of part.groups) part.setGroupVisible(group.id, visible.has(group));
			page.setTitleVisible(restoreTitle());
			if (this.groups.includes(previousGroup)) this.activateGroup(previousGroup.id);
			this.syncArea();
		};
		try {
			const pane = await this.openEditor(input, { pinned: true, preserveFocus: true }, { groupId: page.id });
			for (const group of part.groups) part.setGroupVisible(group.id, group === page);
			page.setTitleVisible(false);
			this.activateGroup(page.id);
			this.syncArea();
			return { pane, close };
		} catch (error) {
			await close();
			throw error;
		}
	}
	public getDocumentGroup(tool: 'browser' | 'files'): IEditorGroupView {
		return findDefaultGroup(this.groupScope(this.hosts.get(tool)!));
	}

	/** Legacy Chat saved one snapshot per tool. Preserve the owning Part even for mixed tabs. */
	public mergeWorkingSets(first: EditorWorkingSet, second: EditorWorkingSet): DesktopEditorWorkingSet {
		const left = this.readParts(first);
		const right = this.readParts(second);
		const groups = [...first.groups, ...second.groups].map((group, index) => ({ ...group, id: index + 1 }));
		const merged = { id: first.id, groups, activeGroupIndex: first.activeGroupIndex };
		if (!left || !right) return merged;
		const parts = { ...left.parts };
		for (const tool of desktopEditorTools) {
			const useSecond = right.parts[tool].groups.length > 0;
			const state = (useSecond ? right : left).parts[tool];
			const saved = useSecond ? second : first;
			const ids = new Map(saved.groups.map((group, index) => [group.id!, (useSecond ? first.groups.length : 0) + index + 1]));
			parts[tool] = { groups: state.groups.map(id => ids.get(id)!), layout: state.layout && projectLayout(state.layout, new Set(state.groups), ids) };
		}
		return { ...merged, toolParts: { ...left, parts } };
	}

	public get mainWindowGroups(): readonly IEditorGroupView[] { return [...this.hosts.values()].flatMap(part => part.groups); }
	public get titlebarTabsGroup(): IEditorGroupView | undefined {
		if (this.area.hasProductPage) {
			if (!this.filesPart.isGroupVisible(this.pageGroupId)) return this.artifactsGroup;
			return this.filesPart.groups.find(group => group.id === this.pageGroupId);
		}
		const tool = this.area.titlebarTool;
		const part = tool && this.hosts.get(tool);
		// Only a group spanning the entire top edge can lend its tabs to the window.
		return part?.groups.find(group => group.id !== this.pageGroupId && part.isGroupVisible(group.id)
			&& [GroupDirection.UP, GroupDirection.LEFT, GroupDirection.RIGHT].every(direction => !part.findGroup({ direction }, group)));
	}
	public get filesDetailsOpen(): boolean { return this.filesPart.detailsOpen; }
	public get filesDetailsVisible(): boolean { return this.filesPart.detailsVisible; }
	public get fileEditorsVisible(): boolean {
		return this.filesPart.fileGroups.some(group => group.inputs.length > 0 && this.filesPart.isGroupVisible(group.id));
	}

	public setGroupScope(contains: (id: number) => boolean, supportsFilesDetails: () => boolean = () => true): IDisposable {
		this.inWorkingSet = contains;
		const files = this.filesPart.setGroupScope(contains, supportsFilesDetails);
		return toDisposable(() => {
			this.inWorkingSet = () => true;
			files.dispose();
		});
	}

	public get documentGroups(): readonly IEditorGroupView[] {
		return this.mainWindowGroups.filter(group => !this.isProductGroup(group.id));
	}

	public get hasDocumentEditors(): boolean {
		return this.documentGroups.some(group => group.inputs.some(input => !(input instanceof DockedEditorInput)));
	}

	/** Keep the active working set's geometry while another entry covers its editor groups. */
	public setDocumentGroupsVisible(visible: boolean): void {
		if (this.documentGroupsVisible === visible) return;
		if (!visible) {
			this.coveredActiveGroup = this.activeGroup.id;
			this.coveredDocumentLayout = this.saveWorkingSet('covered-entry');
		}
		this.documentGroupsVisible = visible;
		if (visible && this.coveredDocumentLayout) {
			this.restoreWorkingSetLayout(this.coveredDocumentLayout, new Map(this.mainWindowGroups.map(group => [group.id, group.id])));
		}
		const documents = this.documentGroups;
		for (const group of this.mainWindowGroups) {
			if (this.isProductGroup(group.id)) continue;
			if (!visible || !documents.includes(group)) this.setGroupVisible(group.id, false);
			else if (!this.coveredDocumentLayout) this.setGroupVisible(group.id, true);
		}
		if (visible) {
			const active = this.coveredActiveGroup;
			if (active !== undefined && documents.some(group => group.id === active) && this.isGroupVisible(active)) this.activateGroup(active);
			this.coveredDocumentLayout = undefined;
		}
	}

	public activateDocumentGroup(): void {
		const groups = this.documentGroups;
		if (groups[0] && !groups.includes(this.activeGroup)) this.activateGroup(groups[0].id);
	}

	public focusDocuments(): void {
		if (this.filesDetailsVisible && !this.filesPart.isEditorVisible) this.filesPart.auxiliaryBar.focus();
		else this.focus();
	}

	public showDocumentEditors(): boolean {
		const groups = this.documentGroups;
		if (!groups.some(group => group.inputs.length > 0)) {
			this.showEmptyGroup();
			return false;
		}
		if (this.filesDetailsOpen) this.filesPart.setEditorVisible(true);
		if (!groups.includes(this.activeGroup) || !this.isGroupVisible(this.activeGroup.id)) {
			const group = groups.find(group => this.isGroupVisible(group.id)) ?? groups[0]!;
			this.setGroupVisible(group.id, true);
			this.activateGroup(group.id);
		}
		return true;
	}

	/** Hide the editor after its last tool closes, returning focus only if the close lost it. */
	public onDidCloseLastDocumentEditor(canHide: () => boolean, hide: (restoreFocus: boolean) => void): IDisposable {
		return this.onDidChangeEditors(event => {
			if (event.kind !== 'groupChanged' || event.event.kind !== 'editorClosed' || !canHide()) return;
			const groups = this.documentGroups;
			const closed = groups.find(group => group.id === event.groupId);
			if (!closed || groups.some(group => group.inputs.length > 0 && this.isGroupVisible(group.id))) return;
			const { activeElement, body } = closed.domNode.ownerDocument;
			hide(event.event.reason === 'close' && event.event.editor.isActive && activeElement === body);
		});
	}

	private owner(groupId: number): EditorPart {
		const part = [...this.hosts.values()].find(part => part.groups.some(group => group.id === groupId));
		if (!part) { throw new RangeError(`Editor group is not in a tool workspace: ${groupId}`); }
		return part;
	}

	private syncArea(): void {
		if (this.applying) { return; }
		const productTool = this.filesPart.isGroupVisible(this.pageGroupId) ? 'files'
			: this.artifactsPart.isGroupVisible(this.artifactsGroup.id) && this.artifactsGroup.inputs.length ? 'artifacts' : undefined;
		const productPage = productTool !== undefined;
		const tools: DesktopEditorTool[] = [];
		const standaloneDetails = !productPage && this.filesPart.standaloneDetails;
		for (const [tool, part] of this.hosts) {
			const visible = part.groups.some(group => group.inputs.length > 0 && part.isGroupVisible(group.id));
			if (productPage ? tool === productTool : visible || (tool === 'files' && standaloneDetails)) {
				tools.push(tool);
			}
		}
		// An empty Files group can present the add-tab actions as the whole editor area.
		const showingEmptyGroup = tools.length === 0
			&& this.filesPart.groups.some(group => group.id !== this.pageGroupId && this.filesPart.isGroupVisible(group.id));
		if (showingEmptyGroup) {
			tools.push('files');
		}
		const active = this.isWindowEditorPart(this.activePart) ? undefined : this.toolForGroup(this.activeGroup.id);
		const content = showingEmptyGroup ? 'empty' : standaloneDetails && tools.length === 1 ? 'details' : tools.length > 0 ? 'tools' : 'none';
		this.area.syncVisible(tools, active, productPage, content);
	}

	public toolForGroup(groupId: number): DesktopEditorTool {
		const host = this.owner(groupId);
		return [...this.hosts].find(([, part]) => part === host)![0];
	}

	public isGroupEmpty(id: number): boolean {
		for (const part of this.hosts.values()) {
			if (part.isGroupEmpty(id)) return true;
		}
		return false;
	}

	public override setGroupVisible(id: number, visible: boolean): void {
		super.setGroupVisible(id, visible);
		this.syncArea();
	}

	public override layout(dimension: IDimension): void { this.area.layout(dimension); }

	public override getEditorState() {
		return { ...super.getEditorState(), groups: this.groups.map(group => group.getEditorState()) };
	}

	private groupScope(part: EditorPart): IEditorGroupScope<IEditorGroupView> {
		return {
			groups: part === this.artifactsPart ? [this.artifactsGroup] : part.groups.filter(group => this.isWorkingSetGroup(group.id)),
			activeGroup: part.activeGroup,
			isGroupVisible: id => part.isGroupVisible(id),
			createGroup: () => part.createHiddenGroup(),
		};
	}

	public getEditorGroupScope(input: IResourceEditorInput): IEditorGroupScope<IEditorGroupView> | undefined {
		if (this.isWindowEditorPart(this.activePart)) return undefined;
		if ((input.capabilities ?? EditorInputCapabilities.None) & EditorInputCapabilities.Singleton) {
			const owner = this.findPartForInput(input);
			if (owner) return owner instanceof EditorPart && !this.isWindowEditorPart(owner) ? this.groupScope(owner) : undefined;
		}
		return this.groupScope(this.hosts.get(editorTool(input))!);
	}

	public override getWindowEditorReturnGroup(input: IResourceEditorInput): IEditorGroupView {
		const part = this.hosts.get(editorTool(input))!;
		return findDefaultGroup(this.groupScope(part), input);
	}

	public override revealReturnedEditors(group: IEditorGroupView): void {
		this.activateGroup(group.id);
		this.syncArea();
		this.revealed.fire();
	}

	public bindWindowEditorReturn(whenReady: () => Promise<void>): IDisposable {
		this.waitForWorkingSet = whenReady;
		return toDisposable(() => { this.waitForWorkingSet = () => Promise.resolve(); });
	}

	public override whenReadyForWindowEditorReturn(): Promise<void> { return this.waitForWorkingSet(); }

	public showEmptyGroup(groupId = findDefaultGroup(this.groupScope(this.filesPart)).id): void {
		this.setGroupVisible(groupId, true);
		this.activateGroup(groupId);
	}

	public resolveAddTabTarget(context: unknown): { readonly groupId: number; } | undefined {
		if (!isRecord(context) || typeof context.groupId !== 'number' || !Number.isSafeInteger(context.groupId)) return undefined;
		const group = this.mainWindowGroups.find(group => group.id === context.groupId && !this.isProductGroup(group.id));
		if (!group || !group.inputs.length || !this.inWorkingSet(group.id) || !this.isGroupVisible(group.id)) return undefined;
		return { groupId: group.id };
	}

	public resolveBrowserEditorTarget(): { readonly groupId: number; } {
		const group = findDefaultGroup(this.groupScope(this.hosts.get('browser')!));
		return { groupId: group.id };
	}

	public isWorkingSetGroup(groupId: number): boolean {
		return !this.isProductGroup(groupId) && this.inWorkingSet(groupId);
	}

	public override async openEditor(input: IResourceEditorInput, options: EditorOpenOptions = {}, target?: EditorOpenTarget): Promise<IEditorPane> {
		const targetGroupId = typeof target === 'object' ? target.groupId : undefined;
		const targetPart = targetGroupId !== undefined
			? this.parts.find(part => part.groups.some(group => group.id === targetGroupId))
			: this.activePart;
		if (targetPart && this.isWindowEditorPart(targetPart)) return super.openEditor(input, options, target);
		// Direct Part callers (including modal returns) use the same finder as EditorService.
		target = findGroup(this, input, target);
		if (typeof target === 'object' && !options.inactive) {
			const id = target.groupId;
			this.parts.find(part => part.groups.some(group => group.id === id))?.setGroupVisible(id, true);
		}
		const pane = await super.openEditor(input, options, target);
		this.syncArea();
		if (!options.inactive && !options.preserveFocus) {
			this.revealed.fire();
		}
		return pane;
	}

	public async moveModalEditorToMain(): Promise<void> {
		const source = this.activePart;
		const input = source.activeInput;
		if (!source.isModalEditorVisible || !input || this.isWindowEditorPart(source) || !(source instanceof EditorPart)) return;
		const host = this.hosts.get(editorTool(input));
		if (!host) return;
		const target = findDefaultGroup(this.groupScope(host), input);
		const moved = await source.moveModalEditorTo(target, () => {
			this.setGroupVisible(target.id, true);
			this.activateGroup(target.id);
			this.revealed.fire();
		});
		if (!moved) return;
		target.focus();
	}

	public async openActiveEditorInModal(): Promise<void> {
		const source = this.activePart;
		const input = source.activeInput;
		const pane = source.activePane;
		if (source.isModalEditorVisible || !input || !pane) return;
		if (!isEditorPaneWithSelection(pane) && input.resource.scheme !== 'ash-session-changes') return;
		const viewState = isEditorPaneWithViewState(pane) ? pane.saveViewState() : undefined;
		const selection = isEditorPaneWithSelection(pane) ? pane.getSelection() : undefined;
		const modal = await source.openEditor(input, { preferredEditorId: pane.id, ignoreError: true }, 'modalGroup');
		if (viewState !== undefined && isEditorPaneWithViewState(pane) && isEditorPaneWithViewState(modal)
			&& pane.viewStateTypeId === modal.viewStateTypeId) {
			modal.restoreViewState(viewState);
		} else if (selection && isEditorPaneWithSelection(modal)) {
			modal.restoreSelection(selection, TextEditorSelectionSource.PROGRAMMATIC);
		}
	}

	public async openFiles(target?: { readonly groupId: number; }): Promise<void> {
		const showDetails = !target || this.owner(target.groupId) === this.filesPart;
		await this.openEditor(new EmptyFileEditorInput(), { pinned: true }, target);
		if (showDetails) {
			this.filesPart.showDetails(SESSIONS_FILES_CONTAINER_ID);
			this.filesPart.auxiliaryBar.focus();
		}
	}

	public toggleFileEditors(): Promise<boolean> {
		return this.toggleToolEditors(input => editorTool(input) === 'files');
	}

	public getToolGroups(accepts: (input: IResourceEditorInput) => boolean): readonly IEditorGroupView[] {
		return this.mainWindowGroups.filter(group => !this.isProductGroup(group.id) && this.inWorkingSet(group.id)
			&& group.inputs.some(accepts));
	}

	public async toggleToolEditors(accepts: (input: IResourceEditorInput) => boolean): Promise<boolean> {
		const groups = this.getToolGroups(accepts);
		if (!groups.length) { return false; }
		const visible = (group: IEditorGroupView): boolean => this.isGroupVisible(group.id) && this.area.isToolVisible(this.toolForGroup(group.id));
		const group = groups.find(group => group === this.activeGroup && visible(group)) ?? groups.find(visible) ?? groups[0]!;
		const otherTab = group.inputs.find(input => !accepts(input));
		if (otherTab) {
			const toolSelected = visible(group) && group.activeInput !== undefined && accepts(group.activeInput);
			this.setGroupVisible(group.id, true);
			this.activateGroup(group.id);
			group.activateEditor(toolSelected ? otherTab : group.inputs.find(accepts)!);
			if (this.area.domNode.hidden) this.revealed.fire();
			else this.focus();
			return true;
		}
		const dedicated = groups.filter(group => group.inputs.every(accepts));
		const wasVisible = dedicated.some(visible);
		for (const group of dedicated) { this.setGroupVisible(group.id, !wasVisible); }
		if (!wasVisible) {
			this.activateGroup(groups[0]!.id);
			this.syncArea();
			if (this.area.domNode.hidden) this.revealed.fire();
			else this.focus();
		}
		return true;
	}

	public hideTool(groupId: number = this.activeGroup.id): void {
		const part = this.owner(groupId);
		const focused = part.domNode.ownerDocument.activeElement;
		const hadFocus = part.domNode.contains(focused) || part.groups.some(group => group.containsFocus(focused));
		for (const group of part.groups) {
			if (!this.isProductGroup(group.id) && (group.id === groupId || this.inWorkingSet(group.id))) { this.setGroupVisible(group.id, false); }
		}
		const next = this.groups.find(group => this.inWorkingSet(group.id) && this.isGroupVisible(group.id));
		if (hadFocus && next) {
			this.activateGroup(next.id);
			this.focus();
		}
	}

	public override saveWorkingSet(id: string, excludedGroups?: readonly number[]): DesktopEditorWorkingSet {
		const excluded = new Set([...(excludedGroups ?? []), this.pageGroupId, this.artifactsGroup.id]);
		const parts = {} as Record<DesktopEditorTool, { groups: readonly number[]; layout?: EditorWorkingSetLayout; }>;
		const groups: EditorGroupWorkingSet[] = [];
		for (const [tool, part] of this.hosts) {
			if (part.groups.every(group => excluded.has(group.id))) {
				parts[tool] = { groups: [] };
				continue;
			}
			const state = part.saveWorkingSet(id, [...excluded]);
			groups.push(...state.groups);
			parts[tool] = { groups: state.groups.map(group => group.id!), layout: state.layout };
		}
		const snapshot: DesktopEditorWorkingSet = {
			id, groups, activeGroupIndex: Math.max(0, groups.findIndex(group => group.id === this.activeGroup.id)),
			toolParts: {
				version: 2, layout: this.area.saveLayout(), positioned: this.area.positionedTools,
				manuallyArranged: this.area.hasManualArrangement, closedSlots: this.area.closedSlots,
				parts,
			},
		};
		return !excludedGroups && !this.documentGroupsVisible && this.coveredDocumentLayout
			? this.withWorkingSetLayout(snapshot, this.coveredDocumentLayout, this.coveredActiveGroup)
			: snapshot;
	}

	private readParts(saved: EditorWorkingSet): DesktopEditorWorkingSet['toolParts'] {
		const metadata = (saved as DesktopEditorWorkingSet).toolParts;
		if (metadata === undefined) { return undefined; }
		if (!isRecord(metadata) || (metadata.version !== 1 && metadata.version !== 2) || !isRecord(metadata.parts)) {
			throw new TypeError('Invalid tool editor working set');
		}
		const missing: readonly DesktopEditorTool[] = (['chat', 'search', 'artifacts'] as const).filter(tool => metadata.parts[tool] === undefined);
		const layout = missing.length ? this.area.addMissingToolsToLayout(metadata.layout, missing) : metadata.layout;
		this.area.validateLayout(layout);
		if (metadata.positioned !== undefined && (!Array.isArray(metadata.positioned) ||
			metadata.positioned.some(tool => !desktopEditorTools.includes(tool)) ||
			new Set(metadata.positioned).size !== metadata.positioned.length)) { throw new TypeError('Invalid positioned tools'); }
		if (metadata.manuallyArranged !== undefined && typeof metadata.manuallyArranged !== 'boolean') { throw new TypeError('Invalid manual tool arrangement'); }
		if (metadata.closedSlots !== undefined && (!isRecord(metadata.closedSlots) || Object.entries(metadata.closedSlots).some(([tool, slot]) =>
			!desktopEditorTools.includes(tool as DesktopEditorTool) || !isRecord(slot) ||
			!Array.isArray(slot.anchors) || !slot.anchors.length || new Set(slot.anchors).size !== slot.anchors.length ||
			slot.anchors.some(anchor => anchor === tool || !desktopEditorTools.includes(anchor)) ||
			!Array.isArray(slot.opposite) || slot.opposite.some(anchor => anchor === tool || !desktopEditorTools.includes(anchor)) ||
			(slot.orientation !== 0 && slot.orientation !== 1) || typeof slot.after !== 'boolean' ||
			typeof slot.ratio !== 'number' || !Number.isFinite(slot.ratio) || slot.ratio < 0.001 || slot.ratio > 1000))) {
			throw new TypeError('Invalid closed tool slot');
		}
		const unassigned = new Set(saved.groups.map(group => group.id));
		for (const tool of desktopEditorTools) {
			const state = missing.includes(tool) ? { groups: [] } : metadata.parts[tool];
			if (tool === 'artifacts' && state?.groups?.length) throw new TypeError('Product editors cannot belong to a Code working set');
			if (!isRecord(state) || !Array.isArray(state.groups)) { throw new TypeError(`Invalid tool editor membership for '${tool}'`); }
			for (const id of state.groups) {
				if (!Number.isSafeInteger(id) || !unassigned.delete(id)) { throw new TypeError(`Invalid tool editor group identity for '${tool}'`); }
			}
			if (state.layout !== undefined) {
				try {
					parseEditorWorkingSetLayout(state.layout, new Set(state.groups));
				} catch (error) {
					throw new TypeError(`Invalid editor grid for tool '${tool}': ${String(error)}`, { cause: error });
				}
			}
		}
		if (unassigned.size) { throw new TypeError('Unassigned tool editor group'); }
		return missing.length ? {
			...metadata, layout, parts: {
				...metadata.parts,
				...Object.fromEntries(missing.map(tool => [tool, { groups: [] }])),
			}
		} : metadata;
	}

	/** Fold the former Changes Part into the Files group before restoring live editors. */
	private migrateChangesWorkingSet(saved: EditorWorkingSet): DesktopEditorWorkingSet {
		const metadata = (saved as DesktopEditorWorkingSet).toolParts;
		if (!metadata || !isRecord(metadata.parts) || !('changes' in metadata.parts)) return saved;
		const { changes, ...parts } = metadata.parts;
		if (metadata.version !== 1 || !isRecord(changes) || !Array.isArray(changes.groups) || !Array.isArray(parts.files?.groups)) {
			throw new TypeError('Invalid legacy Files and Changes membership');
		}
		const filesIds = new Set(parts.files.groups);
		const sourceIds = [...parts.files.groups, ...changes.groups];
		const sourceGroups = saved.groups.filter(group => sourceIds.includes(group.id));
		if (sourceGroups.length !== sourceIds.length || sourceIds.some(id => !Number.isSafeInteger(id))) {
			throw new TypeError('Invalid legacy Files and Changes group identity');
		}
		if (parts.files.layout !== undefined) parseEditorWorkingSetLayout(parts.files.layout, filesIds);
		if (changes.layout !== undefined) parseEditorWorkingSetLayout(changes.layout, new Set(changes.groups));
		const missing = (['chat', 'search', 'artifacts'] as const).filter(tool => parts[tool] === undefined);
		const geometry = this.area.migrateChangesLayout(metadata.layout, missing);
		const active = saved.groups[saved.activeGroupIndex];
		const selected = sourceGroups.includes(active!) ? active : sourceGroups.find(group => filesIds.has(group.id!)) ?? sourceGroups[0];
		let groups = saved.groups;
		let activeGroupIndex = saved.activeGroupIndex;
		if (selected) {
			const filesTab = { input: { typeId: EmptyFileEditorInput.ID, value: {} }, preview: false } as const;
			const editors = sourceGroups.flatMap(group => group.editors.length || !filesIds.has(group.id!) || !geometry.filesVisible ? group.editors : [filesTab]);
			const activeEntry = selected.editors[selected.activeEditorIndex];
			const combined = { ...selected, editors, activeEditorIndex: editors.length ? Math.max(0, activeEntry ? editors.indexOf(activeEntry) : editors.indexOf(filesTab)) : -1 };
			groups = saved.groups.flatMap(group => group === selected ? [combined] : sourceGroups.includes(group) ? [] : [group]);
			activeGroupIndex = Math.max(0, groups.indexOf(sourceGroups.includes(active!) ? combined : active!));
		}
		const mergeTool = (tool: DesktopEditorTool | 'changes'): DesktopEditorTool => tool === 'changes' ? 'files' : tool;
		const positioned = metadata.positioned && [...new Set(metadata.positioned.map(mergeTool))];
		const slots = metadata.closedSlots as (typeof metadata.closedSlots & { changes?: ToolSlot; });
		const closedSlots = slots && Object.fromEntries(Object.entries(slots).flatMap(([key, slot]) => {
			if (key === 'changes' && slots.files) return [];
			const tool = mergeTool(key as DesktopEditorTool | 'changes');
			const anchors = [...new Set(slot.anchors.map(mergeTool))].filter(anchor => anchor !== tool);
			const opposite = [...new Set(slot.opposite.map(mergeTool))].filter(anchor => anchor !== tool);
			return anchors.length ? [[tool, { ...slot, anchors, opposite }]] : [];
		}));
		const visible = geometry.filesVisible || geometry.changesVisible;
		return {
			...saved, groups, activeGroupIndex, layout: undefined,
			toolParts: {
				...metadata, layout: geometry.layout, positioned, closedSlots,
				parts: {
					...parts, files: {
						groups: selected ? [selected.id!] : [],
						layout: selected && { type: 'leaf', data: { groupId: selected.id! }, visible, size: selected.size, priority: 0 },
					}
				},
			},
		};
	}

	/** Repair Files membership for Search tabs even if the saved layout already has a Search tool. */
	public migrateWorkingSet(saved: EditorWorkingSet): DesktopEditorWorkingSet {
		saved = this.migrateChangesWorkingSet(saved);
		const toolParts = this.readParts(saved);
		// Version 2 retains the placement explicitly chosen in a launcher tab.
		if (!toolParts || toolParts.version === 2) return saved;
		const files = toolParts.parts.files;
		const search = toolParts.parts.search;
		const existingSearchIndex = saved.groups.findIndex(group => group.id !== undefined && search.groups.includes(group.id));
		const existingSearch = saved.groups[existingSearchIndex];
		const movedEditors: EditorGroupWorkingSet['editors'][number][] = [];
		let movedActiveIndex: number | undefined;
		let revealMovedSearch = false;
		const searchGroupIds = new Map<number, number>();
		const searchGroups: EditorGroupWorkingSet[] = [];
		let nextId = Math.max(0, ...saved.groups.map(group => group.id ?? 0));
		let activeGroupIndex = saved.activeGroupIndex;
		const groups = saved.groups.map((group, index) => {
			if (group.id === undefined || !files.groups.includes(group.id)) return group;
			const searchEditors = group.editors.filter(entry => serializedTool(entry) === 'search');
			if (!searchEditors.length) return group;
			const editors = group.editors.filter(entry => !searchEditors.includes(entry));
			const active = group.editors[group.activeEditorIndex];
			const activeSearch = active ? searchEditors.indexOf(active) : -1;
			if (existingSearch) {
				if (index === saved.activeGroupIndex && activeSearch >= 0) {
					activeGroupIndex = existingSearchIndex;
					movedActiveIndex = existingSearch.editors.length + movedEditors.length + activeSearch;
					const sourceLayout = files.layout && projectLayout(files.layout, new Set([group.id]));
					revealMovedSearch = !sourceLayout || hasVisibleGroup(sourceLayout);
				}
				movedEditors.push(...searchEditors);
			} else {
				const searchId = ++nextId;
				if (!Number.isSafeInteger(searchId)) throw new TypeError('Invalid migrated Search group ID');
				searchGroupIds.set(group.id, searchId);
				if (index === saved.activeGroupIndex && activeSearch >= 0) activeGroupIndex = saved.groups.length + searchGroups.length;
				searchGroups.push({ ...group, id: searchId, editors: searchEditors, activeEditorIndex: Math.max(0, activeSearch) });
			}
			return { ...group, editors, activeEditorIndex: editors.length ? Math.max(0, active ? editors.indexOf(active) : -1) : -1 };
		});
		if (existingSearch && movedEditors.length) {
			groups[existingSearchIndex] = {
				...existingSearch,
				editors: [...existingSearch.editors, ...movedEditors],
				activeEditorIndex: movedActiveIndex ?? Math.max(0, existingSearch.activeEditorIndex),
			};
			// A selected Search tab moved out of a visible Files group must stay visible.
			const layout = revealMovedSearch && search.layout && !hasVisibleGroup(search.layout) ? undefined : search.layout;
			return { ...saved, groups, activeGroupIndex, toolParts: { ...toolParts, parts: { ...toolParts.parts, search: { ...search, layout } } } };
		}
		if (!searchGroups.length) return saved;
		return {
			...saved,
			layout: undefined,
			groups: [...groups, ...searchGroups],
			activeGroupIndex,
			toolParts: {
				...toolParts,
				parts: {
					...toolParts.parts,
					search: {
						groups: [...searchGroupIds.values()],
						layout: files.layout && projectLayout(files.layout, new Set(searchGroupIds.keys()), searchGroupIds),
					},
				},
			},
		};
	}

	/** An unused tool already has the single empty group a new draft would create. */
	private reuseEmptyGroup(part: EditorPart, groups: readonly EditorGroupWorkingSet[], options: ApplyEditorWorkingSetOptions): boolean {
		if (!options.preserveFocus || options.startup || options.allocateNewGroupIds || options.preserveGroups?.length) return false;
		if (part.isModalEditorVisible || part.hasMaximizedGroup()) return false;
		if (groups.length > 1 || groups[0]?.editors.length || groups[0]?.locked) return false;

		const [group, extra] = part.groups.filter(group => group.id !== this.pageGroupId);
		// isGroupEmpty also excludes pending opens that still belong to the outgoing session.
		if (!group || extra || group.isLocked || !part.isGroupEmpty(group.id)) return false;
		part.activateGroup(group.id);
		part.setGroupVisible(group.id, false);
		return true;
	}

	public override async applyWorkingSet(saved: EditorWorkingSetTarget, options: ApplyEditorWorkingSetOptions = {}): Promise<void> {
		if (saved !== 'empty') saved = this.migrateWorkingSet(parseEditorWorkingSet(saved, Math.max(...this.groups.map(group => group.id))));
		const metadata = saved === 'empty' ? undefined : this.readParts(saved);
		let activeId: number | undefined;
		const activeGroup = saved === 'empty' ? undefined : saved.groups[saved.activeGroupIndex];
		const activeEntry = activeGroup?.editors[activeGroup.activeEditorIndex];
		const activeTool = activeEntry ? serializedTool(activeEntry) : 'files';
		let restoringTool: DesktopEditorTool | undefined;
		this.applying = true;
		try {
			for (const [tool, part] of this.hosts) {
				if (tool === 'artifacts') continue;
				restoringTool = tool;
				let groups: readonly EditorGroupWorkingSet[] = [];
				let layout: EditorWorkingSetLayout | undefined;
				if (saved !== 'empty') {
					groups = metadata ? saved.groups.filter(group => metadata.parts[tool].groups.includes(group.id!))
						: saved.groups.flatMap(group => {
							const editors = group.editors.filter(entry => serializedTool(entry) === tool);
							if (!editors.length && (group.editors.length || tool !== 'files')) { return []; }
							const active = group.editors[group.activeEditorIndex];
							return [{ ...group, editors, activeEditorIndex: editors.length ? Math.max(0, editors.indexOf(active!)) : -1 }];
						});
					layout = metadata ? metadata.parts[tool].layout : saved.layout && projectLayout(saved.layout, new Set(groups.map(group => group.id!)));
				}
				const activeIndex = groups.findIndex(group => group.id === activeGroup?.id);
				if (!this.reuseEmptyGroup(part, groups, options)) {
					const previous = new Set(part.groups.map(group => group.id));
					const preserved = new Set(options.preserveGroups);
					preserved.add(this.pageGroupId);
					await part.applyWorkingSet(saved !== 'empty' && groups.length ? {
						id: saved.id, groups, layout, activeGroupIndex: Math.max(0, activeIndex),
					} : 'empty', {
						...options, allocateNewGroupIds: true,
						preserveGroups: [...preserved].filter(id => previous.has(id)),
					});
					const created = part.groups.filter(group => !previous.has(group.id));
					for (const group of created) if (!group.inputs.length) part.setGroupVisible(group.id, false);
				}
				if (activeIndex >= 0 && (metadata || tool === activeTool || activeId === undefined)) activeId = part.activeGroup.id;
			}
			restoringTool = undefined;
			const layout = metadata?.layout ?? (saved === 'empty' ? undefined : legacyToolLayout(saved));
			if (layout) {
				this.area.restoreLayout(layout, metadata ? metadata.positioned : desktopEditorTools, metadata ? metadata.manuallyArranged : true, metadata?.closedSlots);
			}
			if (activeId !== undefined) this.activateGroup(activeId);
			if (!this.documentGroupsVisible) {
				this.coveredActiveGroup = this.activeGroup.id;
				this.coveredDocumentLayout = this.saveWorkingSet('covered-entry', []);
				for (const group of this.documentGroups) this.setGroupVisible(group.id, false);
			}
		} catch (error) {
			if (!restoringTool || isCancellationError(error)) { throw error; }
			throw new Error(`Could not restore editor groups for tool '${restoringTool}': ${String(error)}`, { cause: error });
		} finally {
			this.applying = false;
			this.syncArea();
		}
	}

	public restoreWorkingSetLayout(saved: EditorWorkingSet, groupIds: ReadonlyMap<number, number>): void {
		const metadata = this.readParts(saved);
		if (!metadata) {
			if (saved.layout) { this.restoreLayout(saved.layout, groupIds); }
			return;
		}
		this.applying = true;
		try {
			for (const [tool, part] of this.hosts) {
				const layout = metadata.parts[tool].layout;
				if (layout) { restorePartLayout(part, layout, groupIds); }
			}
			this.area.restoreLayout(metadata.layout, metadata.positioned, metadata.manuallyArranged, metadata.closedSlots);
		} finally {
			this.applying = false;
			this.syncArea();
		}
	}

	public withWorkingSetLayout(saved: EditorWorkingSet, geometry: EditorWorkingSet, activeId: number | undefined): DesktopEditorWorkingSet {
		const current = saved as DesktopEditorWorkingSet;
		const previous = this.readParts(geometry);
		const index = saved.groups.findIndex(group => group.id === activeId);
		const activeGroupIndex = index < 0 ? saved.activeGroupIndex : index;
		if (!current.toolParts || !previous) { return { ...saved, layout: geometry.layout ?? saved.layout, activeGroupIndex }; }
		const parts = Object.fromEntries(desktopEditorTools.map(tool => {
			const state = current.toolParts!.parts[tool];
			const layout = previous.parts[tool].layout;
			return [tool, layout ? { ...state, layout: projectLayout(layout, new Set(state.groups)) } : state];
		})) as NonNullable<DesktopEditorWorkingSet['toolParts']>['parts'];
		return { ...saved, activeGroupIndex, toolParts: { ...previous, parts } };
	}

	private restoreLayout(layout: EditorWorkingSetLayout, groupIds: ReadonlyMap<number, number>): void {
		for (const part of this.hosts.values()) { restorePartLayout(part, layout, groupIds); }
		const originalIds = new Map([...groupIds].map(([saved, current]) => [current, saved]));
		const groups = this.saveWorkingSet('legacy-tool-layout', []).groups.flatMap(group => {
			const id = originalIds.get(group.id!);
			return id === undefined ? [] : [{ ...group, id }];
		});
		const tools = legacyToolLayout({ id: 'legacy-tool-layout', groups, activeGroupIndex: 0, layout });
		if (tools) { this.area.restoreLayout(tools, desktopEditorTools, true); }
		this.syncArea();
	}
}
