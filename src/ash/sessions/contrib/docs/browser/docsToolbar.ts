import { docsChatTarget } from './documentActions.js';
import { artifactEmailLinkProvider, ArtifactLinkTargetRegistry } from '../../artifact/common/artifactLinkTargets.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { ArtifactLinkProperties } from '../../artifact/browser/artifactProperties.js';
import { ArtifactKindContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { Action2, type IAction2Options, IMenuService, MenuId, MenuItemAction, MenusRegistry, registerAction2, SubmenuItemAction } from '../../../../platform/actions/common/actions.js';
import { MenuEntryActionViewItem } from '../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { IInstantiationService, type ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import type { IContextMenuProvider } from '../../../../base/browser/contextmenu.js';
import { DropdownMenuActionViewItem } from '../../../../base/browser/ui/dropdown/dropdownMenuActionViewItem.js';
import { registerTextColor, registerTextComment, registerTextLists, registerTextMarks, registerTextStyle, textLinked, textList, updateTextMarks } from '../../artifact/browser/artifactTextActions.js';
import type { ArkdownImage } from '../../../../workbench/contrib/markdown/browser/arkdown/arkdownImage.js';
import { isArtifactWebLink } from '../../artifact/common/artifactWebLink.js';
import { registerArtifactLinkCommands, runArtifactLinkCommand, textLinkPlacement, type LinkOperation } from '../../artifact/browser/artifactLinkCommands.js';
import { registerArtifactAskActions, registerArtifactClipboardActions, registerArtifactCommentActions } from '../../artifact/browser/artifactContextActions.js';
import { artifactFloatingToolbarOptions } from '../../artifact/browser/artifactToolbarActions.js';
import { Separator, type IAction } from '../../../../base/common/actions.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import type { Icon } from '../../../../base/common/icon.js';
import { IEditorPart } from '../../../../workbench/browser/parts/editor/editorPart.js';
import { Keybinding, logicalKey, physicalKey, resolveKeybinding } from '../../../../base/common/keybindings.js';
import { colorCssVariable } from '../../../../platform/theme/common/colorUtils.js';
import { arkdownTextColors } from '../../../../workbench/contrib/markdown/browser/arkdown/arkdownRuntime.js';
import { docsTextColorIds } from '../../../../workbench/contrib/markdown/browser/arkdown/arkdownColors.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { localize, localize2 } from '../../../../nls.js';
import { ChatAIDisabledSettingId } from '../../../../platform/chat/common/chatSettings.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IDialogService, IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { basename } from '../../../../base/common/resources.js';
import { checkDocsImageSize, readArkdownImage } from '../../../../workbench/contrib/markdown/browser/arkdown/arkdownImages.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { appendArtifactToChatDraft } from '../../artifact/browser/artifactConversationActions.js';
import { IAgentWindowService } from '../../../../workbench/services/sessions/common/agentWindowService.js';
import type { IFloatingToolbarOptions } from '../../../../platform/actions/browser/floatingToolbar.js';
import { ToolBarMenu, type IToolBarAction } from '../../../../platform/actions/browser/toolbar.js';
import { checklistIcon, tableIcon } from './docsIcons.js';
import { parseDocsDropdown, writeDocsDropdown } from '../../../../workbench/contrib/markdown/common/arkdownDropdown.js';
import type { ArkdownEditorPane } from '../../../../workbench/contrib/markdown/browser/arkdown/arkdownEditorPane.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import type { ArkdownEditor, ArkdownTextShortcut } from '../../../../workbench/contrib/markdown/browser/arkdown/arkdownEditor.js';
import { docsFontOptions, docsTypographyLabel } from './docsPropertiesView.js';
import { ActionViewItem } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { MenuActionViewItem, type MenuActionViewItemOptions, SubmenuMenuActionViewItem } from '../../../../base/browser/ui/menu/menu.js';

export interface DocsSelectionAction extends IToolBarAction {
	readonly section?: boolean;
	readonly ariaDescription?: string;
}

class DocsMenuSectionView extends ActionViewItem {
	constructor(action: IAction) { super(action); }
	render(container: HTMLElement): void {
		container.classList.add('ash-docs-menu-section');
		container.setAttribute('role', 'presentation');
		container.textContent = this.action.label;
	}
	setTabbable(): void { }
}

/** The document and selection menus share section labels and accessible group descriptions. */
export function getDocsMenuActionViewItem(action: IAction, options: MenuActionViewItemOptions): ActionViewItem | undefined {
	if (action instanceof ToolBarMenu && action.id === 'sessions.docs.colors') {
		return new SubmenuMenuActionViewItem(action, {
			...options,
			submenuOptions: { ...options.submenuOptions, submenuClassName: 'ash-artifact-menu ash-docs-format-menu ash-docs-palette-menu' },
		});
	}
	if (action.id === 'sessions.docs.increaseIndent' || action.id === 'sessions.docs.decreaseIndent') {
		const keybinding = resolveKeybinding(Keybinding.single(physicalKey('Tab', { shiftKey: action.id === 'sessions.docs.decreaseIndent' })));
		return new MenuActionViewItem(action, { ...options, keybinding, getKeyBinding: () => keybinding });
	}
	const item = action as DocsSelectionAction;
	if (item.section) return new DocsMenuSectionView(action);
	if (item.ariaDescription) return new MenuActionViewItem(action, { ...options, ariaDescription: item.ariaDescription });
	return undefined;
}

const docsLinks = new ArtifactLinkTargetRegistry<ArkdownEditor>();

function docsLinkTargets(widget: ArkdownEditor) {
	return docsLinks.getTargets(widget, localize('sessions.artifacts.links.searchHeadings', 'Paste a link or search headings'));
}

const markCommands = {
	bold: 'arkdown.editor.bold', italic: 'arkdown.editor.italic', underline: 'sessions.docs.underline', strikethrough: 'sessions.docs.strikethrough',
};
const textCommands = {
	...markCommands, comment: 'sessions.docs.addComment',
	bullet: 'sessions.docs.bulletedList', ordered: 'sessions.docs.numberedList', task: 'sessions.docs.checklist',
	increase: 'sessions.docs.increaseIndent', decrease: 'sessions.docs.decreaseIndent',
};
const headingCommand = (level: number) => level ? 'sessions.docs.heading' + level : 'sessions.docs.paragraph';
const docs = ArtifactKindContext.isEqualTo('docs');
const available = new RawContextKey<boolean>('sessions.docs.available', false);
const rich = new RawContextKey<boolean>('sessions.docs.rich', false);
const writable = new RawContextKey<boolean>('sessions.docs.writable', false);
const insert = new RawContextKey<boolean>('sessions.docs.canInsert', false);
const ask = new RawContextKey<boolean>('sessions.docs.canAsk', false);
const wide = new RawContextKey<boolean>('sessions.docs.wide', false);
const textSelection = new RawContextKey<boolean>('sessions.docs.textSelection', false);
const imageSelection = new RawContextKey<boolean>('sessions.docs.linkableImage', false);
const imageLinked = new RawContextKey<boolean>('sessions.docs.imageLinked', false);
const imageContext = new MenuId('sessions.docs.imageContext');
const imageToolbar = new MenuId('sessions.docs.imageToolbar');
const linkProperties = new MenuId('sessions.docs.imageProperties');
const linkableText = new RawContextKey<boolean>('sessions.docs.linkableText', false);
const inlineCode = new RawContextKey<boolean>('sessions.docs.inlineCode', false);
const heading = new RawContextKey<number>('sessions.docs.heading', 0);
const increaseIndent = new RawContextKey<boolean>('sessions.docs.increaseIndent', false);
const decreaseIndent = new RawContextKey<boolean>('sessions.docs.decreaseIndent', false);
const selectingText = ContextKeyExpr.and(docs, textSelection.isEqualTo(true))!;
const formatText = ContextKeyExpr.and(selectingText, writable.isEqualTo(true))!;
const editable = ContextKeyExpr.and(writable.isEqualTo(true), insert.isEqualTo(true))!;
const more = new MenuId('sessions.docs.more');
const documentActions = new MenuId('sessions.docs.documentActions');
const typography = new MenuId('sessions.docs.typography');
const typographyTitle = localize2({ bundle: 'ash.docs', key: 'typography' }, 'Typography');

/** Commands receive the originating pane, including when invoked from overflow. */
export class DocsToolbar extends Disposable {
	private readonly available;
	private readonly rich;
	private readonly writable;
	private readonly insert;
	private readonly ask;
	private readonly wide;
	private formatting?: ReturnType<ArkdownEditor['getSelectionFormatting']>;

	constructor(
		private readonly editor: ArkdownEditorPane,
		private readonly getTitle: () => string,
		private readonly showComments: () => void,
		@IDialogService private readonly dialogs: IDialogService,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IAgentWindowService private readonly entries: IAgentWindowService,
		@IConfigurationService private readonly configuration: IConfigurationService,
		@INotificationService private readonly notifications: INotificationService,
		@IFileDialogService private readonly fileDialogs: IFileDialogService,
		@IFileService private readonly files: IFileService,
		@IContextKeyService private readonly scope: IContextKeyService,
		@IMenuService private readonly menus: IMenuService,
	) {
		super();
		this.available = available.bindTo(scope);
		this.rich = rich.bindTo(scope);
		this.writable = writable.bindTo(scope);
		this.insert = insert.bindTo(scope);
		this.ask = ask.bindTo(scope);
		this.wide = wide.bindTo(scope);
		this._register(configuration.onDidChangeConfiguration(event => { if (event.affectsConfiguration(ChatAIDisabledSettingId)) this.update(); }));
	}

	static registerActions(): void {
		MenusRegistry.appendMenuItem(Menus.ArtifactFloatingToolbar, { submenu: typography, title: typographyTitle, icon: Lxicon.font, group: 'navigation_1', order: 0, when: docs });
		function action(desc: IAction2Options, run: (editor: DocsToolbar, widget: ArkdownEditor) => unknown): void {
			registerAction2(class extends Action2 {
				constructor() { super(desc); }
				override async run(accessor: ServicesAccessor, pane?: { docsToolbar: DocsToolbar; image?: ArkdownImage; }): Promise<void> {
					const active = !pane && desc.keybinding ? accessor.get(IEditorPart).activePane : undefined;
					const owner = pane?.docsToolbar ?? (active && 'docsToolbar' in active ? active.docsToolbar : undefined);
					if (!(owner instanceof DocsToolbar) || owner.isDisposed || !owner.scope.contextMatchesRules(desc.precondition)) return;
					const widget = owner.editor.getControl();
					if (!widget || widget.isDisposed || pane?.image && pane.image !== widget.selectedImage) return;
					try { await run(owner, widget); }
					catch (error) { if (!isCancellationError(error)) owner.notifications.error(error instanceof Error ? error : String(error)); }
				}
			});
		}
		docsLinks.register({ ...artifactEmailLinkProvider, when: widget => !widget.selectedImage });
		docsLinks.register({
			id: 'docs.headings', label: localize('sessions.artifacts.links.headings', 'Headings'), order: 10,
			provide: widget => widget.headings.entries.map(heading => {
				const href = '#' + (heading.id ?? heading.slug);
				return {
					href, label: heading.label, description: '#' + heading.slug,
					icon: [Lxicon.heading1, Lxicon.heading2, Lxicon.heading3][heading.level - 1] ?? Lxicon.fileText,
					aliases: ['#' + heading.slug, '#' + encodeURIComponent(heading.slug)],
					open: () => widget.revealHeading(href),
				};
			}),
		});
		const registerLink = (kind: 'image' | 'text') => (command: IAction2Options, operation: LinkOperation) => action(command, (owner, widget) => {
			if (kind === 'text') widget.syncTextSelection();
			const target = kind === 'image' ? owner.imageLink : widget.selectedTextLink;
			if (!target) return;
			return runArtifactLinkCommand(owner.instantiation, operation, docsLinkTargets(widget), {
				href: target.url, setLink: target.setLink, focus: target.focus, anchor: operation === 'edit' ? widget.getSelectionBounds() : undefined,
				isCurrent: () => target.isCurrent() && !owner.isDisposed && owner.editor.isVisible() && widget === owner.editor.getControl() &&
					owner.scope.contextMatchesRules(command.precondition),
			});
		});
		const shortcut = Keybinding.single(logicalKey('k', { primaryKey: true }));
		const image = ContextKeyExpr.and(docs, imageSelection.isEqualTo(true))!;
		const editImage = ContextKeyExpr.and(image, writable.isEqualTo(true))!;
		registerArtifactLinkCommands({
			prefix: 'sessions.docs.image', contexts: [imageContext], toolbar: imageToolbar, properties: linkProperties,
			available: image, editable: editImage, toolbarVisible: editImage, linked: imageLinked,
			keybinding: { primary: shortcut, when: editImage, priority: 1100 },
		}, registerLink('image'));
		const linkText = ContextKeyExpr.and(docs, linkableText.isEqualTo(true))!;
		const editTextLink = ContextKeyExpr.and(linkText, writable.isEqualTo(true))!;
		registerArtifactLinkCommands({
			prefix: 'sessions.docs', contexts: [Menus.DocsTextContext], toolbarPlacement: textLinkPlacement, toolbar: Menus.DocsSelectionToolbar, properties: linkProperties,
			available: linkText, editable: editTextLink, toolbarVisible: selectingText, linked: textLinked,
			keybinding: { primary: shortcut, when: editTextLink, priority: 1100 },
		}, registerLink('text'));
		const document = { menu: Menus.DocsContext, when: docs };
		const text = { menu: Menus.DocsTextContext, when: selectingText };
		MenusRegistry.appendMenuItem(document.menu, { submenu: typography, title: typographyTitle, icon: Lxicon.font, group: '1_state', order: 0, when: docs });
		MenusRegistry.appendMenuItem(document.menu, {
			submenu: more, title: localize({ bundle: 'ash.docs', key: 'more' }, 'More'), icon: Lxicon.ellipsisLarge, group: '2_organize', order: 5, when: docs,
		});
		const menu = Menus.DocsSelectionToolbar;
		const target = { menu, contextMenu: text.menu, when: selectingText, editable: formatText };
		registerTextMarks(target, markCommands, (desc, mark, order) => {
			const supportsCaret = mark === 'bold' || mark === 'italic';
			const command = supportsCaret ? { ...desc, precondition: writable.isEqualTo(true) } : desc;
			if (supportsCaret) MenusRegistry.appendMenuItem(document.menu, { command, group: '1_state', order: order + 1, when: docs });
			MenusRegistry.appendMenuItem(text.menu, { command, group: '1_state', order: order + 1, when: selectingText });
			action(command, (_, widget) => {
				if (mark === 'underline') widget.toggleUnderline();
				else widget.format(({ bold: '**', italic: '_', strikethrough: '~~' } as const)[mark]);
			});
		});
		registerTextStyle({ ...target, when: ContextKeyExpr.and(selectingText, insert.isEqualTo(true))! });
		registerTextColor(target);
		registerTextComment(target, textCommands.comment, desc => {
			registerArtifactCommentActions(text, desc);
			action(desc, (_, widget) => widget.requestComment());
		});
		registerArtifactClipboardActions(text, {
			cut: { id: 'sessions.docs.cut', precondition: ContextKeyExpr.and(formatText, editable) },
			copy: { id: 'sessions.docs.copy', precondition: selectingText },
			paste: { id: 'sessions.docs.paste', precondition: editable, additionalMenu: document },
		}, (desc, operation) => {
			action(desc, (owner, widget) => widget.useTextClipboard(operation, undefined, () => !owner.isDisposed && owner.editor.getControl() === widget && owner.editor.isVisible()));
		});
		action({
			id: 'sessions.docs.inlineCode', title: localize({ bundle: 'ash.docs', key: 'inlineCode' }, 'Inline code'), icon: Lxicon.bracket,
			precondition: formatText, toggled: inlineCode.isEqualTo(true), menu: [
				{ id: menu, group: 'navigation_1', order: 4, when: selectingText },
				{ id: text.menu, group: '1_state', order: 5, when: selectingText },
			],
		}, (_, widget) => widget.format('`'));
		for (const [level, icon] of [Lxicon.text, Lxicon.heading1, Lxicon.heading2, Lxicon.heading3].entries()) {
			action({
				id: headingCommand(level), icon,
				title: level ? localize({ bundle: 'ash.docs', key: 'heading' }, 'Heading {0}', level) : localize({ bundle: 'ash.docs', key: 'paragraph' }, 'Paragraph'),
				precondition: editable, toggled: heading.isEqualTo(level),
				menu: { id: Menus.ArtifactTextStyle, group: 'navigation', order: level, when: selectingText },
			}, (_, widget) => widget.setHeading(level));
		}
		for (const direction of ['increase', 'decrease'] as const) {
			const increase = direction === 'increase';
			action({
				id: textCommands[direction], icon: increase ? Lxicon.arrowRight : Lxicon.arrowLeft,
				title: increase ? localize({ bundle: 'ash.docs', key: 'increaseIndent' }, 'Increase indent') : localize({ bundle: 'ash.docs', key: 'decreaseIndent' }, 'Decrease indent'),
				precondition: ContextKeyExpr.and(editable, (increase ? increaseIndent : decreaseIndent).isEqualTo(true)),
				menu: { id: Menus.ArtifactTextList, group: 'indent', order: increase ? 1 : 2, when: selectingText },
			}, (_, widget) => widget.indentList(direction));
		}
		function register(id: string, title: IAction2Options['title'], icon: Icon | undefined, menu: IAction2Options['menu'],
			run: (editor: DocsToolbar, widget: ArkdownEditor) => unknown, precondition = editable, toggled?: IAction2Options['toggled']): void {
			action({ id: 'sessions.docs.' + id, title, icon, precondition, toggled, menu }, run);
		}
		const insertion = (order: number) => [
			{ id: Menus.ArtifactFloatingToolbar, group: 'navigation_1', order, when: docs },
			{ id: document.menu, group: '2_organize', order, when: docs },
		];
		const overflow = (toolbarGroup: string, order: number, group: string, contextOrder = order) => [
			{ id: Menus.ArtifactFloatingToolbar, group: toolbarGroup, order, when: docs },
			{ id: more, group, order: contextOrder, when: docs },
		];
		register('table', localize2({ bundle: 'ash.docs', key: 'insertTable' }, 'Insert table'), tableIcon, insertion(1),
			(_, widget) => widget.insertBlock('|  |  |  |\n| --- | --- | --- |\n|  |  |  |\n|  |  |  |'));
		register('image', localize2({ bundle: 'ash.docs', key: 'insertImage' }, 'Insert image'), Lxicon.imageSimple, insertion(2), owner => owner.insertImage());
		register('checklist', localize2({ bundle: 'ash.docs', key: 'checklist' }, 'Checklist'), checklistIcon, insertion(3), (_, widget) => widget.setListKind('task'));
		register('dropdown', localize2({ bundle: 'ash.docs', key: 'insertDropdown' }, 'Insert dropdown'), Lxicon.dropdown, insertion(4), owner => owner.insertDropdown());
		const comments = { id: 'sessions.docs.comments', title: localize2({ bundle: 'ash.docs', key: 'comments' }, 'Comments'), icon: Lxicon.shapeComment, precondition: available.isEqualTo(true) };
		registerArtifactCommentActions(document, comments, 'document');
		action(comments, owner => owner.showComments());
		const askCommand = {
			id: 'sessions.docs.askAsh', title: localize2({ bundle: 'ash.docs', key: 'askAsh' }, 'Ask Ash'), icon: Lxicon.chat,
			precondition: ask.isEqualTo(true), menu: { id: Menus.ArtifactFloatingToolbar, group: 'navigation_1', order: 6, when: docs },
		};
		registerArtifactAskActions(document, askCommand);
		registerArtifactAskActions(text, askCommand);
		action(askCommand, owner => owner.askAsh());
		const documentPlacement = (order: number) => [documentActions, document.menu].map(id => ({ id, group: '4_manage', order, when: docs }));
		action({
			id: 'arkdown.editor.toggleMode', title: localize({ bundle: 'ash.arkdown', key: 'showSource' }, 'Show Markdown source'),
			icon: Lxicon.bracket, menu: documentPlacement(0), precondition: available.isEqualTo(true),
			toggled: { condition: rich.isEqualTo(false), title: localize({ bundle: 'ash.arkdown', key: 'showDocument' }, 'Show document'), icon: Lxicon.fileText },
		}, owner => owner.editor.setMode(owner.editor.getControl()?.getMode() === 'rich' ? 'markdown' : 'rich'));
		register('discussion', localize({ bundle: 'ash.docs', key: 'discussion' }, 'Discuss document'), Lxicon.commentSession,
			documentPlacement(1), owner => owner.entries.setConversationVisible(true), available.isEqualTo(true));
		registerTextLists({ ...target, editable }, {
			bullet: textCommands.bullet, number: textCommands.ordered,
		}, (desc, value) => {
			const order = value === 'bullet' ? 1 : 2;
			MenusRegistry.appendMenuItem(Menus.ArtifactFloatingToolbar, { command: desc, group: 'more_1', order, when: docs });
			MenusRegistry.appendMenuItem(more, { command: desc, group: '1_state', order, when: docs });
			action(desc, (_, widget) => widget.setListKind(value === 'bullet' ? 'bullet' : 'ordered'));
		});
		// Insertion is stateless. Only the selection menu checks the current list kind.
		MenusRegistry.appendMenuItem(Menus.ArtifactTextList, {
			command: { id: textCommands.task, title: localize({ bundle: 'ash.docs', key: 'checklist' }, 'Checklist'), icon: checklistIcon, precondition: editable, toggled: textList.isEqualTo('task') },
			group: 'navigation', order: 3, when: selectingText,
		});
		register('codeBlock', localize2({ bundle: 'ash.docs', key: 'codeBlock' }, 'Code block'), Lxicon.code, overflow('more_2', 1, '2_organize'), (_, widget) => widget.insertBlock('```\n\n```'));
		register('divider', localize2({ bundle: 'ash.docs', key: 'divider' }, 'Divider'), Lxicon.remove, overflow('more_2', 2, '2_organize'), (_, widget) => widget.insertBlock('---'));
		register('date', localize2({ bundle: 'ash.docs', key: 'date' }, 'Date'), Lxicon.calendarLarge, overflow('more_3', 1, '2_organize', 3), (_, widget) => widget.insertBlock(new Date().toLocaleDateString()));
		register('pageWidth', localize2({ bundle: 'ash.docs', key: 'makePageWide' }, 'Make page wide'), Lxicon.arrowSwap, overflow('more_4', 1, '4_manage'), (_, widget) => widget.togglePageWidth(), rich.isEqualTo(true),
			{ condition: wide.isEqualTo(true), title: localize2({ bundle: 'ash.docs', key: 'makePageNarrow' }, 'Make page narrow') });
	}

	createLinkProperties(container: HTMLElement, title: string) {
		container.setAttribute('data-arkdown-selection-controls', '');
		return this.instantiation.createInstance(ArtifactLinkProperties, container, linkProperties, title, this.scope, { docsToolbar: this });
	}

	get imageLink() {
		const link = this.editor.getControl()?.selectedImageLink;
		return link && (link.url === undefined || link.url.startsWith('#') || isArtifactWebLink(link.url)) ? link : undefined;
	}

	get selectedLink() {
		const widget = this.editor.getControl();
		if (!widget) return;
		const selection = widget.selectedImage ? this.imageLink : widget.selectedTextLink;
		if (selection) return { label: selection.url && docsLinkTargets(widget).label(selection.url) };
	}

	imageActions(image: ArkdownImage) {
		this.update();
		const actions = (menu: MenuId) => this.menus.getMenuActions(menu, { arg: { docsToolbar: this, image } }, this.scope).flatMap(([, actions]) => actions);
		return { primary: actions(imageToolbar)[0], more: actions(imageContext) };
	}

	runTextShortcut(widget: ArkdownEditor, shortcut: ArkdownTextShortcut): boolean {
		if (this.isDisposed || widget !== this.editor.getControl() || widget.hasTableSelection || widget.selectedImage) return false;
		if (typeof shortcut === 'object' && shortcut.heading > 3) return false;
		widget.syncTextSelection();
		if (!widget.hasTextSelection && (shortcut === 'comment' || shortcut === 'underline' || shortcut === 'increase' || shortcut === 'decrease')) return false;
		this.update();
		const id = typeof shortcut === 'object' ? headingCommand(shortcut.heading) : textCommands[shortcut];
		void this.instantiation.get(ICommandService).executeCommand(id, { docsToolbar: this });
		return true;
	}

	update(): void {
		const widget = this.editor.getControl();
		const rich = widget?.getMode() === 'rich';
		const image = widget?.selectedImage;
		this.scope.bufferChangeEvents(() => {
			this.available.set(!!widget);
			this.rich.set(rich);
			this.writable.set(rich && !this.editor.isReadonly);
			this.insert.set(!!widget && !widget.hasTableSelection && !image);
			const link = image && this.imageLink;
			const textLink = rich && !image && widget?.selectedTextLink;
			this.scope.setContext(linkableText.key, !!textLink);
			this.scope.setContext(textLinked.key, !!textLink && !!textLink.url);
			this.scope.setContext(imageSelection.key, !!link);
			this.scope.setContext(imageLinked.key, !!link?.url);
			this.ask.set(!!widget && !image && this.configuration.getValue<boolean>(ChatAIDisabledSettingId) !== true);
			this.wide.set(!!widget?.isPageWide);
			const formatting = rich && !image ? widget.getSelectionFormatting() : undefined;
			const selected = !!formatting && !!(widget?.hasTextSelection || widget?.hasTableSelection);
			this.formatting = formatting;
			this.scope.setContext(textSelection.key, selected);
			this.scope.setContext(textList.key, formatting?.list === 'ordered' ? 'number' : formatting?.list ?? '');
			this.scope.setContext(heading.key, formatting?.heading ?? 0);
			this.scope.setContext(inlineCode.key, !!formatting?.code);
			updateTextMarks(this.scope, mark => !!formatting?.[mark]);
			this.scope.setContext(increaseIndent.key, selected && !!widget?.canIndentList('increase'));
			this.scope.setContext(decreaseIndent.key, selected && !!widget?.canIndentList('decrease'));
		});
	}

	toolbarOptions(provider: IContextMenuProvider): Partial<IFloatingToolbarOptions> {
		return {
			toolbarOptions: artifactFloatingToolbarOptions,
			menuOptions: { shouldForwardArgs: true, preserveEmptySubmenus: true },
			contextMenuProvider: provider,
			responsiveBehavior: {
				overflowsLast: item => item.id.startsWith('sessions.docs.') || item instanceof SubmenuItemAction && item.item.submenu === typography,
				getOverflowAction: item => item instanceof SubmenuItemAction && item.item.submenu === typography ? this.typographyMenu() : item,
			},
			actionViewItemProvider: (item, options) => {
				if (item instanceof SubmenuItemAction && item.item.submenu === typography) {
					return new DropdownMenuActionViewItem(this.typographyMenu(), () => this.typographyMenu().actions, provider, { ...options, iconOnly: true, compactIndicator: true });
				}
				if (item instanceof MenuItemAction && item.id === 'sessions.docs.askAsh') {
					return new MenuEntryActionViewItem(item, { ...options, iconOnly: false, buttonPresentation: 'secondary' });
				}
				return undefined;
			},
		};
	}

	resolveContextSubmenu(item: SubmenuItemAction): IAction | undefined {
		return item.item.submenu === typography ? this.typographyMenu() : this.selectionControl(item.item.submenu);
	}

	getDocumentActions(): readonly IAction[] {
		return this.menus.getMenuActions(documentActions, { arg: { docsToolbar: this } }, this.scope).flatMap(([, actions]) => actions);
	}

	get paletteState(): string {
		const state = this.formatting;
		return [state?.textColor, state?.highlight, state?.mixedHighlight].join('/');
	}

	selectionControl(menu: MenuId): ToolBarMenu | undefined {
		if (menu !== Menus.ArtifactTextColor) return undefined;
		const widget = this.editor.getControl();
		const formatting = this.formatting;
		const format = (id: string, label: string, icon: Icon, run: () => unknown, checked?: boolean): IToolBarAction => ({
			id: `sessions.docs.${id}`, label, tooltip: label, icon, enabled: !!widget && !this.editor.isReadonly, checked,
			run: async () => {
				if (this.isDisposed || !widget || widget.isDisposed || this.editor.getControl() !== widget || !this.scope.contextMatchesRules(formatText)) return;
				try { await run(); }
				catch (error) { if (!isCancellationError(error)) this.notifications.error(error instanceof Error ? error : String(error)); }
			},
		});
		const enabled = !!widget && !this.editor.isReadonly;
		const section = (id: string, label: string): DocsSelectionAction => ({ id, label, tooltip: label, enabled: false, section: true, run: () => undefined });
		const palette: readonly DocsSelectionAction[] = [
			section('sessions.docs.textSection', localize({ bundle: 'ash.docs', key: 'textSection' }, 'Text')),
			format('defaultTextColor', localize({ bundle: 'ash.docs', key: 'defaultColor' }, 'Default'), Lxicon.primitiveSquareFilled, () => widget?.setTextColor(undefined), formatting?.textColor === undefined),
			...arkdownTextColors.map(color => ({
				...format(`color.${color}`, {
					red: localize({ bundle: 'ash.docs', key: 'red' }, 'Red'),
					yellow: localize({ bundle: 'ash.docs', key: 'yellow' }, 'Yellow'),
					green: localize({ bundle: 'ash.docs', key: 'green' }, 'Green'),
					teal: localize({ bundle: 'ash.docs', key: 'teal' }, 'Teal'),
					purple: localize({ bundle: 'ash.docs', key: 'purple' }, 'Purple'),
				}[color], Lxicon.primitiveSquareFilled, () => widget?.setTextColor(color), formatting?.textColor === color),
				iconColor: `var(${colorCssVariable(docsTextColorIds[color])})`,
			})),
			new Separator(),
			section('sessions.docs.highlightSection', localize({ bundle: 'ash.docs', key: 'highlightSection' }, 'Highlight')),
			{ ...format('noHighlight', localize({ bundle: 'ash.docs', key: 'noHighlight' }, 'No highlight'), Lxicon.primitiveSquare, () => widget?.setHighlight(false), !formatting?.highlight && !formatting?.mixedHighlight), class: 'ash-docs-no-highlight' },
			{ ...format('yellowHighlight', localize({ bundle: 'ash.docs', key: 'yellow' }, 'Yellow'), Lxicon.primitiveSquareFilled, () => widget?.setHighlight(true), formatting?.highlight), iconColor: 'var(--ash-sessions-docs-highlightBackground)' },
		];
		let group = '';
		const describedPalette = palette.map(action => {
			if (action.section) group = action.label;
			return action instanceof Separator || action.section ? action : { ...action, ariaDescription: group };
		});
		return new ToolBarMenu('sessions.docs.colors', localize({ bundle: 'ash.docs', key: 'textAndHighlight' }, 'Text color and highlight'), describedPalette, Lxicon.symbolColor, { enabled });
	}

	private typographyMenu(): ToolBarMenu {
		const widget = this.editor.getControl();
		const action = (id: string, label: string, icon: Icon | undefined, run: () => unknown, enabled: boolean, checked?: boolean): IToolBarAction => ({
			id: `sessions.docs.${id}`, label, tooltip: label, icon, enabled, checked,
			run: async () => {
				if (this.isDisposed || !widget || widget.isDisposed || this.editor.getControl() !== widget || this.editor.isReadonly) return;
				try { await run(); }
				catch (error) { if (!isCancellationError(error)) this.notifications.error(error instanceof Error ? error : String(error)); }
			},
		});
		const current = widget?.getTypography();
		const canStyle = !!widget && !this.editor.isReadonly && widget.getMode() === 'rich';
		const typographyMenu: DocsSelectionAction[] = [];
		for (const part of ['headings', 'text'] as const) {
			const label = docsTypographyLabel(part);
			if (typographyMenu.length) typographyMenu.push(new Separator());
			typographyMenu.push({ ...action(`typography.${part}`, label, undefined, () => undefined, false), section: true });
			for (const { value: family, label: font } of docsFontOptions()) {
				typographyMenu.push({ ...action(`typography.${part}.${family}`, font, undefined, () => widget?.setTypography(part, family), canStyle, current?.[part] === family), ariaDescription: label });
			}
		}
		return new ToolBarMenu(typography.id, typographyTitle.value, typographyMenu, Lxicon.font, { enabled: canStyle, indicator: 'automatic' });
	}

	private async insertImage(): Promise<void> {
		const widget = this.editor.getControl();
		if (!widget) return;
		await widget.insertImages(async () => {
			const resources = await this.fileDialogs.showOpenDialog({ title: localize({ bundle: 'ash.docs', key: 'insertImage' }, 'Insert image'), canSelectFiles: true, canSelectFolders: false, canSelectMany: true, filters: [{ name: localize({ bundle: 'ash.docs', key: 'images' }, 'Images'), extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp'] }] });
			if (!resources?.length || widget !== this.editor.getControl() || widget.isDisposed || this.isDisposed) return;
			const images = [];
			for (const resource of resources) {
				checkDocsImageSize((await this.files.stat(resource)).sizeBytes);
				const { bytes } = await this.files.readFileBytes(resource);
				images.push(await readArkdownImage(bytes, basename(resource)));
			}
			if (widget !== this.editor.getControl() || this.isDisposed) return;
			return images;
		});
	}

	private async insertDropdown(): Promise<void> {
		const widget = this.editor.getControl();
		if (!widget) return;
		const result = await this.dialogs.input({
			title: localize({ bundle: 'ash.docs', key: 'insertDropdown' }, 'Insert dropdown'),
			message: localize({ bundle: 'ash.docs', key: 'dropdownOptions' }, 'Enter a label and 2–20 options separated by commas.'),
			inputs: [{ value: localize({ bundle: 'ash.docs', key: 'dropdownLabel' }, 'Choose an option') }, { value: localize({ bundle: 'ash.docs', key: 'dropdownDefaults' }, 'Option 1, Option 2, Option 3') }],
		});
		if (!result.confirmed || widget !== this.editor.getControl() || widget.isDisposed || this.isDisposed) return;
		const dropdown = parseDocsDropdown({ label: result.values?.[0]?.trim(), options: result.values?.[1]?.split(/[,，]/u).map(value => value.trim()), selected: 0 });
		if (!dropdown) throw new Error(localize({ bundle: 'ash.docs', key: 'invalidDropdown' }, 'Enter a label and 2–20 non-empty options, each up to 100 characters.'));
		widget.insertBlock(writeDocsDropdown(dropdown));
	}

	private async askAsh(): Promise<void> {
		const widget = this.editor.getControl();
		if (!widget || this.configuration.getValue<boolean>(ChatAIDisabledSettingId) === true) return;
		const content = widget.getSelectedText() || widget.getText();
		const prompt = localize({ bundle: 'ash.docs', key: 'askPrompt' }, 'Help with this document: {0}\n\n{1}\n\nRequest: ', this.getTitle(), content);
		const copy = this.editor.workingCopy;
		await this.instantiation.invokeFunction(appendArtifactToChatDraft, prompt,
			() => !this.isDisposed && !widget.isDisposed && widget === this.editor.getControl() && copy === this.editor.workingCopy,
			copy && docsChatTarget(this.instantiation, copy.resource));
	}
}
