import { extUri } from '../../../base/common/resources.js';
import { IStorageService } from '../../../platform/storage/common/storage.js';
import { IThemeService } from '../../../platform/theme/common/themeService.js';
import { IUriIdentityService } from '../../../platform/uriIdentity/common/uriIdentity.js';
import { IInstantiationService } from '../../../platform/instantiation/common/instantiation.js';
import { EditorPart as WorkbenchEditorPart, type IEditorPartOptions } from '../../../workbench/browser/parts/editor/editorPart.js';
import { EDITOR_PART_MINIMUM_WIDTH } from '../../../workbench/browser/parts/sessions/editorPartSizing.js';
import type { IResourceEditorInput } from '../../../workbench/common/editor.js';
import { EditorGroupView } from '../../../workbench/browser/parts/editor/editorGroupView.js';
import type { EditorTabDropEvent } from '../../../workbench/browser/parts/editor/editorTabDragAndDrop.js';
import { editorTool } from './editorTool.js';
import { SessionsEditorToolContext, type DesktopEditorTool } from '../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import type { IEditorGroupView } from '../../../workbench/browser/parts/editor/editor.js';
import { parseEditorWorkingSet, type EditorWorkingSetTarget, type ApplyEditorWorkingSetOptions, type EditorWorkingSet } from '../../../workbench/services/editor/common/editorWorkingSet.js';
import { isArtifactEditorInput } from '../../common/artifactEditors.js';
import { GroupDirection } from '../../../workbench/services/editor/common/editorGroupsService.js';
import { isConversationWorkingSet } from '../../services/editorWorkingSet/common/sessionEditorWorkingSetService.js';
import type { IContextKey } from '../../../platform/contextkey/common/contextkey.js';
import { planEditorTransfer } from '../agentWindowEditorLayout.js';

/** The initial group and user-created splits have the same capabilities. */
export class MainEditorPart extends WorkbenchEditorPart {
	private inactiveDocuments = new WeakSet<IResourceEditorInput>();
	private artifactTabs?: ReadonlySet<string>;
	private readonly pages = new WeakSet<IResourceEditorInput>();
	private readonly lastDocument = new WeakMap<IEditorGroupView, IResourceEditorInput>();
	private readonly toolKeys = new WeakMap<IEditorGroupView, IContextKey<DesktopEditorTool>>();
	private covered: { readonly active: IEditorGroupView; readonly visible: ReadonlySet<IEditorGroupView>; readonly state: EditorWorkingSet; } | undefined;

	constructor(
		container: HTMLElement,
		options: IEditorPartOptions,
		@IInstantiationService instantiation: IInstantiationService,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
		@IUriIdentityService uriIdentity: IUriIdentityService,
	) {
		super(container, options, instantiation, themeService, storageService, uriIdentity);
		this.domNode.classList.add('ash-desktop-editor', 'ash-sessions-tool-editor');
		this._register(this.onDidChangeEditors(event => {
			if (event.kind === 'groupChanged' && event.event.kind === 'activeEditorChanged') {
				const group = this.groups.find(item => item.id === event.groupId);
				if (group) this.updateTool(group);
			}
			if (event.kind === 'groupAdded') {
				const group = this.groups.find(item => item.id === event.group.id);
				if (group) this.configureGroup(group);
			}
		}));
		this.configureGroup(this.activeGroup);
	}

	protected override createGroupContainer(group: EditorGroupView): HTMLElement {
		const container = group.domNode.ownerDocument.createElement('div');
		container.className = 'ash-tool-editor-workspace';
		return container;
	}

	private configureGroup(group: IEditorGroupView): void {
		if (!(group instanceof EditorGroupView)) return;
		const key = group.scopedContextKeyService?.createKey<DesktopEditorTool>(SessionsEditorToolContext.key, 'files');
		if (key) this.toolKeys.set(group, key);
		this.updateTool(group);
		group.setEditorFilter(input => this.isDocument(input));
	}

	private updateTool(group: IEditorGroupView): void {
		const input = group.activeInput;
		if (input && !this.isPage(input)) {
			this.inactiveDocuments.delete(input);
			this.lastDocument.set(group, input);
		}
		const tool = input ? editorTool(input) : 'files';
		this.toolKeys.get(group)?.set(tool);
		const host = group.domNode.parentElement;
		if (host && input) host.dataset.editorTool = tool;
		else if (host) delete host.dataset.editorTool;
	}

	public retainPage(input: IResourceEditorInput): void { this.pages.add(input); }
	public isPage(input: IResourceEditorInput): boolean { return this.pages.has(input) || isArtifactEditorInput(input); }
	private isVisiblePage(input: IResourceEditorInput): boolean {
		return this.isPage(input) && (!this.artifactTabs || !isArtifactEditorInput(input) || this.artifactTabs.has(extUri.getComparisonKey(input.resource)));
	}

	/** Keep live panes, including unsaved tabs, behind the selected artifact working set. */
	public setArtifactTabs(tabs: ReadonlySet<string>): void {
		this.artifactTabs = tabs;
		if (this.covered && this.activeGroup instanceof EditorGroupView) {
			this.activeGroup.setEditorFilter(input => this.isVisiblePage(input));
		}
	}

	public isDocument(input: IResourceEditorInput): boolean { return !this.isPage(input) && !this.inactiveDocuments.has(input); }
	public get hasProductPage(): boolean { return !!this.covered; }
	public get hasContent(): boolean { return this.groups.some(group => this.isGroupVisible(group.id)); }
	/** Projection follows the visible grid, even while a wider layout is saved for restoration. */
	public get currentGridLayout() {
		return { layout: super.serializeLayout(), bounds: this.contentDomNode.getBoundingClientRect() };
	}

	protected override dropEditor(event: EditorTabDropEvent): void {
		// An edge move of every tab is a grid move. Retain the group, its sash
		// allocation and pane identities instead of creating a transient column.
		const source = event.source;
		if (source && event.splitDirection !== undefined && !event.wholeGroup && this.getGroup(source.id) === source) {
			if (planEditorTransfer(source.inputs, event.inputs ?? [event.input], !!event.copy).moveGroup) {
				super.dropEditor({ ...event, wholeGroup: true });
				return;
			}
		}
		super.dropEditor(event);
	}

	public get topGroups(): readonly IEditorGroupView[] {
		return this.groups.filter(group => this.isGroupVisible(group.id) && !this.findGroup({ direction: GroupDirection.UP }, group));
	}
	public isToolVisible(tool: DesktopEditorTool): boolean {
		return this.groups.some(group => this.isGroupVisible(group.id) && group.activeInput && editorTool(group.activeInput) === tool);
	}
	public focusCurrentTool(): void { this.activeGroup.focus(); }

	/** A page temporarily occupies the available space without changing the user's Code split. */
	public setPageVisible(visible: boolean): void {
		const covered = this.covered;
		if (visible === !!covered) return;
		if (visible) {
			this.covered = {
				active: this.activeGroup,
				visible: new Set(this.groups.filter(group => this.isGroupVisible(group.id))),
				state: this.saveDocuments('covered'),
			};
			const existing = this.groups.find(group => group.inputs.some(input => this.isPage(input)));
			if (existing) this.activateGroup(existing.id);
		} else {
			this.covered = undefined;
		}
		this.domNode.classList.toggle('ash-product-page-host', visible);
		this.domNode.classList.toggle('has-product-page', visible);
		for (const group of this.groups) {
			if (group instanceof EditorGroupView && (!visible || group === this.activeGroup)) {
				group.setEditorFilter(input => visible ? this.isVisiblePage(input) : this.isDocument(input), visible ? undefined : this.lastDocument.get(group));
			}
			this.setGroupVisible(group.id, visible ? group === this.activeGroup : !!covered?.visible.has(group));
		}
		if (covered && this.groups.includes(covered.active)) {
			this.activateGroup(covered.active.id);
			if (this.groups.length > 1 && covered.state.layout) {
				this.restoreLayout(covered.state.layout, new Map(this.groups.map(group => [group.id, group.id])));
			}
		}
	}

	public override setVisible(visible: boolean): void {
		super.setVisible(visible);
		this.setEditorContentVisible(visible);
	}

	public override get minimumWidth(): number { return Math.max(EDITOR_PART_MINIMUM_WIDTH, super.minimumWidth); }
	public override get minimumHeight(): number { return Math.max(120, super.minimumHeight); }

	public saveDocuments(id: string, excluded: readonly number[] = []): EditorWorkingSet {
		if (this.covered && !excluded.length) return { ...this.covered.state, id };
		const dormant = this.groups.filter(group => group !== this.activeGroup && !this.isGroupVisible(group.id)
			&& group.inputs.length && group.inputs.every(input => !this.isDocument(input)));
		const state = super.saveWorkingSet(id, [...excluded, ...dormant.map(group => group.id)]);
		const groups = state.groups.map(saved => {
			const group = this.groups.find(group => group.id === saved.id)!;
			const inputs = group.inputs;
			const editors = saved.editors.filter((_, index) => this.isDocument(inputs[index]!));
			const selected = this.lastDocument.get(group);
			const active = selected && saved.editors[inputs.indexOf(selected)];
			return { ...saved, editors, activeEditorIndex: editors.length ? Math.max(0, active ? editors.indexOf(active) : 0) : -1 };
		});
		return { ...state, groups };
	}

	public override async applyWorkingSet(saved: EditorWorkingSetTarget, options: ApplyEditorWorkingSetOptions = {}): Promise<void> {
		const state = saved === 'empty' ? undefined : parseEditorWorkingSet(saved, Math.max(...this.groups.map(group => group.id)));
		const selected = state?.groups[state.activeGroupIndex];
		const active = selected?.editors[selected.activeEditorIndex];
		// Legacy tool grids included an empty placeholder for every unopened tool.
		let target: EditorWorkingSetTarget = state ?? 'empty';
		if (state && (isConversationWorkingSet(state.id) || 'toolParts' in state)) {
			const groups = state.groups.filter(group => group.editors.length);
			if (isConversationWorkingSet(state.id) || !groups.length) {
				const tabs = groups.flatMap(item => item.editors);
				const preview = active?.preview ? active : tabs.find(tab => tab.preview);
				const editors = tabs.map(tab => tab.preview && tab !== preview ? { ...tab, preview: false } : tab);
				target = editors.length ? {
					id: state.id, activeGroupIndex: 0, groups: [{
						id: this.activeGroup.id, size: 1, editors, activeEditorIndex: Math.max(0, active ? tabs.indexOf(active) : 0),
					}]
				} : 'empty';
			} else {
				target = { id: state.id, groups: groups.map(group => ({ ...group, size: 1 / groups.length })), activeGroupIndex: Math.max(0, groups.indexOf(selected!)) };
			}
		}
		if (this.covered) this.setPageVisible(false);
		const inactive = await this.restoreEditors(target, { ...options, allocateNewGroupIds: true }, input => this.isPage(input));
		this.inactiveDocuments = new WeakSet(inactive);
		if (this.isDisposed) return;
		for (const group of this.groups) {
			if (group instanceof EditorGroupView) group.setEditorFilter(input => this.isDocument(input));
			if (group.inputs.length && !group.activeInput) this.setGroupVisible(group.id, false);
			else if (this.groups.length === 1 || !state?.layout) this.setGroupVisible(group.id, this.groups.length > 1 || !!group.activeInput);
		}
	}
}
