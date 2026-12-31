import { importArtifactCommand } from './artifactSource.js';
import { h } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { AnchorAlignment } from '../../../../base/browser/ui/contextview/contextview.js';
import { DropdownMenu } from '../../../../base/browser/ui/dropdown/dropdown.js';
import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import { ScrollPager } from '../../../../base/browser/ui/scrollbar/scrollPager.js';
import { Separator, SubmenuAction, type IAction } from '../../../../base/common/actions.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { chatCreationKinds, type ChatCreationKind } from '../../../../workbench/services/sessions/common/session.js';
import { CREATE_ARTIFACT_SESSION_COMMAND_ID } from '../../../common/sessionCommands.js';
import { creationIcons, getArtifactTitle } from '../../../../workbench/contrib/sessions/browser/artifact/artifactKindPresentation.js';
import { createLibraryMenuButton, type LibraryFolders } from '../../library/browser/libraryWidgets.js';
import './newArtifactWidget.css';

const creationCardIcons: typeof creationIcons = {
	docs: Lxicon.docs40,
	slides: Lxicon.slides40,
	design: Lxicon.design40,
	sheet: Lxicon.sheet40,
	whiteboard: Lxicon.whiteboard40,
	data: Lxicon.data40,
	motion: Lxicon.motion40,
};

const pinnedKey = 'sessions.library.creationPinned';

/** The shortcut row and the New menu share draft actions. */
export class NewArtifactWidget extends Disposable {
	readonly domNode: HTMLElement;
	private readonly menu: DropdownMenu;
	private filtered = false;

	constructor(
		toolbar: HTMLElement,
		folders: LibraryFolders,
		@ICommandService commands: ICommandService,
		@INotificationService notifications: INotificationService,
		@IContextMenuService menus: IContextMenuService,
		@IStorageService private readonly storage: IStorageService,
	) {
		super();
		const { ownerDocument } = toolbar;
		const title = localize('sessions.artifacts.introduction', 'Make something new');
		const header = h(ownerDocument, 'h2', { className: 'ash-artifacts-introduction' }, title);
		const row = h(ownerDocument, 'div', { className: 'ash-new-artifact' });
		this.domNode = h(ownerDocument, 'section', { className: 'ash-creation-shortcuts' }, header, row);
		const pager = this._register(new ScrollPager(row));
		const trigger = this._register(createLibraryMenuButton(toolbar, localize('sessions.library.new', 'New')));
		let creating = false;
		const create = async (kind?: ChatCreationKind) => {
			if (creating) return;
			creating = true;
			this.domNode.setAttribute('aria-busy', 'true');
			try {
				if (kind) await commands.executeCommand(CREATE_ARTIFACT_SESSION_COMMAND_ID, kind);
				else await commands.executeCommand(importArtifactCommand.id);
			}
			catch (error) { notifications.error(error instanceof Error ? error : String(error)); }
			finally {
				creating = false;
				this.domNode.removeAttribute('aria-busy');
			}
		};
		const draft = (kind: ChatCreationKind): IAction => ({
			id: `sessions.library.new.${kind}`, label: getArtifactTitle(kind), icon: creationIcons[kind],
			iconColor: `var(--ash-sessions-artifact-${kind}IconForeground)`, tooltip: '', enabled: !creating,
			run: () => create(kind),
		});
		this.menu = this._register(new DropdownMenu(trigger.element, () => {
			const primary: ChatCreationKind[] = ['docs', 'slides', 'sheet', 'design'];
			const more = chatCreationKinds.filter(kind => !primary.includes(kind)).map(draft);
			const actions: IAction[] = [
				...primary.map(draft),
				new SubmenuAction('sessions.library.moreTypes', localize('sessions.library.moreTypes', 'More types'), more, Lxicon.ellipsisLarge),
				new Separator(),
				{ id: importArtifactCommand.id, label: importArtifactCommand.title.value, icon: Lxicon.upload, tooltip: '', enabled: !creating, run: () => create() },
			];
			if (!folders.currentId) actions.push(new Separator(), folders.createAction());
			if (!this.filtered) {
				const show = this.domNode.hidden;
				actions.push(new Separator(), {
					id: 'sessions.library.toggleShortcuts', tooltip: '', enabled: true,
					label: show ? localize('sessions.library.showShortcuts', 'Show creation shortcuts')
						: localize('sessions.library.hideShortcuts', 'Hide creation shortcuts'),
					icon: show ? Lxicon.chevronDownLarge : Lxicon.chevronUpLarge,
					run: () => {
						storage.store(pinnedKey, show, StorageScope.PROFILE, StorageTarget.USER);
						trigger.focus();
					},
				});
			}
			return actions;
		}, {
			showContextMenu: delegate => menus.showContextMenu({
				...delegate, anchorAlignment: AnchorAlignment.Right, gap: 6,
				getMenuClassName: () => 'ash-artifacts-new-menu',
			}),
		}));
		for (const kind of chatCreationKinds) {
			const button = this._register(new Button(pager.contentElement, {
				...defaultButtonStyles, presentation: 'secondary', label: getArtifactTitle(kind),
				onClick: () => void create(kind),
			}));
			button.element.classList.add('ash-new-artifact-button');
			button.element.dataset.creationKind = kind;
			const illustration = h(ownerDocument, 'span', {
				className: 'ash-new-artifact-illustration ash-artifact-type',
				attributes: { 'aria-hidden': 'true', 'data-artifact-kind': kind },
			});
			appendIcon(creationCardIcons[kind], illustration);
			button.element.prepend(illustration);
		}
		this._register(storage.onDidChangeValue(event => {
			if (event.scope === StorageScope.PROFILE && event.key === pinnedKey) this.updateVisibility();
		}));
		this.updateVisibility();
	}

	setFiltered(filtered: boolean): void {
		if (this.filtered === filtered) return;
		this.filtered = filtered;
		this.updateVisibility();
	}

	private updateVisibility(): void {
		this.hide();
		this.domNode.hidden = this.filtered || !this.storage.getBoolean(pinnedKey, StorageScope.PROFILE, true);
	}

	hide(): void {
		this.menu.hide();
	}
}
