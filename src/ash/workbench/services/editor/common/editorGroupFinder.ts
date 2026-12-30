import { EditorInputCapabilities, type IResourceEditorInput } from '../../../common/editor.js';
import type { IEditorGroup, IEditorGroupsService, IFindGroupScope } from './editorGroupsService.js';
import type { EditorOpenOptions, EditorOpenTarget } from './editorService.js';

/** The owner supplies eligible groups without exposing its working-set or window model. */
export interface IEditorGroupScope<T extends IEditorGroup = IEditorGroup> {
	readonly groups: readonly T[];
	readonly activeGroup: T;
	isGroupVisible(id: number): boolean;
	createGroup(): T;
}

export interface IEditorGroupScopeProvider {
	getEditorGroupScope?(input: IResourceEditorInput): IEditorGroupScope | undefined;
}

export function findDefaultGroup<T extends IEditorGroup>(scope: IEditorGroupScope<T>, input?: IResourceEditorInput): T {
	const resource = input?.resource.toString();
	const existing = resource && scope.groups.find(group => group.inputs.some(candidate => candidate.resource.toString() === resource));
	if (existing) return existing;
	return scope.groups.includes(scope.activeGroup) ? scope.activeGroup : scope.groups[0] ?? scope.createGroup();
}

/** Keep explicit destinations intact. A side open needs a visible source in the incoming scope. */
export function findGroup(provider: IEditorGroupScopeProvider, input: IResourceEditorInput, preferred?: EditorOpenTarget): EditorOpenTarget | undefined {
	if (preferred !== undefined && preferred !== 'sideGroup') return preferred;
	const scope = provider.getEditorGroupScope?.(input);
	if (!scope) return preferred;
	const active = scope.activeGroup;
	if (preferred === 'sideGroup' && scope.groups.includes(active) && scope.isGroupVisible(active.id) && active.inputs.length) return preferred;
	return { groupId: findDefaultGroup(scope, input).id };
}

/** Only reserve a neighbor that can actually receive the open. */
export function findSideGroup(part: IEditorGroupsService, scope: IFindGroupScope, matches: (candidate: IResourceEditorInput) => boolean): IEditorGroup | undefined {
	const neighbor = part.findGroup(scope);
	if (neighbor?.isLocked && !neighbor.inputs.some(matches)) return undefined;
	return neighbor;
}

/**
 * Select after resolving the input, since a provider can change its identity or make it a singleton.
 * An absent destination tells the owning part to create a split for this open.
 */
export function findGroupInPart(
	part: IEditorGroupsService,
	input: IResourceEditorInput,
	options: EditorOpenOptions,
	target: Exclude<EditorOpenTarget, 'modalGroup'> | undefined,
	side: IFindGroupScope,
	matches: (candidate: IResourceEditorInput) => boolean,
): IEditorGroup | undefined {
	const active = part.activeGroup;
	const contains = (group: IEditorGroup) => group.inputs.some(matches);
	if ((target === undefined && options.revealIfOpened) || ((input.capabilities ?? EditorInputCapabilities.None) & EditorInputCapabilities.Singleton)) {
		if (contains(active)) return active;
		const groups = part.groups;
		const existing = groups.find(group => group.activeInput && matches(group.activeInput)) ?? groups.find(contains);
		if (existing) return existing;
	}
	if (typeof target === 'object') {
		const group = part.getGroup(target.groupId);
		if (!group) throw new RangeError(`Editor group is not open: ${target.groupId}`);
		return group;
	}
	if (target === 'sideGroup') return findSideGroup(part, side, matches);
	if (target === 'activeGroup' || !active.isLocked || contains(active)) return active;
	return part.groups.find(group => !group.isLocked || contains(group));
}
