import type { IResourceEditorInput } from '../../../common/editor.js';
import type { IEditorGroup } from './editorGroupsService.js';
import type { EditorOpenTarget } from './editorService.js';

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
