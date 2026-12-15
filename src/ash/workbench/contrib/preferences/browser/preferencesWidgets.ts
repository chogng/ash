import type { IContextMenuProvider } from '../../../../base/browser/contextmenu.js';
import { h, stopEvent } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { Emitter, type Event } from '../../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { onDidChangeLanguage, localize, localize2 } from '../../../../nls.js';
import { defaultButtonStyles, defaultInputBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import type { ILocalizationService } from '../../../services/localization/common/localizationService.js';
import './media/preferencesWidgets.css';
import { SettingsSearchMenu } from './settingsSearchMenu.js';

interface SearchWidgetOptions {
	readonly ariaControls: string;
	readonly contextMenuProvider: IContextMenuProvider;
	readonly localizationService: ILocalizationService;
}

/** Owns Settings search input, localization, and search-specific keyboard behavior. */
export class SearchWidget extends Disposable {
	public readonly domNode: HTMLDivElement;
	public readonly onDidChange: Event<string>;
	public readonly onDidRequestFocusResults: Event<void>;

	private readonly focusResultsEmitter = this._register(new Emitter<void>());
	private readonly inputBox: InputBox;
	private readonly searchMenu: SettingsSearchMenu;

	constructor(container: HTMLElement, private readonly options: SearchWidgetOptions) {
		super();
		this.domNode = h(container.ownerDocument, 'div');
		this.domNode.className = 'ash-settings-search';
		this.domNode.setAttribute('role', 'search');
		const searchLabel = this.searchLabel();
		this.inputBox = this._register(new InputBox(this.domNode, {
			inputBoxStyles: defaultInputBoxStyles,
			presentation: 'field',
			type: 'search',
			placeholder: searchLabel,
			ariaLabel: searchLabel,
			ariaControls: options.ariaControls,
		}));
		this.inputBox.element.classList.add('ash-settings-search-input');
		const clearSearchLabel = () => localize({ bundle: 'ash.settings', key: 'search.clearSearch' }, 'Clear Search');
		const clearSearchButton = this._register(new Button(this.inputBox.element, {
			...defaultButtonStyles,
			label: clearSearchLabel(),
			title: clearSearchLabel(),
			icon: Lxicon.clearAll,
			iconOnly: true,
			size: 'small',
			enabled: false,
			onClick: () => {
				this.inputBox.value = '';
				this.inputBox.focus();
			},
		}));
		clearSearchButton.toggleClassName('ash-settings-search-clear', true);
		this._register(onDidChangeLanguage(() => {
			this.updateLocalizedChrome();
			clearSearchButton.label = clearSearchLabel();
			clearSearchButton.setTitle(clearSearchButton.label);
		}));
		this._register(this.inputBox.onDidChange(value => { clearSearchButton.enabled = !!value; }));
		this.searchMenu = this._register(new SettingsSearchMenu(this.inputBox.element, {
			getValue: () => this.inputBox.value,
			setValue: value => { this.inputBox.value = value; },
			focus: () => this.inputBox.focus(),
			contextMenuProvider: options.contextMenuProvider,
		}));
		container.append(this.domNode);
		this.onDidChange = this.inputBox.onDidChange;
		this.onDidRequestFocusResults = this.focusResultsEmitter.event;
		this._register(this.inputBox.onKeyDown(event => this.handleKeydown(event)));
		this._register(toDisposable(() => this.domNode.remove()));
	}

	public get value(): string {
		return this.inputBox.value;
	}

	public set value(value: string) {
		this.inputBox.value = value;
	}

	public focus(): void {
		this.inputBox.focus();
	}

	private handleKeydown(event: KeyboardEvent): void {
		if (event.key === 'Escape' && this.inputBox.value) {
			stopEvent(event);
			this.inputBox.value = '';
			return;
		}
		if (event.key !== 'ArrowDown') return;
		stopEvent(event);
		this.focusResultsEmitter.fire();
	}

	private updateLocalizedChrome(): void {
		const searchLabel = this.searchLabel();
		this.inputBox.placeholder = searchLabel;
		this.inputBox.inputElement.setAttribute('aria-label', searchLabel);
	}

	private searchLabel(): string {
		return this.options.localizationService.translate('ash.settings', 'chrome.search', localize2({ bundle: 'ash.settings', key: 'chrome.search' }, 'Search settings').original);
	}
}
