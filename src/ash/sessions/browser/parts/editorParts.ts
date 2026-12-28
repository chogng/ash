import { editorTool } from './editorTool.js';
import '../../../workbench/contrib/modernUI/browser/media/tabs.css';
import './media/editorPart.css';
import { isEditorPaneWithSelection } from '../../../workbench/common/editor.js';
import { isEditorPaneWithViewState } from '../../../workbench/browser/parts/editor/editorWithViewState.js';
import { DockedEditorInput } from '../../../workbench/browser/parts/editor/dockedEditorInput.js';
import { TextEditorSelectionSource } from '../../../platform/editor/common/editor.js';
import { onUnexpectedError } from '../../../base/common/errors.js';
import { EditorCloseEmptyGroupsConfiguration } from '../../../workbench/services/editor/common/editorConfiguration.js';
import { Emitter } from '../../../base/common/event.js';
import { DisposableStore, toDisposable, type IDisposable } from '../../../base/common/lifecycle.js';
import { isRecord } from '../../../base/common/types.js';
import { EditorParts as WorkbenchEditorParts } from '../../../workbench/browser/parts/editor/editorParts.js';
import { IEditorPart, EditorPart, type IEditorPartOptions } from '../../../workbench/browser/parts/editor/editorPart.js';
import type { IEditorGroupView } from '../../../workbench/browser/parts/editor/editor.js';
import type { IResourceEditorInput, IEditorPane } from '../../../workbench/common/editor.js';
import { findGroup, type IEditorGroupScope } from '../../../workbench/services/editor/common/editorGroupFinder.js';
import type { EditorOpenOptions, EditorOpenTarget } from '../../../workbench/services/editor/common/editorService.js';
import { type ApplyEditorWorkingSetOptions, type EditorWorkingSet, type EditorWorkingSetTarget } from '../../../workbench/services/editor/common/editorWorkingSet.js';
import { WorkbenchEditorToolsAvailable } from '../../../workbench/common/contextkeys.js';
import { EmptyFileEditorInput } from '../../../workbench/contrib/sessions/browser/emptyFileEditorInput.js';
import { IInstantiationService } from '../../../platform/instantiation/common/instantiation.js';
import { IConfigurationService } from '../../../platform/configuration/common/configuration.js';
import { IStorageService } from '../../../platform/storage/common/storage.js';
import { IAccessibilityService } from '../../../platform/accessibility/common/accessibility.js';
import { IContextKeyService } from '../../../platform/contextkey/browser/contextKeyService.js';
import { IAuxiliaryWindowService } from '../../../workbench/services/auxiliaryWindow/browser/auxiliaryWindowService.js';
import { DesktopMainEditorPart } from './desktopEditorPart.js';

/** The main Grid starts with one group. New splits are owned by the workbench. */
export class EditorParts extends WorkbenchEditorParts {
	private readonly revealed = this._register(new Emitter<void>());
	public readonly onDidRevealActiveEditor = this.revealed.event;
	private inWorkingSet: (id: number) => boolean = () => true;
	private waitForWorkingSet = () => Promise.resolve();
	declare readonly mainPart: DesktopMainEditorPart;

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
		using pending = new DisposableStore();
		const resources = pending.add(new DisposableStore());
		const scope = services.createChild(undefined, resources);
		const main = resources.add(scope.createInstance(DesktopMainEditorPart, container, {
			...options, floatingBorder: false, contextKeyService: contextKeys,
			preserveSplitWeights: true, supportsGroupSplitting: WorkbenchEditorToolsAvailable,
		} satisfies IEditorPartOptions));
		main.setGroupVisible(main.activeGroup.id, false);
		scope.registerInstance(IEditorPart, main);
		super(main, windows, undefined, accessibility, storage, services, configuration);
		pending.delete(resources);
		this._register(resources);
		this._register(this.onDidChangeEditors(event => {
			if (event.kind !== 'groupChanged' || event.event.kind !== 'editorClosed' || main.hasProductPage
				|| (event.event.reason !== 'close' && event.event.reason !== 'move') || main.isPage(event.event.editor.input)) return;
			const group = main.groups.find(candidate => candidate.id === event.groupId);
			if (!group || group.inputs.some(input => main.isDocument(input))) return;
			if (main.groups.length === 1) {
				main.setGroupVisible(group.id, false);
			} else if (group.inputs.length && configuration.getValue<boolean>(EditorCloseEmptyGroupsConfiguration) !== false) {
				// Retained tabs must not leave an empty split when its last document closes.
				const target = main.groups.find(candidate => candidate !== group && main.isGroupVisible(candidate.id));
				if (target) void this.moveRetainedTabs(group, target).catch(onUnexpectedError);
			}
		}));
	}

	private async moveRetainedTabs(source: IEditorGroupView, target: IEditorGroupView): Promise<void> {
		for (const input of source.inputs) {
			if (this.isDisposed || this.mainPart.hasProductPage || this.mainPart.isDocument(input)) return;
			await source.moveEditorTo(input, target, target.inputs.length);
		}
	}

	public get mainWindowGroups(): readonly IEditorGroupView[] { return this.mainPart.groups; }
	public get documentGroups(): readonly IEditorGroupView[] { return this.mainWindowGroups.filter(group => this.inWorkingSet(group.id)); }
	public get documentInputs(): readonly IResourceEditorInput[] {
		return this.documentGroups.flatMap(group => group.inputs.filter(input => this.mainPart.isDocument(input)));
	}
	public get hasDocumentEditors(): boolean { return this.documentInputs.some(input => !(input instanceof DockedEditorInput)); }

	public async openCoveringPage(input: IResourceEditorInput, restoreTitle: () => boolean): Promise<{ readonly pane: IEditorPane; close(): Promise<void>; }> {
		const part = this.mainPart;
		const covered = part.hasProductPage;
		part.retainPage(input);
		part.setPageVisible(true);
		const group = part.activeGroup;
		const previousInput = covered ? group.activeInput : undefined;
		const close = async (): Promise<void> => {
			if (this.isDisposed) return;
			if (group.getEditorPane(input)) await group.closeEditor(input, { skipConfirmation: true, reason: 'reset' });
			if (this.isDisposed) return;
			if (!covered) part.setPageVisible(false);
			if (previousInput && group.getEditorPane(previousInput) && group.activeInput !== previousInput) {
				group.activateEditor(previousInput);
			}
			group.setTitleVisible(restoreTitle());
		};
		try {
			const pane = await this.openEditor(input, { pinned: true, preserveFocus: true }, { groupId: group.id });
			group.setTitleVisible(false);
			return { pane, close };
		} catch (error) {
			await close();
			throw error;
		}
	}

	public get activeDocumentGroup(): IEditorGroupView {
		return this.groupScope().activeGroup;
	}

	public mergeWorkingSets(first: EditorWorkingSet, second: EditorWorkingSet): EditorWorkingSet {
		const all = [...first.groups, ...second.groups];
		return { id: first.id, activeGroupIndex: first.activeGroupIndex, groups: all.map((group, i) => ({ ...group, id: i + 1, size: 1 / all.length })) };
	}

	public get sidePaneGroup(): IEditorGroupView | undefined {
		if (this.mainPart.hasProductPage) return undefined;
		const visible = this.documentGroups.filter(group => group.activeInput && this.mainPart.isGroupVisible(group.id));
		return visible.includes(this.activeGroup) ? this.activeGroup : visible[0];
	}

	public get titlebarTabsGroup(): IEditorGroupView | undefined { return this.mainPart.topGroup; }

	public get filesDetailsOpen(): boolean { return this.mainPart.detailsOpen; }
	public get filesDetailsVisible(): boolean { return this.mainPart.detailsVisible; }
	public get fileEditorsVisible(): boolean {
		return this.mainPart.fileGroups.some(group => group.inputs.length > 0 && this.mainPart.isGroupVisible(group.id));
	}

	public setGroupScope(contains: (id: number) => boolean, supportsFilesDetails: () => boolean = () => true): IDisposable {
		this.inWorkingSet = contains;
		const files = this.mainPart.setGroupScope(contains, supportsFilesDetails);
		return toDisposable(() => {
			this.inWorkingSet = () => true;
			files.dispose();
		});
	}

	public setDocumentGroupsVisible(visible: boolean): void { this.mainPart.setPageVisible(!visible); }

	public activateDocumentGroup(): void {
		const groups = this.documentGroups;
		if (groups[0] && !groups.includes(this.activeGroup)) this.activateGroup(groups[0].id);
	}

	public focusDocuments(): void {
		if (this.filesDetailsVisible && !this.mainPart.isEditorVisible) this.mainPart.auxiliaryBar.focus();
		else this.focus();
	}

	public showDocumentEditors(): boolean {
		const groups = this.documentGroups;
		if (!groups.some(group => group.inputs.some(input => this.mainPart.isDocument(input)))) {
			this.showEmptyGroup();
			return false;
		}
		if (this.filesDetailsOpen) this.mainPart.setEditorVisible(true);
		if (!groups.includes(this.activeGroup) || !this.isGroupVisible(this.activeGroup.id)) {
			const group = groups.find(group => this.isGroupVisible(group.id)) ?? groups[0]!;
			this.setGroupVisible(group.id, true);
			this.activateGroup(group.id);
		}
		return true;
	}

	public isGroupEmpty(id: number): boolean {
		const group = this.mainWindowGroups.find(group => group.id === id);
		return !!group && (group.inputs.length ? group.inputs.every(input => !this.mainPart.isDocument(input)) : this.mainPart.isGroupEmpty(id));
	}

	private groupScope(): IEditorGroupScope<IEditorGroupView> {
		const groups = this.documentGroups;
		const active = this.mainPart.activeGroup;
		return {
			groups, activeGroup: groups.includes(active) ? active : groups[0] ?? active,
			isGroupVisible: id => this.mainPart.isGroupVisible(id),
			createGroup: () => this.mainPart.activeGroup,
		};
	}

	public getEditorGroupScope(_input: IResourceEditorInput): IEditorGroupScope<IEditorGroupView> | undefined {
		return this.isWindowEditorPart(this.activePart) ? undefined : this.groupScope();
	}

	public override getWindowEditorReturnGroup(_input: IResourceEditorInput): IEditorGroupView { return this.mainPart.activeGroup; }

	public override revealReturnedEditors(group: IEditorGroupView): void {
		this.activateGroup(group.id);
		this.setGroupVisible(group.id, true);
		this.revealed.fire();
	}

	public bindWindowEditorReturn(whenReady: () => Promise<void>): IDisposable {
		this.waitForWorkingSet = whenReady;
		return toDisposable(() => { this.waitForWorkingSet = () => Promise.resolve(); });
	}

	public override whenReadyForWindowEditorReturn(): Promise<void> { return this.waitForWorkingSet(); }

	public showEmptyGroup(groupId = this.mainPart.activeGroup.id): void {
		this.setGroupVisible(groupId, true);
		this.activateGroup(groupId);
	}

	public resolveAddTabTarget(context: unknown): { readonly groupId: number; } | undefined {
		if (!isRecord(context) || typeof context.groupId !== 'number' || !Number.isSafeInteger(context.groupId)) return undefined;
		const group = this.mainWindowGroups.find(group => group.id === context.groupId);
		if (!group || !group.inputs.length || !this.inWorkingSet(group.id) || !this.isGroupVisible(group.id)) return undefined;
		return { groupId: group.id };
	}

	public resolveBrowserEditorTarget(): { readonly groupId: number; } { return { groupId: this.mainPart.activeGroup.id }; }
	public isWorkingSetGroup(groupId: number): boolean { return !this.mainPart.hasProductPage && this.inWorkingSet(groupId); }

	public override async openEditor(input: IResourceEditorInput, options: EditorOpenOptions = {}, target?: EditorOpenTarget): Promise<IEditorPane> {
		const destination = typeof target === 'object' ? this.parts.find(part => part.groups.some(group => group.id === target.groupId)) : this.activePart;
		if (destination && this.isWindowEditorPart(destination)) return super.openEditor(input, options, target);
		const resolved = findGroup(this, input, target);
		if (!options.inactive && resolved !== 'modalGroup') {
			this.mainPart.setGroupVisible(typeof resolved === 'object' ? resolved.groupId : this.mainPart.activeGroup.id, true);
		}
		const pane = await super.openEditor(input, options, resolved);
		if (!options.inactive && !options.preserveFocus) this.revealed.fire();
		return pane;
	}

	public async moveModalEditorToMain(): Promise<void> {
		const source = this.activePart;
		const input = source.activeInput;
		if (!source.isModalEditorVisible || !input || this.isWindowEditorPart(source) || !(source instanceof EditorPart)) return;
		const target = this.mainPart.activeGroup;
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
		await this.openEditor(new EmptyFileEditorInput(), { pinned: true }, target);
		this.mainPart.showDetails();
		this.mainPart.auxiliaryBar.focus();
	}

	public toggleFileEditors(): Promise<boolean> {
		return this.toggleToolEditors(input => editorTool(input) === 'files');
	}

	public getToolGroups(accepts: (input: IResourceEditorInput) => boolean): readonly IEditorGroupView[] {
		return this.mainWindowGroups.filter(group => this.inWorkingSet(group.id)
			&& group.inputs.some(input => this.mainPart.isDocument(input) && accepts(input)));
	}

	public async toggleToolEditors(accepts: (input: IResourceEditorInput) => boolean): Promise<boolean> {
		const groups = this.getToolGroups(accepts);
		if (!groups.length) { return false; }
		const visible = (group: IEditorGroupView): boolean => this.isGroupVisible(group.id) && !!group.activeInput;
		const group = groups.find(group => group === this.activeGroup && visible(group)) ?? groups.find(visible) ?? groups[0]!;
		const otherTab = group.inputs.find(input => this.mainPart.isDocument(input) && !accepts(input));
		if (otherTab) {
			const toolSelected = visible(group) && group.activeInput !== undefined && accepts(group.activeInput);
			this.setGroupVisible(group.id, true);
			this.activateGroup(group.id);
			group.activateEditor(toolSelected ? otherTab : group.inputs.find(input => this.mainPart.isDocument(input) && accepts(input))!);
			if (this.mainPart.domNode.hidden) this.revealed.fire();
			else this.focus();
			return true;
		}
		const dedicated = groups.filter(group => group.inputs.every(input => !this.mainPart.isDocument(input) || accepts(input)));
		const wasVisible = dedicated.some(visible);
		for (const group of dedicated) { this.setGroupVisible(group.id, !wasVisible); }
		if (!wasVisible) {
			this.activateGroup(groups[0]!.id);
			if (this.mainPart.domNode.hidden) this.revealed.fire();
			else this.focus();
		}
		return true;
	}

	public hideTool(groupId: number = this.activeGroup.id): void {
		const group = this.documentGroups.find(group => group.id === groupId);
		if (!group) return;
		const focused = group.containsFocus(this.mainPart.domNode.ownerDocument.activeElement);
		this.setGroupVisible(groupId, false);
		const next = this.documentGroups.find(candidate => this.isGroupVisible(candidate.id));
		if (next && group === this.activeGroup) this.activateGroup(next.id);
		if (focused && next) next.focus();
	}

	public override saveWorkingSet(id: string, excludedGroups?: readonly number[]): EditorWorkingSet {
		return this.mainPart.saveDocuments(id, excludedGroups);
	}

	public override applyWorkingSet(saved: EditorWorkingSetTarget, options?: ApplyEditorWorkingSetOptions): Promise<void> {
		return this.mainPart.applyWorkingSet(saved, options);
	}
}
