import { h } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { AnchorAlignment } from '../../../../base/browser/ui/contextview/contextview.js';
import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import { ScrollPager } from '../../../../base/browser/ui/scrollbar/scrollPager.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IContextViewService } from '../../../../platform/contextview/browser/contextView.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { chatCreationKinds } from '../../../../workbench/services/sessions/common/session.js';
import { CREATE_ARTIFACT_SESSION_COMMAND_ID } from '../../../common/sessionCommands.js';
import { creationIcons, getArtifactTitle } from '../../../../workbench/contrib/sessions/browser/artifact/artifactKindPresentation.js';
import './newArtifactWidget.css';

const pinnedKey = 'sessions.library.creationPinned';

/** The pinned row and the New popup share the same seven draft buttons. */
export class NewArtifactWidget extends Disposable {
	readonly domNode: HTMLElement;
	private readonly trigger: Button;
	private readonly popup: HTMLElement;
	private readonly pin: Button;
	private readonly pager: ScrollPager;
	private readonly grid: HTMLElement;
	private readonly buttons: Button[] = [];
	private filtered = false;

	constructor(
		toolbar: HTMLElement,
		@ICommandService commands: ICommandService,
		@INotificationService notifications: INotificationService,
		@IStorageService private readonly storage: IStorageService,
		@IContextViewService private readonly views: IContextViewService,
	) {
		super();
		const { ownerDocument } = toolbar;
		const title = localize('sessions.artifacts.introduction', 'Make something new');
		const heading = () => h(ownerDocument, 'div', { className: 'ash-creation-heading' },
			h(ownerDocument, 'h2', { className: 'ash-artifacts-introduction' }, title));
		const header = heading();
		const row = h(ownerDocument, 'div', { className: 'ash-new-artifact' });
		this.domNode = h(ownerDocument, 'section', { className: 'ash-creation-shortcuts' }, header, row);
		this.pager = this._register(new ScrollPager(row));
		this.trigger = this._register(new Button(toolbar, {
			...defaultButtonStyles, presentation: 'primary', label: localize('sessions.library.new', 'New'),
			onClick: () => this.togglePopup(),
		}));
		this.trigger.element.setAttribute('aria-haspopup', 'dialog');
		this.trigger.element.setAttribute('aria-expanded', 'false');
		appendIcon(Lxicon.chevronDown, this.trigger.element);
		const hide = this._register(new Button(header, {
			...defaultButtonStyles, size: 'small', label: localize('sessions.library.hide', 'Hide'),
			ariaLabel: localize('sessions.library.hideShortcuts', 'Hide creation shortcuts'),
			onClick: () => {
				this.storage.store(pinnedKey, false, StorageScope.PROFILE, StorageTarget.USER);
				this.trigger.focus();
			},
		}));
		appendIcon(Lxicon.chevronUp, hide.element);
		const popupHeader = heading();
		this.grid = h(ownerDocument, 'div', { className: 'ash-creation-grid ash-new-artifact' });
		this.popup = h(ownerDocument, 'div', {
			className: 'ash-creation-popup', attributes: { role: 'dialog', 'aria-label': title },
		}, popupHeader, this.grid);
		this.pin = this._register(new Button(popupHeader, {
			...defaultButtonStyles, size: 'small', icon: Lxicon.pin, label: localize('sessions.library.pin', 'Pin to page'),
			onClick: () => {
				this.hide();
				this.storage.store(pinnedKey, true, StorageScope.PROFILE, StorageTarget.USER);
				hide.focus();
			},
		}));
		let creating = false;
		for (const kind of chatCreationKinds) {
			const button = this._register(new Button(this.pager.contentElement, {
				...defaultButtonStyles, presentation: 'secondary', label: getArtifactTitle(kind),
				onClick: () => {
					if (creating) return;
					creating = true;
					this.hide();
					this.domNode.setAttribute('aria-busy', 'true');
					void commands.executeCommand(CREATE_ARTIFACT_SESSION_COMMAND_ID, kind).catch(error => notifications.error(error)).finally(() => {
						creating = false;
						this.domNode.removeAttribute('aria-busy');
					});
				},
			}));
			button.element.classList.add('ash-new-artifact-button');
			button.element.dataset.creationKind = kind;
			const illustration = h(ownerDocument, 'span', {
				className: 'ash-new-artifact-illustration ash-artifact-type',
				attributes: { 'aria-hidden': 'true', 'data-artifact-kind': kind },
			});
			appendIcon(creationIcons[kind], illustration);
			button.element.prepend(illustration);
			this.buttons.push(button);
		}
		this._register(storage.onDidChangeValue(event => {
			if (event.scope === StorageScope.PROFILE && event.key === pinnedKey) this.update();
		}));
		this._register(toDisposable(() => this.hide()));
		this.update();
	}

	setFiltered(filtered: boolean): void {
		if (this.filtered === filtered) return;
		this.filtered = filtered;
		this.update();
	}

	private update(): void {
		this.hide();
		const inline = !this.filtered && this.storage.getBoolean(pinnedKey, StorageScope.PROFILE, true);
		this.domNode.hidden = !inline;
		this.trigger.element.classList.toggle('hidden', inline);
		this.pin.element.classList.toggle('hidden', this.filtered);
		const host = inline ? this.pager.contentElement : this.grid;
		if (!host.childElementCount) host.append(...this.buttons.map(button => button.element));
	}

	private togglePopup(): void {
		if (this.popup.isConnected) {
			this.hide();
			return;
		}
		const anchor = this.trigger.element;
		if (this.views.show({
			anchor, content: this.popup, presentation: 'dialog', anchorAlignment: AnchorAlignment.Right, gap: 6,
			dismissOnFocusOut: true, focusRestore: anchor,
			onHide: () => anchor.setAttribute('aria-expanded', 'false'),
		})) {
			anchor.setAttribute('aria-expanded', 'true');
			this.buttons[0].focus();
		}
	}

	hide(): void {
		if (this.popup.isConnected) this.views.hide();
	}
}
