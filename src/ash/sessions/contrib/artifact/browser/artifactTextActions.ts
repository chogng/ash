import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { type IAction2Options, type ISubmenuItem, type MenuId, MenusRegistry } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr, type ContextKeyExpression, type IContextKeyService, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';

export const textMarks = {
	bold: localize({ bundle: 'ash.artifacts', key: 'bold' }, 'Bold'),
	italic: localize({ bundle: 'ash.artifacts', key: 'italic' }, 'Italic'),
	underline: localize({ bundle: 'ash.artifacts', key: 'underline' }, 'Underline'),
	strikethrough: localize({ bundle: 'ash.artifacts', key: 'strikethrough' }, 'Strikethrough'),
};

export type TextMark = keyof typeof textMarks;
export const textMarkNames = Object.keys(textMarks) as readonly TextMark[];
export const textList = new RawContextKey<string>('sessions.artifacts.text.list', '');
export const textAlignment = new RawContextKey<string>('sessions.artifacts.text.align', '');
export const textLinked = new RawContextKey<boolean>('sessions.artifacts.text.linked', false);

const markKey = (mark: TextMark) => 'sessions.artifacts.text.' + mark;

export function updateTextMarks(scope: IContextKeyService, active: (mark: TextMark) => boolean): void {
	for (const mark of textMarkNames) scope.setContext(markKey(mark), active(mark));
}

export interface TextMenu {
	readonly menu: MenuId;
	readonly contextMenu?: MenuId;
	readonly when: ContextKeyExpression;
	readonly editable: ContextKeyExpression;
}

/** Register once per editor type. The host keeps its command IDs and resolves the originating instance. */
export function registerTextMarks(
	{ menu, when, editable, group = 'navigation_1', decorationTitle = localize('sessions.design.textDecoration', 'Decoration') }:
		TextMenu & { readonly group?: string; readonly decorationTitle?: string; },
	ids: Record<TextMark, string>,
	register: (desc: IAction2Options, mark: TextMark, order: number) => void,
): void {
	MenusRegistry.appendMenuItem(menu, {
		submenu: Menus.ArtifactTextDecoration, icon: Lxicon.underline, group, order: 3, when,
		title: decorationTitle,
		isSplitButton: true,
	});
	for (const [index, mark] of textMarkNames.entries()) {
		const decoration = mark === 'underline' || mark === 'strikethrough';
		register({
			id: ids[mark], title: textMarks[mark], icon: Lxicon[mark],
			precondition: editable, toggled: ContextKeyExpr.equals(markKey(mark), true),
			menu: { id: decoration ? Menus.ArtifactTextDecoration : menu, group: decoration ? 'navigation' : group, order: index + 1, when },
		}, mark, index);
	}
}

const listChoices = {
	bullet: { title: localize({ bundle: 'ash.docs', key: 'bulletedList' }, 'Bulleted list'), icon: Lxicon.listUnordered },
	number: { title: localize({ bundle: 'ash.docs', key: 'numberedList' }, 'Numbered list'), icon: Lxicon.listOrdered },
};

function registerTextSubmenu(target: TextMenu, item: ISubmenuItem, order: number): void {
	MenusRegistry.appendMenuItem(target.menu, { ...item, when: target.when });
	if (target.contextMenu) MenusRegistry.appendMenuItem(target.contextMenu, { ...item, group: '2_organize', order, when: target.when });
}

export function registerTextLists(
	target: TextMenu, ids: Record<keyof typeof listChoices, string>,
	register: (desc: IAction2Options, value: keyof typeof listChoices) => void,
): void {
	const { when, editable } = target;
	registerTextSubmenu(target, {
		submenu: Menus.ArtifactTextList, title: localize({ bundle: 'ash.docs', key: 'lists' }, 'Lists'), icon: Lxicon.listUnordered,
		group: 'navigation_2', order: 0,
	}, 2);
	for (const value of ['bullet', 'number'] as const) {
		register({
			id: ids[value], ...listChoices[value], precondition: editable, toggled: textList.isEqualTo(value),
			menu: { id: Menus.ArtifactTextList, group: 'navigation', order: value === 'bullet' ? 1 : 2, when },
		}, value);
	}
}

export function registerTextStyle(target: TextMenu): void {
	registerTextSubmenu(target, {
		submenu: Menus.ArtifactTextStyle, title: localize({ bundle: 'ash.docs', key: 'textStyle' }, 'Text style'), icon: Lxicon.font,
		group: 'navigation_1', order: 0,
	}, 0);
}

export function registerTextColor(target: TextMenu): void {
	registerTextSubmenu(target, {
		submenu: Menus.ArtifactTextColor, title: localize('sessions.design.textColor', 'Text color'), icon: Lxicon.textColor,
		group: 'navigation_1', order: 5,
	}, 1);
}

export function registerTextComment({ menu, when, editable }: TextMenu, id: string, register: (desc: IAction2Options) => void): void {
	register({
		id, title: localize({ bundle: 'ash.docs', key: 'addComment' }, 'Add comment'), icon: Lxicon.shapeComment,
		menu: { id: menu, group: 'navigation_3', order: 0, when }, precondition: editable,
	});
}

export const horizontalTextAlignments = [
	['left', localize({ bundle: 'ash.artifacts', key: 'alignLeft' }, 'Left'), Lxicon.alignLeft],
	['center', localize({ bundle: 'ash.artifacts', key: 'alignCenter' }, 'Center'), Lxicon.alignCenter],
	['right', localize({ bundle: 'ash.artifacts', key: 'alignRight' }, 'Right'), Lxicon.alignRight],
] as const;

export const paragraphAlignments = [...horizontalTextAlignments, ['justify', localize('sessions.design.textJustify', 'Justify'), Lxicon.menuLarge]] as const;

export function registerTextAlignment(
	{ menu, when, editable }: TextMenu, prefix: string,
	register: (desc: IAction2Options, value: 'left' | 'center' | 'right' | 'justify') => void,
): void {
	MenusRegistry.appendMenuItem(menu, {
		submenu: Menus.ArtifactTextAlignment, title: localize('sessions.design.textAlign', 'Text alignment'),
		icon: Lxicon.alignLeft, group: 'navigation_2', order: 1, when,
	});
	for (const [order, [value, title, icon]] of paragraphAlignments.entries()) {
		register({
			id: prefix + value, title, icon, precondition: editable, toggled: textAlignment.isEqualTo(value),
			menu: { id: Menus.ArtifactTextAlignment, group: 'navigation', order, when },
		}, value);
	}
}
