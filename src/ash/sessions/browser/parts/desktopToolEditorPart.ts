import { Direction } from '../../../base/browser/ui/grid/grid.js';
import { EditorPart } from '../../../workbench/browser/parts/editor/editorPart.js';
import type { IEditorGroupViewOptions } from '../../../workbench/browser/parts/editor/editor.js';
import type { IResourceEditorInput, IEditorPane } from '../../../workbench/common/editor.js';
import type { EditorOpenOptions, EditorOpenTarget } from '../../../workbench/services/editor/common/editorService.js';
import { desktopEditorGroupOptions } from './editorPart.js';

/** A normal editor host reused for independent tool workspaces; tool models stay in their services. */
export class DesktopToolEditorPart extends EditorPart {
	private inWorkingSet: (id: number) => boolean = () => true;

	public setGroupScope(contains: (id: number) => boolean): void { this.inWorkingSet = contains; }
	/** Retained entry content shares this host without joining the active Code working set. */
	public createRetainedGroup() {
		const group = this.insertGroup(this.activeGroup, Direction.Right).group;
		this.setGroupVisible(group.id, false);
		return group;
	}
	protected override getFloatingBorderWidth(): number { return 0; }
	protected override getGroupViewOptions(): IEditorGroupViewOptions {
		return desktopEditorGroupOptions;
	}
	public resolveDefaultGroup(input?: IResourceEditorInput) {
		const groups = this.groups.filter(group => this.inWorkingSet(group.id));
		return (input && groups.find(group => group.inputs.some(candidate => candidate.resource.toString() === input.resource.toString())))
			?? groups.find(group => group === this.activeGroup) ?? groups[0] ?? this.insertGroup(this.activeGroup, Direction.Right).group;
	}

	public override async openEditor(input: IResourceEditorInput, options: EditorOpenOptions = {}, target?: EditorOpenTarget): Promise<IEditorPane> {
		// A first side open should reveal the tool's own group, even if its last active group is hidden.
		if (target === undefined || (target === 'sideGroup' && (!this.isGroupVisible(this.activeGroup.id) || !this.activeGroup.inputs.length))) {
			target = { groupId: this.resolveDefaultGroup(input).id };
		}
		if (typeof target === 'object' && !options.inactive) { this.setGroupVisible(target.groupId, true); }
		return super.openEditor(input, options, target);
	}
}
