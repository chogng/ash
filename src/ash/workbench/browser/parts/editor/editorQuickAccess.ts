import './media/editorquickaccess.css';
import { basename } from '../../../../base/common/resources.js';
import { localize } from '../../../../nls.js';
import { PickerQuickAccessProvider, TriggerAction, type IPickerQuickAccessItem, type Picks } from '../../../../platform/quickinput/browser/pickerQuickAccess.js';
import { filterQuickPickItems } from '../../../../platform/quickinput/browser/quickInputList.js';
import { getCustomEditorLabel, ICustomEditorLabelService } from '../../../services/editor/common/customEditorLabelService.js';
import { GroupsOrder } from '../../../services/editor/common/editorGroupsService.js';
import type { IEditorInstanceIdentifier } from '../../../common/editor.js';
import { IEditorPart } from './editorPart.js';

interface EditorQuickPickItem extends IPickerQuickAccessItem {
	readonly editor: IEditorInstanceIdentifier;
}

/** Searches open editors in the order they were last used. */
export class AllEditorsByMostRecentlyUsedQuickAccess extends PickerQuickAccessProvider<EditorQuickPickItem> {
	static readonly PREFIX: string = 'edt mru ';

	constructor(
		@IEditorPart protected readonly editorPart: IEditorPart,
		@ICustomEditorLabelService private readonly customLabels: ICustomEditorLabelService,
		prefix = AllEditorsByMostRecentlyUsedQuickAccess.PREFIX,
	) {
		super(prefix);
		this._register(customLabels.onDidChange(() => this.refresh()));
		this._register(editorPart.onDidChangeEditors(() => this.refresh()));
	}

	protected getEditors(): readonly IEditorInstanceIdentifier[] { return this.editorPart.editorsMru; }

	protected override _getPicks(filter: string): Picks<EditorQuickPickItem> {
		const groups = this.editorPart.getGroups(GroupsOrder.GRID_APPEARANCE);
		const columns = new Map(groups.map((group, index) => [group.id, index + 1]));
		const editorState = new Map(groups.flatMap(group => group.editors.map(editor => [editor.instanceId, editor] as const)));
		return filterQuickPickItems(this.getEditors().map(identifier => ({
			editor: identifier,
			accept: () => { this.editorPart.activateEditorIdentifier(identifier); this.editorPart.focus(); },
			trigger: async () => {
				try { await this.editorPart.closeEditorIdentifier(identifier); }
				catch (error) { console.error('Could not close editor from Quick Pick', error); }
				return TriggerAction.REFRESH_PICKER;
			},
			className: editorState.get(identifier.instanceId)?.isDirty
				? 'ash-editor-quick-pick-item dirty'
				: 'ash-editor-quick-pick-item',
			buttons: [{ id: 'close', label: localize('workbench.closeEditor', 'Close') }],
			label: getCustomEditorLabel(identifier.editor, this.customLabels) ?? editorInputLabel(identifier.editor),
			description: localize(
				'workbench.editorGroupNumber',
				'Group {0}',
				columns.get(identifier.groupId),
			),
			detail: identifier.editor.resource.toString(),
		})), filter);
	}

}

/** Lists only the active group's editors, while retaining the shared picker actions. */
export class ActiveGroupEditorsByMostRecentlyUsedQuickAccess extends AllEditorsByMostRecentlyUsedQuickAccess {
	static override readonly PREFIX = 'edt active ';

	constructor(@IEditorPart editorPart: IEditorPart, @ICustomEditorLabelService customLabels: ICustomEditorLabelService) {
		super(editorPart, customLabels, ActiveGroupEditorsByMostRecentlyUsedQuickAccess.PREFIX);
	}

	protected override getEditors(): readonly IEditorInstanceIdentifier[] {
		return this.editorPart.editorsMru.filter(editor => editor.groupId === this.editorPart.activeGroup.id);
	}
}

function editorInputLabel(input: IEditorInstanceIdentifier['editor']): string {
	if (input.label?.trim()) return input.label;
	return basename(input.resource) || input.resource.toString();
}
