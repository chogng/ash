import './media/dictationActionViewItem.css';
import { addDisposableListener, getWindow, h, stopEvent } from '../../../../../base/browser/dom.js';
import type { IContextMenuDelegate } from '../../../../../base/browser/contextmenu.js';
import { ActionViewItem, ButtonActionViewItem } from '../../../../../base/browser/ui/actionbar/actionViewItems.js';
import { AnchorAlignment, AnchorPosition } from '../../../../../base/browser/ui/contextview/contextview.js';
import { DropdownMenu } from '../../../../../base/browser/ui/dropdown/dropdown.js';
import { createLoadingSpinner } from '../../../../../base/browser/ui/loadingSpinner/loadingSpinner.js';
import { Separator, SubmenuAction, type IAction } from '../../../../../base/common/actions.js';
import { onUnexpectedError } from '../../../../../base/common/errors.js';
import { Emitter } from '../../../../../base/common/event.js';
import { Disposable, DisposableStore } from '../../../../../base/common/lifecycle.js';
import { autorun, type IObservable } from '../../../../../base/common/observable.js';
import { localize } from '../../../../../nls.js';
import { IAccessibilityService } from '../../../../../platform/accessibility/common/accessibility.js';
import { DropdownWithPrimaryActionViewItem } from '../../../../../platform/actions/browser/dropdownWithPrimaryActionViewItem.js';
import type { MenuItemAction } from '../../../../../platform/actions/common/actions.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { IVoiceCodeTranscriptionBackendService } from '../../../../../platform/dictation/common/dictation.js';
import { IKeybindingService } from '../../../../../platform/keybinding/common/keybinding.js';
import { defaultButtonStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { ISpeechService } from '../../../speech/common/speechService.js';
import { DictationConfiguration } from '../../common/constants.js';
import { IChatSpeechToTextService } from './chatSpeechToTextService.js';
import { DictationInputLevel, showDictationMicFeedback } from './dictationMicFeedback.js';
import { readDictationOptions, type DictationMenuOptions } from './dictationInput.js';
import { addMicButtonContextMenuListener, createDictationSettingsAction, createSelectMicrophoneAction, getDictationContextMenuActions } from './micButtonMenuActions.js';

/** The toolbar item stays navigable when only its settings action is available. */
export class DictationToolbarAction implements IAction {
	constructor(readonly primary: MenuItemAction) { }
	get id(): string { return this.primary.id; }
	get label(): string { return this.primary.label; }
	get tooltip(): string { return this.primary.tooltip; }
	get icon() { return this.primary.icon; }
	readonly enabled = true;
	run(): unknown { return this.primary.enabled ? this.primary.run() : undefined; }
}

class DictationButtonViewItem extends ButtonActionViewItem {
	private readonly visibility = this._register(new Emitter<boolean>());
	override readonly onDidChangeDropdownVisibility = this.visibility.event;
	private menu: DropdownMenu | undefined;

	constructor(private readonly dictation: DictationToolbarAction, private readonly controls: DictationControls) {
		super(dictation, { buttonStyles: defaultButtonStyles, iconOnly: true });
		this._register(controls);
	}

	override render(container: HTMLElement): void {
		super.render(container);
		const button = this.button.element;
		this.controls.renderButton(container, button, this.dictation.primary);
		// Keep settings reachable even if the current provider cannot start dictation.
		if (!this.dictation.primary.enabled) button.setAttribute('aria-disabled', 'true');
		button.setAttribute('aria-keyshortcuts', 'Shift+F10');
		const menu = this.menu = this._register(new DropdownMenu(button, [this.controls.settings], this.controls, undefined, 'command'));
		this._register(menu.onDidChangeVisibility(visible => this.visibility.fire(visible)));
		this._register(addDisposableListener(container, 'contextmenu', event => {
			stopEvent(event);
			menu.show();
		}));
		this._register(addDisposableListener(button, 'keydown', event => {
			if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
			stopEvent(event);
			menu.show(true);
		}));
	}

	protected override setupTooltip(): void {
		const hint = localize('dictation.contextMenuHint', 'Right-click for dictation settings.');
		this.button.setTitle(`${this.action.tooltip}\n${hint}`, this.action.id);
	}

	override hideDropdown(): void { this.menu?.hide(); }
}

class DictationSplitButtonViewItem extends DropdownWithPrimaryActionViewItem {
	constructor(action: MenuItemAction, private readonly controls: DictationControls) {
		super(action, controls.settings, [controls.settings], controls, { separateButtons: true });
		this._register(controls);
	}

	override render(container: HTMLElement): void {
		super.render(container);
		this.controls.renderButton(container, this.primaryButton!, this.action);
		this.controls.registerSplitButtonMenu(container, this.action.id);
	}
}

/** Both microphone presentations use the same settings, live input level and capture feedback. */
export class DictationControls extends Disposable {
	readonly settings: IAction;

	constructor(
		private readonly isActive: IObservable<boolean>,
		@ICommandService private readonly commands: ICommandService,
		@IConfigurationService private readonly configuration: IConfigurationService,
		@IKeybindingService private readonly keybindings: IKeybindingService,
		@IContextMenuService private readonly contextMenus: IContextMenuService,
		@IVoiceCodeTranscriptionBackendService private readonly backend: IVoiceCodeTranscriptionBackendService | undefined,
		@ISpeechService private readonly speechProviders: ISpeechService,
		@IChatSpeechToTextService private readonly speech: IChatSpeechToTextService,
		@IAccessibilityService private readonly accessibility: IAccessibilityService,
	) {
		super();
		const label = localize('dictation.openSettings', 'Dictation settings');
		this.settings = createDictationSettingsAction(this.commands, label);
	}

	createViewItem(action: DictationToolbarAction, singleButton: boolean): ActionViewItem {
		return singleButton ? new DictationButtonViewItem(action, this) : new DictationSplitButtonViewItem(action.primary, this);
	}

	showContextMenu(delegate: IContextMenuDelegate): void {
		void this.openSettingsMenu(delegate).catch(error => {
			delegate.onHide?.(true);
			onUnexpectedError(error);
		});
	}

	registerSplitButtonMenu(container: HTMLElement, id: string): void {
		this._register(addMicButtonContextMenuListener(container, () =>
			getDictationContextMenuActions(this.commands, this.keybindings, id), this.contextMenus));
	}

	renderButton(container: HTMLElement, button: HTMLButtonElement, action: IAction): void {
		container.classList.add('ash-chat-input-mic');
		button.classList.add('ash-chat-input-action', 'ash-chat-input-mic-action');
		button.classList.toggle('disabled', !action.enabled);
		if (this.isActive.get() && this.speech.isPreparingModel) {
			const label = h(button.ownerDocument, 'span');
			label.textContent = action.label;
			button.classList.add('ash-dictation-preparing');
			button.setAttribute('aria-label', action.tooltip);
			button.append(createLoadingSpinner(button.ownerDocument), label);
		}
		this._register(autorun(reader => {
			const active = this.isActive.read(reader);
			button.setAttribute('aria-pressed', String(active));
			button.classList.toggle('idle', !active);
		}));
		this._register(showDictationMicFeedback(button, this.isActive, this.speech, this.accessibility));
	}

	private async openSettingsMenu(delegate: IContextMenuDelegate): Promise<void> {
		const anchor = delegate.getAnchor() as HTMLElement;
		const window = getWindow(anchor);
		const focused = anchor.ownerDocument.activeElement;
		const pending = new DisposableStore();
		const cancel = (): void => {
			if (pending.isDisposed) return;
			pending.dispose();
			delegate.onHide?.(true);
		};
		if (delegate.cancellationToken) pending.add(delegate.cancellationToken.onCancellationRequested(cancel));
		pending.add(addDisposableListener(anchor.ownerDocument, 'pointerdown', event => {
			if (!event.composedPath().includes(anchor)) cancel();
		}, true));
		pending.add(addDisposableListener(anchor.ownerDocument, 'keydown', event => {
			if (event.key === 'Escape') cancel();
		}, true));

		let options: DictationMenuOptions | undefined;
		try {
			options = await readDictationOptions(window, this.configuration, this.backend, this.speechProviders);
		} catch {
			// The full settings and device picker are still useful when the backend is offline.
		}
		if (pending.isDisposed) return;
		if (this.isDisposed || !anchor.isConnected || anchor.ownerDocument.activeElement !== focused) {
			cancel();
			return;
		}
		pending.dispose();

		const level = { id: 'dictation.inputLevel', label: '', tooltip: '', enabled: false, run() { } };
		const actions: IAction[] = [level];
		if (options) actions.push(...this.inputChoices(window, options), new Separator());
		else actions.push(createSelectMicrophoneAction(this.commands, localize('dictation.selectMicrophone', 'Select microphone')));
		actions.push(this.settings);
		const deviceId = options?.microphones.hasMicrophone ? options.microphones.selectedDeviceId : undefined;
		this.contextMenus.showContextMenu({
			...delegate,
			getActions: () => actions,
			getActionViewItem: action => action === level ? new DictationLevelViewItem(level, this.speech, this.isActive, deviceId) : undefined,
			getCheckedActionsRepresentation: () => 'radio',
			getMenuClassName: () => 'ash-dictation-settings-menu',
			iconPlacement: 'trailing',
			anchorAlignment: AnchorAlignment.Right,
			anchorPosition: AnchorPosition.Above,
		});
	}

	private inputChoices(window: Window & typeof globalThis, options: DictationMenuOptions): IAction[] {
		const { choices, selectedDeviceId, hasMicrophone } = options.microphones;
		const actions: IAction[] = [];
		if (hasMicrophone) {
			actions.push(...choices.map(({ id, label, disconnected }, index) => ({
				id: `dictation.microphone.${index}`, label, tooltip: label, enabled: !disconnected, checked: selectedDeviceId === id,
				run: async () => {
					if (disconnected) return;
					await this.configuration.updateValue(DictationConfiguration.inputDevice, id);
					if (this.isActive.get()) await this.speech.switchMicrophone(window, id);
				},
			})));
		} else {
			const label = localize({ bundle: 'ash', key: 'dictation.noDevicesFound' }, 'No devices found');
			actions.push({ id: 'dictation.noDevicesFound', label, tooltip: label, enabled: false, run() { } });
		}
		if (options.languages.length) {
			const currentLanguage = this.configuration.getValue<string>(DictationConfiguration.language) ?? 'auto';
			const names = new Intl.DisplayNames([window.document.documentElement.lang || 'en'], { type: 'language' });
			const languages = [
				{ id: 'auto', label: localize({ bundle: 'ash', key: 'dictation.autoLanguage' }, 'Automatic language detection') },
				...options.languages.map(id => ({ id, label: names.of(id) ?? id })),
			];
			actions.push(new Separator(), new SubmenuAction('dictation.language', localize({ bundle: 'ash', key: 'dictation.language' }, 'Transcription language'), languages.map(({ id, label }) => ({
				id: `dictation.language.${id}`, label, tooltip: label, enabled: true, checked: currentLanguage === id,
				run: () => this.configuration.updateValue(DictationConfiguration.language, id),
			}))));
		}
		return actions;
	}
}

class DictationLevelViewItem extends ActionViewItem {
	constructor(
		action: IAction,
		private readonly speech: IChatSpeechToTextService,
		private readonly ownsRecording: IObservable<boolean>,
		private readonly deviceId: string | undefined,
	) { super(action); }

	override render(container: HTMLElement): void {
		this._register(new DictationInputLevel(container, this.speech, this.ownsRecording, this.deviceId));
	}

	override setTabbable(): void { }
}
