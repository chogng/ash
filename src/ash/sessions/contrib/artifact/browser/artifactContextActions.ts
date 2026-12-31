import { Keybinding, logicalKey, resolveKeybinding, type KeybindingChord, type ResolvedKeybinding } from '../../../../base/common/keybindings.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { type IAction2Options, type MenuId, MenusRegistry } from '../../../../platform/actions/common/actions.js';
import type { ContextKeyExpression } from '../../../../platform/contextkey/common/contextkey.js';

interface ArtifactMenuTarget {
	readonly menu: MenuId;
	readonly when?: ContextKeyExpression;
	readonly order?: number;
}

// Clipboard events and editor-local key handlers must keep their native dispatch.
export interface ArtifactContextCommand extends IAction2Options {
	readonly nativeShortcut?: ResolvedKeybinding;
}

export const commentChord = logicalKey('m', { primaryKey: true, altKey: true });
export const commentKey = resolveKeybinding(Keybinding.single(commentChord));

export function registerArtifactCommentActions(
	{ menu, when, order = 0 }: ArtifactMenuTarget, action: IAction2Options, target: 'selection' | 'document' = 'selection',
): void {
	const command: ArtifactContextCommand = target === 'selection' && !action.keybinding ? { ...action, nativeShortcut: commentKey } : action;
	MenusRegistry.appendMenuItem(menu, { command, group: 'navigation', order, when });
}

export function registerArtifactAskActions({ menu, when, order = 1 }: ArtifactMenuTarget, command: IAction2Options): void {
	MenusRegistry.appendMenuItem(menu, { command, group: 'navigation', order, when });
}

export function registerArtifactLinkActions(
	{ menu, when, order = 0 }: ArtifactMenuTarget, command: IAction2Options, existing?: { submenu: MenuId; when: ContextKeyExpression | undefined; },
): void {
	const group = '1_state';
	MenusRegistry.appendMenuItem(menu, { command, group, order, when });
	if (existing) MenusRegistry.appendMenuItem(menu, {
		...existing, title: localize({ bundle: 'ash.artifacts', key: 'sheetLink' }, 'Link'), icon: Lxicon.link, group, order,
	});
}

const clipboard = {
	cut: { title: localize({ bundle: 'ash.artifacts', key: 'sheetCut' }, 'Cut'), icon: Lxicon.cut, key: 'x' },
	copy: { title: localize({ bundle: 'ash.artifacts', key: 'sheetCopy' }, 'Copy'), icon: Lxicon.copyLarge, key: 'c' },
	paste: { title: localize({ bundle: 'ash.artifacts', key: 'sheetPaste' }, 'Paste'), icon: Lxicon.paste, key: 'v' },
};

export type ArtifactClipboardOperation = keyof typeof clipboard;

interface ClipboardCommand extends Pick<IAction2Options, 'id' | 'precondition'> {
	/** A keyboard paste may accept external text even when no local copy is available. */
	readonly menuPrecondition?: ContextKeyExpression;
	readonly order?: number;
	readonly additionalMenu?: ArtifactMenuTarget;
}

export function registerArtifactClipboardActions(
	{ menu, when, keybinding }: ArtifactMenuTarget & { keybinding?: (chord: KeybindingChord) => IAction2Options['keybinding']; },
	commands: Partial<Record<ArtifactClipboardOperation, ClipboardCommand>>,
	register: (command: IAction2Options, operation: ArtifactClipboardOperation) => void,
): void {
	for (const [index, operation] of (['cut', 'copy', 'paste'] as const).entries()) {
		const options = commands[operation];
		if (!options) continue;
		const { id, precondition, menuPrecondition = precondition, order = index, additionalMenu } = options;
		const { title, icon, key } = clipboard[operation];
		const chord = logicalKey(key, { primaryKey: true });
		const command: ArtifactContextCommand = {
			id, title, icon, precondition: menuPrecondition,
			...keybinding ? { keybinding: keybinding(chord) } : { nativeShortcut: resolveKeybinding(Keybinding.single(chord)) },
		};
		MenusRegistry.appendMenuItem(menu, { command, group: '3_copy', order, when });
		if (additionalMenu) MenusRegistry.appendMenuItem(additionalMenu.menu, {
			command, group: '3_copy', order: additionalMenu.order ?? order, when: additionalMenu.when,
		});
		register({ ...command, precondition }, operation);
	}
}
