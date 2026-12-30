import type { DisposableStore } from '../../../../base/common/lifecycle.js';
import type { IAction } from '../../../../base/common/actions.js';
import type { MenuId } from '../../../../platform/actions/common/actions.js';
import type { IEditorInstanceIdentifier, EditorCloseDiscards, IResourceEditorInput, EditorCloseReason, GroupIdentifier } from '../../../common/editor.js';
import type { Event } from '../../../../base/common/event.js';
import type { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import { EditorOpenSideBySideDirectionConfiguration } from '../../../common/configuration.js';
import type { IGroupModelChangeEvent, IEditorGroupState, IEditorInstanceState } from '../../../common/editor/editorGroupModel.js';

/** Current state of the window's central editor region. */
export interface IEditorPartState {
	readonly groups: readonly IEditorGroupState[];
	readonly activeGroupId: GroupIdentifier;
	readonly activeEditor: IEditorInstanceIdentifier | undefined;
	readonly isModalEditorVisible: boolean;
}

export type IEditorPartChangeEvent =
	| { readonly kind: 'groupAdded'; readonly group: IEditorGroupState; }
	| { readonly kind: 'groupRemoved'; readonly groupId: GroupIdentifier; }
	| { readonly kind: 'activeGroupChanged'; readonly groupId: GroupIdentifier; }
	| { readonly kind: 'groupVisibilityChanged'; readonly groupId: GroupIdentifier; readonly visible: boolean; }
	| { readonly kind: 'modalEditorChanged'; readonly visible: boolean; readonly closedEditor?: { readonly input: IResourceEditorInput; readonly paneId: string; }; }
	| { readonly kind: 'groupChanged'; readonly groupId: GroupIdentifier; readonly event: IGroupModelChangeEvent; };

/** Read-only state surface shared by editor services and browser hosts. */
export interface IEditorStateSource {
	readonly onDidChangeEditors: Event<IEditorPartChangeEvent>;
	getEditorState(): IEditorPartState;
}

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
	readonly id: GroupIdentifier;
	createEditorActions(disposables: DisposableStore, menuId?: MenuId): IActiveEditorActions;
	readonly onDidModelChange: Event<IGroupModelChangeEvent>;
	readonly inputs: readonly IResourceEditorInput[];
	readonly selectedInputs: readonly IResourceEditorInput[];
	readonly editors: readonly IEditorInstanceState[];
	readonly activeInput: IResourceEditorInput | undefined;
	readonly isLocked: boolean;
	setLocked(locked: boolean): void;
	getEditorState(): IEditorGroupState;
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

/** A stable reference to editor state owned by the window's EditorParts. */
export interface IEditorWorkingSet {
	readonly id: string;
	readonly name: string;
}

export interface IEditorWorkingSetOptions {
	readonly preserveFocus?: boolean;
}

/** Named working sets are shared across groups in the window. */
export interface IEditorWorkingSets {
	/** Imports a snapshot from an older storage format owned by a contribution. */
	importWorkingSet(name: string, state: unknown): IEditorWorkingSet;
	saveWorkingSet(name: string): IEditorWorkingSet;
	getWorkingSets(): readonly IEditorWorkingSet[];
	applyWorkingSet(workingSet: IEditorWorkingSet | 'empty', options?: IEditorWorkingSetOptions): Promise<boolean>;
	deleteWorkingSet(workingSet: IEditorWorkingSet): void;
}

/** Observable editor groups and their operations, independent of browser presentation. */
export interface IEditorGroupsView extends IEditorGroupsContainer {
	readonly _serviceBrand: undefined;
	readonly whenReady: Promise<void>;
	readonly onDidChangeGroups: Event<void>;
	readonly onDidAddGroup: Event<IEditorGroupState>;
	readonly onDidRemoveGroup: Event<GroupIdentifier>;
	readonly onDidActivateGroup: Event<IEditorGroupState>;
	readonly groups: readonly IEditorGroup[];
	readonly count: number;
	getGroups(order?: GroupsOrder): readonly IEditorGroup[];
	getGroup(id: GroupIdentifier): IEditorGroup | undefined;
	activateGroup(group: IEditorGroup | GroupIdentifier): IEditorGroup;
	addGroup(location: IEditorGroup | GroupIdentifier, direction: GroupDirection): IEditorGroup;
	removeGroup(group: IEditorGroup | GroupIdentifier): Promise<boolean>;
	findGroup(scope: IFindGroupScope, source?: IEditorGroup): IEditorGroup | undefined;
}

export interface IEditorGroupsService extends IEditorGroupsView, IEditorWorkingSets { }

export const IEditorGroupsService = createServiceIdentifier<IEditorGroupsService>('editorGroupsService');

/** Projects group notifications from the owning Part's editor event. */
export function editorGroupEvent<K extends IEditorPartChangeEvent['kind'], T>(
	source: Event<IEditorPartChangeEvent>,
	kind: K,
	read: (event: Extract<IEditorPartChangeEvent, { readonly kind: K; }>) => T,
): Event<T> {
	return (listener, thisArgs, disposables) => source(event => {
		if (event.kind === kind) listener.call(thisArgs, read(event as Extract<IEditorPartChangeEvent, { readonly kind: K; }>));
	}, undefined, disposables);
}
