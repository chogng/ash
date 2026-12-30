import { localize2 } from '../../../../nls.js';
import { Keybinding, logicalKey } from '../../../../base/common/keybindings.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { Action2, MenuId, MenusRegistry, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { IInstantiationService, type ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ActiveEditorGroupEmptyContext, ActiveEditorLastInGroupContext, ActiveEditorPinnedContext, ActiveEditorStickyContext, EditorGroupEditorsCountContext, EditorPartModalVisibleContext, EditorTabsFocusContext, EditorsVisibleContext, IsSessionsWindowContext, MultipleEditorGroupsContext, MultipleEditorsSelectedInGroupContext } from '../../../common/contextkeys.js';
import { IEditorPart } from './editorPart.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { columnToEditorGroup } from '../../../services/editor/common/editorGroupColumn.js';
import { IEditorGroupsService } from '../../../services/editor/common/editorGroupsService.js';
import { resolveCommandsContext } from './editorCommandsContext.js';
import { OpenWithEditorPicker } from '../../../services/editor/browser/openWithEditorPicker.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { URI, type UriComponents } from '../../../../base/common/uri.js';
import { CODE_EDITOR_ID } from '../../../common/editor/codeEditorId.js';

export const CLOSE_EDITOR_COMMAND_ID = 'workbench.action.closeActiveEditor';
export const CLOSE_EDITOR_GROUP_COMMAND_ID = 'workbench.action.closeGroup';
export const TOGGLE_MAXIMIZE_EDITOR_GROUP = 'workbench.action.toggleMaximizeEditorGroup';

MenusRegistry.appendMenuItem(MenuId.ModalEditorTitle, {
	command: { id: CLOSE_EDITOR_COMMAND_ID, title: localize2({ bundle: 'ash', key: 'workbench.closeEditor' }, 'Close'), icon: Lxicon.close },
	group: 'navigation', order: 100, when: EditorPartModalVisibleContext.isEqualTo(true),
});

registerAction2(class CloseActiveEditorAction extends Action2 {
	constructor() {
		super({
			id: CLOSE_EDITOR_COMMAND_ID,
			title: localize2({ bundle: 'ash', key: 'workbench.closeEditor' }, 'Close'),
			f1: true,
			precondition: EditorsVisibleContext.isEqualTo(true),
			menu: [
				{ id: MenuId.MenubarFileMenu, group: '6_close', order: 2 },
				{ id: MenuId.EditorTitleContext, group: '1_close', order: 10 },
			],
			keybinding: { primary: Keybinding.single(logicalKey('w', { primaryKey: true })) },
		});
	}

	override async run(accessor: ServicesAccessor, ...args: readonly unknown[]): Promise<void> {
		const editorPart = accessor.get(IEditorPart);
		if (args.length === 0 && editorPart.getEditorState().isModalEditorVisible && editorPart.activeInput) {
			await editorPart.closeEditor(editorPart.activeInput);
			return;
		}
		const context = resolveCommandsContext(args, accessor.get(IEditorGroupsService));
		for (const { group, editors } of context.groupedEditors) {
			for (const input of editors) {
				if (!await group.closeEditor(input)) {
					return;
				}
			}
		}
	}
});

registerAction2(class CloseEditorGroupAction extends Action2 {
	constructor() {
		super({
			id: CLOSE_EDITOR_GROUP_COMMAND_ID,
			title: localize2({ bundle: 'ash', key: 'workbench.closeEditorGroup' }, 'Close Editor Group'),
			f1: true,
			precondition: ContextKeyExpr.and(MultipleEditorGroupsContext.isEqualTo(true), EditorPartModalVisibleContext.isEqualTo(false), ContextKeyExpr.not(IsSessionsWindowContext.key)),
			keybinding: {
				primary: Keybinding.single(logicalKey('w', { primaryKey: true })),
				when: ActiveEditorGroupEmptyContext.isEqualTo(true),
			},
		});
	}

	override async run(accessor: ServicesAccessor, ...args: readonly unknown[]): Promise<void> {
		const part = accessor.get(IEditorPart);
		const context = resolveCommandsContext(args, accessor.get(IEditorGroupsService));
		const group = context.groupedEditors[0]?.group;
		if (!group || !await part.removeGroup(group.id)) return;
		if (!context.preserveFocus) part.focus();
	}
});

export const REOPEN_WITH_COMMAND_ID = 'workbench.action.reopenWithEditor';

registerAction2(class ReopenWithAction extends Action2 {
	constructor() {
		super({
			id: REOPEN_WITH_COMMAND_ID,
			title: localize2({ bundle: 'ash', key: 'workbench.reopenWithEditor' }, 'Reopen With...'),
			f1: true,
			menu: { id: MenuId.EditorTitleContext, group: '1_open', order: 20, when: EditorsVisibleContext.isEqualTo(true) },
		});
	}

	override async run(accessor: ServicesAccessor, context?: unknown): Promise<void> {
		const groupId = typeof context === 'object' && context !== null && 'groupId' in context && typeof context.groupId === 'number' ? context.groupId : undefined;
		const editorIndex = typeof context === 'object' && context !== null && 'editorIndex' in context && typeof context.editorIndex === 'number' ? context.editorIndex : undefined;
		const target = typeof context === 'object' && context !== null && 'editor' in context ? context.editor : undefined;
		const part = accessor.get(IEditorPart);
		const modal = groupId === undefined && editorIndex === undefined && target === undefined && part.isModalEditorVisible;
		const group = groupId !== undefined ? part.groups.find(group => group.id === groupId) : part.activeGroup;
		const input = modal ? part.activeInput
			: target !== undefined ? group?.inputs.find(input => input === target)
				: editorIndex === undefined ? group?.activeInput : group?.inputs[editorIndex];
		if (!input) return;

		const picker = accessor.get(IInstantiationService).createInstance(OpenWithEditorPicker);
		const options = await picker.pick(input);
		if (!options) return;

		// Recheck the original owner because the picker stays open across editor changes.
		if (modal) {
			if (part.isModalEditorVisible && part.activeInput === input) {
				await part.reopenActiveEditorWith(options.preferredEditorId, options.preserveFocus);
			}
		} else if (group && part.groups.includes(group) && group.inputs.includes(input)) {
			await group.reopenEditorWith(input, options.preferredEditorId, options.preserveFocus);
		}
	}
});

export const REOPEN_ACTIVE_EDITOR_WITH_COMMAND_ID = 'reopenActiveEditorWith';
export const API_OPEN_WITH_EDITOR_COMMAND_ID = '_workbench.openWith';

CommandsRegistry.register(REOPEN_ACTIVE_EDITOR_WITH_COMMAND_ID, async (accessor, override, ...args) => {
	if (typeof override !== 'string') throw new TypeError('Editor override must be a string');
	const part = accessor.get(IEditorPart);
	if (args.length === 0) { await part.reopenActiveEditorWith(override === 'default' ? CODE_EDITOR_ID : override); return; }
	const { groupedEditors, preserveFocus } = resolveCommandsContext(args, accessor.get(IEditorGroupsService));
	for (const { group, editors } of groupedEditors) {
		const owner = part.groups.find(candidate => candidate.id === group.id);
		for (const input of editors) await owner?.reopenEditorWith(input, override === 'default' ? CODE_EDITOR_ID : override, preserveFocus);
	}
});

CommandsRegistry.register(API_OPEN_WITH_EDITOR_COMMAND_ID, async (accessor, resource, id, columnAndOptions, sourceGroupId) => {
	if (typeof id !== 'string' || typeof resource !== 'object' || resource === null) throw new TypeError('Open With requires a URI and editor ID');
	const uri = URI.from(resource as UriComponents);
	const part = accessor.get(IEditorPart);
	const source = typeof sourceGroupId === 'number' ? part.groups.find(group => group.id === sourceGroupId) : part.activeGroup;
	if (!source) return;
	const matching = source.inputs.filter(input => input.resource.toString() === uri.toString());
	const input = matching.find(input => !input.editorId) ?? matching[0]?.toUntyped?.() ?? { resource: uri };
	const column = Array.isArray(columnAndOptions) ? columnAndOptions[0] : undefined;
	const preferredEditorId = id === 'default' ? CODE_EDITOR_ID : id;
	const descriptor = part.getEditorPaneChoices(input, { includeExplicit: true }).find(choice => choice.id === preferredEditorId);
	if (!descriptor) throw new RangeError(`No matching editor '${preferredEditorId}'`);
	const target = typeof column === 'number' && column > 0
		? columnToEditorGroup(part, accessor.get(IConfigurationService), column - 1)
		: column === -2 ? 'sideGroup' : source.id;
	if (target === 'sideGroup') source.focus();
	await part.openEditor(input, { preferredEditorId, pinned: true }, target === 'sideGroup' ? target : { groupId: target });
});

export const KEEP_EDITOR_COMMAND_ID = 'workbench.action.keepEditor';
export const PIN_EDITOR_COMMAND_ID = 'workbench.action.pinEditor';
export const UNPIN_EDITOR_COMMAND_ID = 'workbench.action.unpinEditor';
export const CLOSE_OTHER_EDITORS_IN_GROUP_COMMAND_ID = 'workbench.action.closeOtherEditors';

registerAction2(class KeepEditorAction extends Action2 {
	constructor() {
		super({
			id: KEEP_EDITOR_COMMAND_ID,
			title: localize2({ bundle: 'ash', key: 'workbench.keepEditor' }, 'Keep Open'),
			f1: true,
			precondition: ContextKeyExpr.and(EditorsVisibleContext.isEqualTo(true), EditorPartModalVisibleContext.isEqualTo(false), ActiveEditorPinnedContext.isEqualTo(false)),
			menu: { id: MenuId.EditorTitleContext, when: ActiveEditorPinnedContext.isEqualTo(false), group: '3_preview', order: 1 },
			keybinding: { primary: Keybinding.chord(logicalKey('k', { primaryKey: true }), logicalKey('Enter')) },
		});
	}

	override run(accessor: ServicesAccessor, ...args: readonly unknown[]): void {
		for (const { group, editors } of resolveCommandsContext(args, accessor.get(IEditorGroupsService)).groupedEditors) {
			for (const input of editors) {
				group.pinEditor(input);
			}
		}
	}
});

registerAction2(class PinEditorAction extends Action2 {
	constructor() {
		super({
			id: PIN_EDITOR_COMMAND_ID,
			title: localize2({ bundle: 'ash', key: 'workbench.pinEditor' }, 'Pin'),
			f1: true,
			precondition: ContextKeyExpr.and(EditorsVisibleContext.isEqualTo(true), EditorPartModalVisibleContext.isEqualTo(false), ActiveEditorStickyContext.isEqualTo(false)),
			menu: { id: MenuId.EditorTitleContext, when: ActiveEditorStickyContext.isEqualTo(false), group: '3_preview', order: 2 },
			keybinding: [
				{ primary: Keybinding.chord(logicalKey('k', { primaryKey: true }), logicalKey('Enter', { shiftKey: true })) },
				{ primary: Keybinding.single(logicalKey('Enter', { altKey: true })), when: EditorTabsFocusContext.isEqualTo(true) },
			],
		});
	}

	override run(accessor: ServicesAccessor, ...args: readonly unknown[]): void {
		for (const { group, editors } of resolveCommandsContext(args, accessor.get(IEditorGroupsService)).groupedEditors) {
			for (const input of editors) {
				group.stickEditor(input);
			}
		}
	}
});

registerAction2(class UnpinEditorAction extends Action2 {
	constructor() {
		super({
			id: UNPIN_EDITOR_COMMAND_ID,
			title: localize2({ bundle: 'ash', key: 'workbench.unpinEditor' }, 'Unpin'),
			f1: true,
			precondition: ContextKeyExpr.and(EditorsVisibleContext.isEqualTo(true), EditorPartModalVisibleContext.isEqualTo(false), ActiveEditorStickyContext.isEqualTo(true)),
			menu: { id: MenuId.EditorTitleContext, when: ActiveEditorStickyContext.isEqualTo(true), group: '3_preview', order: 2 },
			keybinding: [
				{ primary: Keybinding.chord(logicalKey('k', { primaryKey: true }), logicalKey('Enter', { shiftKey: true })) },
				{ primary: Keybinding.single(logicalKey('Enter', { altKey: true })), when: EditorTabsFocusContext.isEqualTo(true) },
			],
		});
	}

	override run(accessor: ServicesAccessor, ...args: readonly unknown[]): void {
		for (const { group, editors } of resolveCommandsContext(args, accessor.get(IEditorGroupsService)).groupedEditors) {
			for (const input of editors) {
				group.unstickEditor(input);
			}
		}
	}
});

registerAction2(class CloseOtherEditorsAction extends Action2 {
	constructor() {
		super({
			id: CLOSE_OTHER_EDITORS_IN_GROUP_COMMAND_ID,
			title: localize2({ bundle: 'ash', key: 'workbench.closeOtherEditors' }, 'Close Others'),
			f1: true,
			precondition: ContextKeyExpr.and(EditorsVisibleContext.isEqualTo(true), ContextKeyExpr.notEquals(EditorGroupEditorsCountContext.key, 1)),
			menu: { id: MenuId.EditorTitleContext, group: '1_close', order: 20 },
		});
	}

	override async run(accessor: ServicesAccessor, ...args: readonly unknown[]): Promise<void> {
		for (const { group, editors } of resolveCommandsContext(args, accessor.get(IEditorGroupsService)).groupedEditors) {
			for (const input of [...group.inputs]) {
				if (!editors.includes(input) && !group.isSticky(input) && !await group.closeEditor(input)) {
					return;
				}
			}
		}
	}
});

export const CLOSE_EDITORS_TO_THE_RIGHT_COMMAND_ID = 'workbench.action.closeEditorsToTheRight';
export const CLOSE_SAVED_EDITORS_COMMAND_ID = 'workbench.action.closeUnmodifiedEditors';
export const CLOSE_EDITORS_IN_GROUP_COMMAND_ID = 'workbench.action.closeEditorsInGroup';

for (const definition of [
	{ id: CLOSE_EDITORS_TO_THE_RIGHT_COMMAND_ID, key: 'workbench.closeEditorsToTheRight', title: localize2({ bundle: 'ash', key: 'workbench.closeEditorsToTheRight' }, 'Close to the Right').original, order: 30, precondition: ContextKeyExpr.and(EditorsVisibleContext.isEqualTo(true), ActiveEditorLastInGroupContext.isEqualTo(false), ContextKeyExpr.not(MultipleEditorsSelectedInGroupContext.key)) },
	{ id: CLOSE_SAVED_EDITORS_COMMAND_ID, key: 'workbench.closeSavedEditors', title: localize2({ bundle: 'ash', key: 'workbench.closeSavedEditors' }, 'Close Saved').original, order: 40, precondition: EditorsVisibleContext.isEqualTo(true) },
	{ id: CLOSE_EDITORS_IN_GROUP_COMMAND_ID, key: 'workbench.closeEditorsInGroup', title: localize2({ bundle: 'ash', key: 'workbench.closeEditorsInGroup' }, 'Close All in Group').original, order: 50, precondition: EditorsVisibleContext.isEqualTo(true) },
]) {
	registerAction2(class CloseEditorsInGroupAction extends Action2 {
		constructor() {
			super({
				id: definition.id,
				title: localize2({ bundle: 'ash', key: definition.key }, definition.title),
				f1: true,
				precondition: definition.precondition,
				menu: { id: MenuId.EditorTitleContext, group: '1_close', order: definition.order },
				keybinding: definition.id === CLOSE_EDITORS_IN_GROUP_COMMAND_ID
					? { primary: Keybinding.chord(logicalKey('k', { primaryKey: true }), logicalKey('w')) }
					: definition.id === CLOSE_SAVED_EDITORS_COMMAND_ID
						? { primary: Keybinding.chord(logicalKey('k', { primaryKey: true }), logicalKey('u')) }
						: undefined,
			});
		}

		override async run(accessor: ServicesAccessor, ...args: readonly unknown[]): Promise<void> {
			for (const { group, editors } of resolveCommandsContext(args, accessor.get(IEditorGroupsService)).groupedEditors) {
				if (definition.id === CLOSE_EDITORS_TO_THE_RIGHT_COMMAND_ID && editors.length !== 1) {
					continue;
				}
				const boundary = group.inputs.indexOf(editors[0]!);
				const targets = group.editors.filter(editor => {
					if (editor.isSticky) return false;
					if (definition.id === CLOSE_SAVED_EDITORS_COMMAND_ID) return !editor.isDirty;
					if (definition.id === CLOSE_EDITORS_TO_THE_RIGHT_COMMAND_ID) return editor.index > boundary;
					return true;
				});
				for (const { editor: input } of targets) {
					if (!await group.closeEditor(input)) return;
				}
			}
		}
	});
}
