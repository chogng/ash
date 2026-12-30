import type { DisposableStore } from '../../../../base/common/lifecycle.js';
import type { IAction } from '../../../../base/common/actions.js';
import type { MenuId } from '../../../../platform/actions/common/actions.js';
import type { EditorCloseDiscards, IResourceEditorInput } from '../../../common/editor.js';
import type { Event } from '../../../../base/common/event.js';
import type { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import { EditorOpenSideBySideDirectionConfiguration } from './editorConfiguration.js';
import type { EditorCloseReason, EditorGroupChangeEvent, EditorGroupId, EditorGroupState, EditorInstanceState, EditorPartChangeEvent } from './editorState.js';

export enum GroupDirection { UP, DOWN, LEFT, RIGHT }

export function preferredSideBySideGroupDirection(configurationService: IConfigurationService): GroupDirection.DOWN | GroupDirection.RIGHT {
	return configurationService.getValue(EditorOpenSideBySideDirectionConfiguration) === 'down' ? GroupDirection.DOWN : GroupDirection.RIGHT;
}

export enum GroupsOrder { CREATION_TIME, GRID_APPEARANCE = 2 }

export enum GroupLocation { FIRST, LAST, NEXT, PREVIOUS }
export interface IFindGroupScope {
	readonly direction?: GroupDirection;
	readonly location?: GroupLocation;
}

/** Actions provided by the active pane and its editor menu, scoped to one group. */
export interface IActiveEditorActions {
	/** A pane-owned control borrowed by compact window chrome while the pane is active. Opaque outside the browser. */
	readonly titleControl?: unknown /* HTMLElement */;
	readonly actions: {
		readonly primary: readonly IAction[];
		readonly secondary: readonly IAction[];
	};
	readonly onDidChange: Event<void>;
}

/** Editor operations and canonical state shared by commands and group hosts. */
export interface IEditorGroup {
	readonly id: EditorGroupId;
	createEditorActions(disposables: DisposableStore, menuId?: MenuId): IActiveEditorActions;
	readonly onDidChangeEditors: Event<EditorGroupChangeEvent>;
	readonly inputs: readonly IResourceEditorInput[];
	readonly selectedInputs: readonly IResourceEditorInput[];
	readonly editors: readonly EditorInstanceState[];
	readonly activeInput: IResourceEditorInput | undefined;
	readonly isLocked: boolean;
	setLocked(locked: boolean): void;
	getEditorState(): EditorGroupState;
	isPreview(input: IResourceEditorInput): boolean;
	isSticky(input: IResourceEditorInput): boolean;
	/** Keeps a preview open. The model calls this pinned; the UI thumbtack is sticky. */
	pinEditor(input?: IResourceEditorInput): void;
	/** Makes the editor sticky; repeated calls retain the same state. */
	stickEditor(input?: IResourceEditorInput): void;
	/** Removes sticky placement while keeping the editor open. */
	unstickEditor(input?: IResourceEditorInput): void;
	closeEditor(input: IResourceEditorInput, options?: EditorCloseOptions): Promise<boolean>;
	focus(): void;
}

/** Window-local group selection consumed by window chrome. Group state remains owned by EditorPart. */
export interface IEditorGroupsContainer {
	readonly activeGroup: IEditorGroup;
	readonly onDidChangeActiveGroup: Event<IEditorGroup>;
}

/** Internal lifecycle controls used when an editor is moved instead of closed. */
export interface EditorCloseOptions {
	readonly discards?: EditorCloseDiscards;
	readonly skipConfirmation?: boolean;
	readonly reason?: EditorCloseReason;
}

/** Observable editor groups and their operations, independent of browser presentation. */
export interface IEditorGroupsService extends IEditorGroupsContainer {
	readonly _serviceBrand: undefined;
	readonly whenReady: Promise<void>;
	readonly onDidChangeGroups: Event<void>;
	readonly onDidAddGroup: Event<EditorGroupState>;
	readonly onDidRemoveGroup: Event<EditorGroupId>;
	readonly onDidActivateGroup: Event<EditorGroupState>;
	readonly groups: readonly IEditorGroup[];
	readonly count: number;
	getGroups(order?: GroupsOrder): readonly IEditorGroup[];
	getGroup(id: EditorGroupId): IEditorGroup | undefined;
	activateGroup(group: IEditorGroup | EditorGroupId): IEditorGroup;
	addGroup(location: IEditorGroup | EditorGroupId, direction: GroupDirection): IEditorGroup;
	removeGroup(group: IEditorGroup | EditorGroupId): Promise<boolean>;
	findGroup(scope: IFindGroupScope, source?: IEditorGroup): IEditorGroup | undefined;
}

export const IEditorGroupsService = createServiceIdentifier<IEditorGroupsService>('editorGroupsService');

/** Projects group notifications from the owning Part's editor event. */
export function editorGroupEvent<K extends EditorPartChangeEvent['kind'], T>(
	source: Event<EditorPartChangeEvent>,
	kind: K,
	read: (event: Extract<EditorPartChangeEvent, { readonly kind: K; }>) => T,
): Event<T> {
	return (listener, thisArgs, disposables) => source(event => {
		if (event.kind === kind) listener.call(thisArgs, read(event as Extract<EditorPartChangeEvent, { readonly kind: K; }>));
	}, undefined, disposables);
}
