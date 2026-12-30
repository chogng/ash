import type { Event } from '../../../../base/common/event.js';
import { Disposable, MutableDisposable, type IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import type { IContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import type { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { isTextResourceLanguageInput, resolveTextResourceLanguageId, type TextResourceLanguageResolver } from '../../../../platform/language/common/textResourceLanguage.js';
import { ActiveEditorAvailableEditorIdsContext, ActiveEditorCanRevertContext, ActiveEditorContext, ActiveEditorDirtyContext, ActiveEditorFirstInGroupContext, ActiveEditorLastInGroupContext, ActiveEditorPinnedContext, ActiveEditorStickyContext, ActiveEditorReadonlyContext, EditorGroupEditorsCountContext, EditorPartModalCanMoveToEditorAreaContext, EditorPartModalVisibleContext, StaticResourceContextKey } from '../../../common/contextkeys.js';
import type { IGroupModelChangeEvent, IEditorGroupState } from '../../../common/editor/editorGroupModel.js';
import type { IEditorStateSource } from '../../../services/editor/common/editorGroupsService.js';
import type { IWorkingCopy } from '../../../services/workingCopy/common/workingCopy.js';

import type { IEditorPaneRegistry } from '../../editor.js';
import { EditorResourceAccessor, SideBySideEditor, type IResourceEditorInput, type IEditorPane, type IEditorInstanceIdentifier } from '../../../common/editor.js';
import { isDiffEditorInput } from '../../../common/editor/diffEditorInput.js';

export interface EditorContextKeySource extends IEditorStateSource {
	readonly activeInput: IResourceEditorInput | undefined;
	readonly activePane: IEditorPane | undefined;
	readonly canMoveModalEditorToEditorArea: boolean;
}

export interface EditorGroupContextKeySource {
	readonly onDidModelChange: Event<IGroupModelChangeEvent>;
	getEditorState(): IEditorGroupState;
}

/** Projects editor-owned state into the Workbench context used by editor actions. */
export class EditorContextKeyController extends Disposable {
	private readonly keys: EditorContextKeyBindings;
	private readonly workingCopyListener = this._register(new MutableDisposable<IDisposable>());
	private projectedEditor: IEditorInstanceIdentifier | undefined;
	private activeWorkingCopy: IWorkingCopy | undefined;

	constructor(
		private readonly contextKeyService: IContextKeyService,
		private readonly source: EditorContextKeySource,
		private readonly editorRegistry: IEditorPaneRegistry,
		private readonly languageResolver: TextResourceLanguageResolver | undefined,
	) {
		super();
		this.keys = bufferContextKeyChanges(contextKeyService, () => {
			const keys = createEditorContextKeyBindings(contextKeyService);
			this.update(keys);
			return keys;
		});
		this._register(this.source.onDidChangeEditors(change => {
			if (change.kind === 'groupChanged' && change.event.kind === 'editorStateChanged' && change.event.dirtyOnly) {
				const editor = change.event;
				if (this.projectedEditor?.groupId === editor.groupId && this.projectedEditor.instanceId === editor.instanceId) {
					this.keys.activeEditorDirty.set(editor.isDirty);
				}
				return;
			}
			this.update();
		}));
		this._register(this.editorRegistry.onDidChange(() => this.update()));
		this._register(toDisposable(() => this.reset()));
	}

	private update(keys: EditorContextKeyBindings = this.keys): void {
		const state = this.source.getEditorState();
		const group = state.groups.find(candidate => candidate.id === state.activeGroupId);
		const activeEditor = group?.editors.find(candidate => candidate.instanceId === state.activeEditor?.instanceId);
		this.projectedEditor = state.isModalEditorVisible ? undefined : state.activeEditor;
		const input = state.isModalEditorVisible ? this.source.activeInput : activeEditor?.editor;
		const pane = state.isModalEditorVisible ? this.source.activePane : undefined;
		const workingCopy = pane?.workingCopy;
		this.updateWorkingCopyListener(workingCopy, keys.activeEditorDirty);
		this.contextKeyService.bufferChangeEvents(() => {
			applyEditorContextKeys(this.contextKeyService, keys, this.editorRegistry, this.languageResolver, {
				input,
				paneId: state.isModalEditorVisible ? pane?.id : activeEditor?.paneId,
				isDirty: state.isModalEditorVisible ? workingCopy?.isDirty ?? false : activeEditor?.isDirty ?? false,
				isPreview: state.isModalEditorVisible ? false : activeEditor?.isPreview ?? false,
				isSticky: state.isModalEditorVisible ? false : activeEditor?.isSticky ?? false,
				canRevert: state.isModalEditorVisible ? workingCopy !== undefined : activeEditor?.canRevert ?? false,
				index: state.isModalEditorVisible ? -1 : activeEditor?.index ?? -1,
				groupEditorCount: group?.editors.length ?? 0,
				isModal: state.isModalEditorVisible,
				canMoveModal: !state.isModalEditorVisible || this.source.canMoveModalEditorToEditorArea,
			});
		});
	}

	private updateWorkingCopyListener(workingCopy: IWorkingCopy | undefined, activeEditorDirty: IContextKey<boolean>): void {
		if (workingCopy === this.activeWorkingCopy) return;
		this.activeWorkingCopy = workingCopy;
		this.workingCopyListener.value = workingCopy?.onDidChangeDirty(() => {
			if (this.activeWorkingCopy === workingCopy) activeEditorDirty.set(workingCopy.isDirty);
		});
	}

	private reset(): void {
		this.projectedEditor = undefined;
		this.activeWorkingCopy = undefined;
		this.workingCopyListener.clear();
		this.contextKeyService.bufferChangeEvents(() => {
			resetEditorContextKeys(this.contextKeyService, this.keys);
		});
	}
}

/** Projects one EditorGroup's canonical state into its scoped context. */
export class EditorGroupContextKeyController extends Disposable {
	private readonly keys: EditorContextKeyBindings;

	constructor(
		private readonly contextKeyService: IContextKeyService,
		private readonly source: EditorGroupContextKeySource,
		private readonly editorRegistry: IEditorPaneRegistry,
		private readonly languageResolver: TextResourceLanguageResolver | undefined,
	) {
		super();
		this.keys = bufferContextKeyChanges(contextKeyService, () => {
			const keys = createEditorContextKeyBindings(contextKeyService);
			this.update(keys);
			return keys;
		});
		this._register(this.source.onDidModelChange(event => {
			if (event.kind === 'editorStateChanged' && event.dirtyOnly) {
				if (event.isActive) this.keys.activeEditorDirty.set(event.isDirty);
				return;
			}
			this.update();
		}));
		this._register(toDisposable(() => resetEditorContextKeys(this.contextKeyService, this.keys)));
	}

	private update(keys: EditorContextKeyBindings = this.keys): void {
		const state = this.source.getEditorState();
		const activeEditor = state.editors.find(candidate => candidate.instanceId === state.activeEditorInstanceId);
		applyEditorContextKeys(this.contextKeyService, keys, this.editorRegistry, this.languageResolver, {
			input: activeEditor?.editor,
			paneId: activeEditor?.paneId,
			isDirty: activeEditor?.isDirty ?? false,
			isPreview: activeEditor?.isPreview ?? false,
			isSticky: activeEditor?.isSticky ?? false,
			canRevert: activeEditor?.canRevert ?? false,
			index: activeEditor?.index ?? -1,
			groupEditorCount: state.editors.length,
			isModal: false,
			canMoveModal: true,
		});
	}
}

function createEditorContextKeyBindings(contextKeyService: IContextKeyService) {
	const bindings = {
		activeEditor: ActiveEditorContext.bindTo(contextKeyService),
		activeEditorDirty: ActiveEditorDirtyContext.bindTo(contextKeyService),
		activeEditorPinned: ActiveEditorPinnedContext.bindTo(contextKeyService),
		activeEditorSticky: ActiveEditorStickyContext.bindTo(contextKeyService),
		activeEditorFirstInGroup: ActiveEditorFirstInGroupContext.bindTo(contextKeyService),
		activeEditorLastInGroup: ActiveEditorLastInGroupContext.bindTo(contextKeyService),
		activeEditorReadonly: ActiveEditorReadonlyContext.bindTo(contextKeyService),
		activeEditorCanRevert: ActiveEditorCanRevertContext.bindTo(contextKeyService),
		activeEditorAvailableEditorIds: ActiveEditorAvailableEditorIdsContext.bindTo(contextKeyService),
		editorGroupEditorsCount: EditorGroupEditorsCountContext.bindTo(contextKeyService),
		editorPartModalVisible: EditorPartModalVisibleContext.bindTo(contextKeyService),
		editorPartModalCanMoveToEditorArea: EditorPartModalCanMoveToEditorAreaContext.bindTo(contextKeyService),
		resource: new StaticResourceContextKey(contextKeyService),
	};
	return {
		...bindings,
		all: Object.values(bindings),
	};
}

type EditorContextKeyBindings = ReturnType<typeof createEditorContextKeyBindings>;

interface EditorContextKeyProjection {
	readonly input: IResourceEditorInput | undefined;
	readonly paneId: string | undefined;
	readonly isDirty: boolean;
	readonly isPreview: boolean;
	readonly isSticky: boolean;
	readonly canRevert: boolean;
	readonly index: number;
	readonly groupEditorCount: number;
	readonly isModal: boolean;
	readonly canMoveModal: boolean;
}

function applyEditorContextKeys(
	contextKeyService: IContextKeyService,
	keys: EditorContextKeyBindings,
	editorRegistry: IEditorPaneRegistry,
	languageResolver: TextResourceLanguageResolver | undefined,
	projection: EditorContextKeyProjection,
): void {
	const resourceInput = projection.input && isDiffEditorInput(projection.input) ? projection.input.modified : projection.input;
	const resource = EditorResourceAccessor.getOriginalUri(projection.input, { supportSideBySide: SideBySideEditor.PRIMARY });
	contextKeyService.bufferChangeEvents(() => {
		keys.activeEditor.set(projection.paneId ?? '');
		keys.activeEditorDirty.set(projection.isDirty);
		keys.activeEditorPinned.set(Boolean(projection.input && (projection.isModal || !projection.isPreview)));
		keys.activeEditorSticky.set(projection.isSticky);
		keys.activeEditorFirstInGroup.set(projection.index === 0);
		keys.activeEditorLastInGroup.set(projection.index >= 0 && projection.index === projection.groupEditorCount - 1);
		keys.activeEditorReadonly.set(projection.input?.readOnly === true);
		keys.activeEditorCanRevert.set(projection.canRevert);
		keys.activeEditorAvailableEditorIds.set(projection.input ? editorRegistry.getEditorPanesForInput(projection.input).map(editor => editor.id).join(',') : '');
		keys.editorGroupEditorsCount.set(projection.groupEditorCount);
		keys.editorPartModalVisible.set(projection.isModal);
		keys.editorPartModalCanMoveToEditorArea.set(projection.canMoveModal);
		keys.resource.set(resource, resourceInput ? resourceLanguageId(resourceInput, languageResolver) : undefined);
	});
}

function resetEditorContextKeys(contextKeyService: IContextKeyService, keys: EditorContextKeyBindings): void {
	contextKeyService.bufferChangeEvents(() => {
		for (const key of keys.all) key.reset();
	});
}

function resourceLanguageId(input: IResourceEditorInput, resolver: TextResourceLanguageResolver | undefined): string | undefined {
	if (input.languageId) return input.languageId;
	return isTextResourceLanguageInput(input, resolver) ? resolveTextResourceLanguageId(input, resolver) : undefined;
}

function bufferContextKeyChanges<T>(contextKeyService: IContextKeyService, callback: () => T): T {
	let result!: T;
	contextKeyService.bufferChangeEvents(() => {
		result = callback();
	});
	return result;
}
