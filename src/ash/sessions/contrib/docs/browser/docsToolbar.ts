import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { ArtifactKindContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { Action2, type IAction2Options, IMenuService, MenuId, MenuItemAction, MenusRegistry, registerAction2, SubmenuItemAction } from '../../../../platform/actions/common/actions.js';
import { MenuEntryActionViewItem, getActionBarActions } from '../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { IInstantiationService, type ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import type { IContextMenuProvider } from '../../../../base/browser/contextmenu.js';
import { DropdownMenuActionViewItem } from '../../../../base/browser/ui/dropdown/dropdownMenuActionViewItem.js';
import { artifactCommentsMenu, artifactFloatingToolbarOptions } from '../../artifact/browser/artifactToolbarActions.js';
import { Separator, SubmenuAction, type IAction } from '../../../../base/common/actions.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import type { Icon } from '../../../../base/common/icon.js';
import { Keybinding, physicalKey, resolveKeybinding } from '../../../../base/common/keybindings.js';
import { colorCssVariable } from '../../../../platform/theme/common/colorUtils.js';
import { arkdownTextColors } from '../../../../workbench/contrib/markdown/browser/arkdown/arkdownRuntime.js';
import { docsTextColorIds } from '../../../../workbench/contrib/markdown/browser/arkdown/arkdownColors.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { localize, localize2, type ILocalizedString } from '../../../../nls.js';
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
import type { ArkdownEditor } from '../../../../workbench/contrib/markdown/browser/arkdown/arkdownEditor.js';
import { docsFontOptions, docsTypographyLabel } from './docsPropertyOptions.js';
import { ActionViewItem } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { MenuActionViewItem, type MenuActionViewItemOptions } from '../../../../base/browser/ui/menu/menu.js';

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
	const item = action as DocsSelectionAction;
	if (item.section) return new DocsMenuSectionView(action);
	if (item.ariaDescription) return new MenuActionViewItem(action, { ...options, ariaDescription: item.ariaDescription });
	return undefined;
}

const docs = ArtifactKindContext.isEqualTo('docs');
const available = new RawContextKey<boolean>('sessions.docs.available', false);
const rich = new RawContextKey<boolean>('sessions.docs.rich', false);
const writable = new RawContextKey<boolean>('sessions.docs.writable', false);
const insert = new RawContextKey<boolean>('sessions.docs.canInsert', false);
const ask = new RawContextKey<boolean>('sessions.docs.canAsk', false);
const wide = new RawContextKey<boolean>('sessions.docs.wide', false);
const list = new RawContextKey<string>('sessions.docs.list', '');
const editable = ContextKeyExpr.and(writable.isEqualTo(true), insert.isEqualTo(true));
const typography = new MenuId('sessions.docs.typography');
const typographyTitle = localize2({ bundle: 'ash.docs', key: 'typography' }, 'Typography');
MenusRegistry.appendMenuItem(Menus.ArtifactFloatingToolbar, { submenu: typography, title: typographyTitle, icon: Lxicon.font, group: 'navigation_1', order: 0, when: docs });

/** Commands receive the originating pane, including when invoked from overflow. */
export class DocsToolbar extends Disposable {
	private readonly available;
	private readonly rich;
	private readonly writable;
	private readonly insert;
	private readonly ask;
	private readonly wide;
	private readonly list;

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
		this.list = list.bindTo(scope);
		this._register(configuration.onDidChangeConfiguration(event => { if (event.affectsConfiguration(ChatAIDisabledSettingId)) this.update(); }));
	}

	static registerActions(): void {
		function register(id: string, title: ILocalizedString, icon: Icon | undefined, menu: IAction2Options['menu'],
			run: (editor: DocsToolbar, widget: ArkdownEditor) => unknown, precondition = editable, toggled?: IAction2Options['toggled']): void {
			registerAction2(class extends Action2 {
				constructor() {
					super({ id: 'sessions.docs.' + id, title, icon, precondition, toggled, menu });
				}
				override async run(_accessor: ServicesAccessor, pane?: { docsToolbar: DocsToolbar; }): Promise<void> {
					const owner = pane?.docsToolbar;
					const widget = owner?.editor.getControl();
					if (!owner || owner.isDisposed || !widget || !owner.scope.contextMatchesRules(precondition)) return;
					try { await run(owner, widget); }
					catch (error) { if (!isCancellationError(error)) owner.notifications.error(error instanceof Error ? error : String(error)); }
				}
			});
		}
		const floating = (group: string, order: number) => ({ id: Menus.ArtifactFloatingToolbar, group, order, when: docs });
		register('table', localize2({ bundle: 'ash.docs', key: 'insertTable' }, 'Insert table'), tableIcon, floating('navigation_1', 1),
			(_, widget) => widget.insertBlock('|  |  |  |\n| --- | --- | --- |\n|  |  |  |\n|  |  |  |'));
		register('image', localize2({ bundle: 'ash.docs', key: 'insertImage' }, 'Insert image'), Lxicon.imageSimple, floating('navigation_1', 2), owner => owner.insertImage());
		register('checklist', localize2({ bundle: 'ash.docs', key: 'checklist' }, 'Checklist'), checklistIcon, floating('navigation_1', 3), (_, widget) => widget.setListKind('task'));
		register('dropdown', localize2({ bundle: 'ash.docs', key: 'insertDropdown' }, 'Insert dropdown'), Lxicon.dropdown, floating('navigation_1', 4), owner => owner.insertDropdown());
		register('comments', localize2({ bundle: 'ash.docs', key: 'comments' }, 'Comments'), Lxicon.shapeComment, [
			{ ...artifactCommentsMenu, when: docs },
			{ id: Menus.ArtifactContext, when: docs },
		], owner => owner.showComments(), available.isEqualTo(true));
		register('askAsh', localize2({ bundle: 'ash.docs', key: 'askAsh' }, 'Ask Ash'), undefined, floating('navigation_1', 6), owner => owner.askAsh(), ask.isEqualTo(true));
		register('bulletedList', localize2({ bundle: 'ash.docs', key: 'bulletedList' }, 'Bulleted list'), Lxicon.listUnordered, floating('more_1', 1),
			(_, widget) => widget.setListKind('bullet'), editable, list.isEqualTo('bullet'));
		register('numberedList', localize2({ bundle: 'ash.docs', key: 'numberedList' }, 'Numbered list'), Lxicon.listOrdered, floating('more_1', 2),
			(_, widget) => widget.setListKind('ordered'), editable, list.isEqualTo('ordered'));
		register('codeBlock', localize2({ bundle: 'ash.docs', key: 'codeBlock' }, 'Code block'), Lxicon.code, floating('more_2', 1), (_, widget) => widget.insertBlock('```\n\n```'));
		register('divider', localize2({ bundle: 'ash.docs', key: 'divider' }, 'Divider'), Lxicon.remove, floating('more_2', 2), (_, widget) => widget.insertBlock('---'));
		register('date', localize2({ bundle: 'ash.docs', key: 'date' }, 'Date'), Lxicon.calendarLarge, floating('more_3', 1), (_, widget) => widget.insertBlock(new Date().toLocaleDateString()));
		register('pageWidth', localize2({ bundle: 'ash.docs', key: 'makePageWide' }, 'Make page wide'), Lxicon.arrowSwap, floating('more_4', 1), (_, widget) => widget.togglePageWidth(), rich.isEqualTo(true),
			{ condition: wide.isEqualTo(true), title: localize2({ bundle: 'ash.docs', key: 'makePageNarrow' }, 'Make page narrow') });
	}

	update(): void {
		const widget = this.editor.getControl();
		const rich = widget?.getMode() === 'rich';
		this.scope.bufferChangeEvents(() => {
			this.available.set(!!widget);
			this.rich.set(rich);
			this.writable.set(rich && !this.editor.isReadonly);
			this.insert.set(!!widget && !widget.hasTableSelection && !widget.selectedImage);
			this.ask.set(!!widget && !widget.selectedImage && this.configuration.getValue<boolean>(ChatAIDisabledSettingId) !== true);
			this.wide.set(!!widget?.isPageWide);
			this.list.set(widget?.getSelectionFormatting()?.list ?? '');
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

	getContextActions(): readonly IAction[] {
		const { editing, more, document } = this.getActions();
		return [
			...this.editor.getEditingActions().slice(0, 2), new Separator(),
			...editing,
			new SubmenuAction('sessions.docs.more', localize({ bundle: 'ash.docs', key: 'more' }, 'More'), more, Lxicon.ellipsisLarge),
			...document, new Separator(), ...this.getDocumentActions(),
		];
	}

	getDocumentActions(): readonly IAction[] {
		return [...this.editor.getEditingActions().slice(2), {
			id: 'sessions.docs.discussion', label: localize({ bundle: 'ash.docs', key: 'discussion' }, 'Discuss document'),
			tooltip: localize({ bundle: 'ash.docs', key: 'discussion' }, 'Discuss document'), icon: Lxicon.commentSession,
			enabled: !!this.editor.getControl(), run: () => this.entries.setConversationVisible(true),
		}];
	}

	getSelectionActions(): readonly DocsSelectionAction[] {
		const widget = this.editor.getControl();
		if (widget?.selectedImage) {
			const actions = widget.selectedImage.getActions(widget.isPageWide);
			return [...actions.alignment, new Separator(), new ToolBarMenu('sessions.docs.imageMore', localize({ bundle: 'ash.docs', key: 'more' }, 'More'), actions.more, Lxicon.ellipsisLarge)];
		}
		const tableSelection = widget?.hasTableSelection === true;
		const { more } = this.getActions();
		const formatting = widget?.getSelectionFormatting();
		const format = (id: string, label: string, icon: Icon, run: () => unknown, checked?: boolean): IToolBarAction => ({
			id: `sessions.docs.${id}`, label, tooltip: label, icon, enabled: !!widget && !this.editor.isReadonly, checked,
			run: async () => {
				try { await run(); }
				catch (error) { if (!isCancellationError(error)) this.notifications.error(error instanceof Error ? error : String(error)); }
			},
		});
		const enabled = !!widget && !this.editor.isReadonly;
		const textStyles = tableSelection ? [] : [
			new ToolBarMenu('sessions.docs.font', localize({ bundle: 'ash.docs', key: 'textStyle' }, 'Text style'), [
				format('paragraph', localize({ bundle: 'ash.docs', key: 'paragraph' }, 'Paragraph'), Lxicon.text, () => widget?.setHeading(0), formatting?.heading === 0),
				...[1, 2, 3].map(level => format(`heading${level}`, localize({ bundle: 'ash.docs', key: 'heading' }, 'Heading {0}', level), [Lxicon.heading1, Lxicon.heading2, Lxicon.heading3][level - 1], () => widget?.setHeading(level), formatting?.heading === level)),
			], Lxicon.font, { enabled }),
			new Separator(),
		];
		const lists = more.slice(0, 2);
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
		const listMenu: readonly DocsSelectionAction[] = [
			...lists, { ...format('checklist', localize({ bundle: 'ash.docs', key: 'checklist' }, 'Checklist'), checklistIcon, () => widget?.setListKind('task'), formatting?.list === 'task'), enabled: !tableSelection && enabled }, new Separator(),
			{ ...format('increaseIndent', localize({ bundle: 'ash.docs', key: 'increaseIndent' }, 'Increase indent'), Lxicon.arrowRight, () => widget?.indentList('increase')), enabled: widget?.canIndentList('increase') ?? false, keybinding: resolveKeybinding(Keybinding.single(physicalKey('Tab'))) },
			{ ...format('decreaseIndent', localize({ bundle: 'ash.docs', key: 'decreaseIndent' }, 'Decrease indent'), Lxicon.arrowLeft, () => widget?.indentList('decrease')), enabled: widget?.canIndentList('decrease') ?? false, keybinding: resolveKeybinding(Keybinding.single(physicalKey('Tab', { shiftKey: true }))) },
		];
		return [
			format('addComment', localize({ bundle: 'ash.docs', key: 'addComment' }, 'Add comment'), Lxicon.commentSession, () => widget?.requestComment()),
			new Separator(),
			...textStyles,
			...this.editor.getEditingActions().slice(0, 2),
			format('underline', localize({ bundle: 'ash.docs', key: 'underline' }, 'Underline'), Lxicon.underline, () => widget?.toggleUnderline(), formatting?.underline),
			format('strikethrough', localize({ bundle: 'ash.docs', key: 'strikethrough' }, 'Strikethrough'), Lxicon.strikethrough, () => widget?.format('~~'), formatting?.strikethrough),
			format('inlineCode', localize({ bundle: 'ash.docs', key: 'inlineCode' }, 'Inline code'), Lxicon.bracket, () => widget?.format('`'), formatting?.code),
			new ToolBarMenu('sessions.docs.colors', localize({ bundle: 'ash.docs', key: 'textAndHighlight' }, 'Text color and highlight'), describedPalette, Lxicon.symbolColor, { enabled }),
			new Separator(),
			new ToolBarMenu('sessions.docs.lists', localize({ bundle: 'ash.docs', key: 'lists' }, 'Lists'), listMenu,
				formatting?.list === 'ordered' ? Lxicon.listOrdered : formatting?.list === 'task' ? checklistIcon : Lxicon.listUnordered,
				{ enabled, checked: !!formatting?.list, buttonClassName: 'ash-docs-list-selector' }),
			new Separator(),
			{ ...format('link', localize({ bundle: 'ash.docs', key: 'insertLink' }, 'Insert link'), Lxicon.link, () => this.insertLink()), enabled: !!widget && !tableSelection && !this.editor.isReadonly },
		];
	}

	private async insertLink(): Promise<void> {
		const widget = this.editor.getControl();
		if (!widget) return;
		const result = await this.dialogs.input({
			title: localize({ bundle: 'ash.docs', key: 'insertLink' }, 'Insert link'),
			message: localize({ bundle: 'ash.docs', key: 'linkUrl' }, 'Enter a link URL.'),
			inputs: [{ placeholder: 'https://' }],
		});
		if (!result.confirmed || widget !== this.editor.getControl() || widget.isDisposed || this.isDisposed) return;
		let url: URL;
		try { url = new URL(result.values?.[0]?.trim() ?? ''); } catch { throw new Error(localize({ bundle: 'ash.docs', key: 'invalidLinkUrl' }, 'Enter an HTTP, HTTPS or email link.')); }
		if (!['http:', 'https:', 'mailto:'].includes(url.protocol)) throw new Error(localize({ bundle: 'ash.docs', key: 'invalidLinkUrl' }, 'Enter an HTTP, HTTPS or email link.'));
		widget.setLink(url.href.replace(/[<>]/gu, value => encodeURIComponent(value)));
	}

	private getActions() {
		const groups = this.menus.getMenuActions(Menus.ArtifactFloatingToolbar, { arg: { docsToolbar: this } }, this.scope);
		const documentGroups = groups
			.map(([group, actions]) => [group, actions.filter(action => action.id.startsWith('sessions.docs.'))] as const)
			.filter(([, actions]) => actions.length);
		const { primary: own, secondary } = getActionBarActions(documentGroups, artifactFloatingToolbarOptions.primaryGroup);
		const split = own.findIndex(action => action.id === 'sessions.docs.askAsh');
		return { editing: [this.typographyMenu(), ...own.slice(0, split)], more: secondary, document: own.slice(split) };
	}

	private typographyMenu(): ToolBarMenu {
		const widget = this.editor.getControl();
		const action = (id: string, label: string, icon: Icon | undefined, run: () => unknown, enabled: boolean, checked?: boolean): IToolBarAction => ({
			id: `sessions.docs.${id}`, label, tooltip: label, icon, enabled, checked,
			run: async () => {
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
		await this.instantiation.invokeFunction(appendArtifactToChatDraft, prompt,
			() => !this.isDisposed && !widget.isDisposed && widget === this.editor.getControl());
	}
}

DocsToolbar.registerActions();
