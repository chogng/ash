import { h, stopEvent } from '../../../../base/browser/dom.js';
import { isModifierKey, StandardKeyboardEvent } from '../../../../base/browser/keyboardEvent.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { KeybindingLabel } from '../../../../base/browser/ui/keybindinglabel/keybindinglabel.js';
import { Emitter } from '../../../../base/common/event.js';
import { Keybinding, KeybindingChordKind, logicalKey, MAX_KEYBINDING_CHORDS } from '../../../../base/common/keybindings.js';
import { getKeybindingLabel, KeybindingLabelStyle } from '../../../../base/common/keybindingLabels.js';
import { Disposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IKeybindingService, KeybindingContextKeys } from '../../../../platform/keybinding/common/keybinding.js';
import { IKeyboardLayoutService } from '../../../../platform/keyboardLayout/common/keyboardLayout.js';
import { defaultInputBoxStyles, defaultKeybindingLabelStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import './media/keybindingWidgets.css';

interface DefineKeybindingWidgetOptions {
	readonly useArrowSymbols?: boolean;
	readonly onAccept?: () => void;
	readonly onCancel?: () => void;
	readonly onTab?: () => void;
}

/** Records physical keys for storage and shows their labels in the active keyboard layout. */
export class DefineKeybindingWidget extends Disposable {
	public readonly domNode: HTMLDivElement;
	private readonly input: InputBox;
	private readonly preview: HTMLDivElement;
	private readonly label = this._register(new MutableDisposable<KeybindingLabel>());
	private readonly chords: string[] = [];
	private readonly changeEmitter = this._register(new Emitter<string>());
	public readonly onDidChange = this.changeEmitter.event;

	constructor(
		container: HTMLElement,
		private readonly options: DefineKeybindingWidgetOptions,
		@IContextKeyService contextKeys: IContextKeyService,
		@IKeybindingService private readonly keybindingService: IKeybindingService,
		@IKeyboardLayoutService private readonly keyboardLayoutService: IKeyboardLayoutService,
	) {
		super();
		this.domNode = h(container.ownerDocument, 'div');
		container.append(this.domNode);
		this._register(toDisposable(() => this.domNode.remove()));
		const context = this._register(contextKeys.createScoped(this.domNode));
		KeybindingContextKeys.isRecording.bindTo(context).set(true);
		this.input = this._register(new InputBox(this.domNode, {
			inputBoxStyles: defaultInputBoxStyles,
			ariaLabel: localize('keybindings.record', 'Record keybinding'),
			presentation: 'field',
		}));
		this.input.inputElement.readOnly = true;
		this.input.element.classList.add('ash-keybindings-record-input');
		this.preview = h(container.ownerDocument, 'div', { className: 'ash-keybindings-recorder-preview' });
		this.preview.setAttribute('aria-hidden', 'true');
		this.domNode.append(this.preview);
		this._register(this.input.onKeyDown(event => this.handleKeyDown(event)));
	}

	public get value(): string | undefined {
		return this.chords.join(' ') || undefined;
	}

	public set enabled(enabled: boolean) {
		this.input.enabled = enabled;
	}

	public setAriaDescribedBy(id: string): void {
		this.input.inputElement.setAttribute('aria-describedby', id);
	}

	public focus(): void {
		this.input.focus();
	}

	public clear(): void {
		this.chords.length = 0;
		this.input.value = '';
		this.label.clear();
	}

	private handleKeyDown(event: KeyboardEvent): void {
		if (!this.input.enabled) {
			return;
		}
		const unmodified = !event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey;
		if (event.key === 'Tab' && !event.ctrlKey && !event.altKey && !event.metaKey) {
			if (this.options.onTab) {
				stopEvent(event);
				this.options.onTab();
			}
			return;
		}
		if (event.repeat || event.isComposing || event.key === 'Process') {
			stopEvent(event);
			return;
		}
		if (unmodified && event.key === 'Enter') {
			if (this.options.onAccept) {
				stopEvent(event);
				this.options.onAccept();
			}
			return;
		}
		if (unmodified && event.key === 'Escape') {
			if (this.input.value) {
				stopEvent(event);
				this.clear();
				this.changeEmitter.fire(localize('keybindings.recordingCleared', 'Keybinding cleared. Record a new sequence, or press Escape again to cancel.'));
			} else if (this.options.onCancel) {
				stopEvent(event);
				this.options.onCancel();
			}
			return;
		}
		stopEvent(event);
		if (isModifierKey(event)) {
			if (this.chords.length === 0) {
				this.showModifiers(event);
			}
			return;
		}
		const resolved = this.keyboardLayoutService.getKeyboardMapper().resolveKeyboardEvent(new StandardKeyboardEvent(event));
		const chord = getKeybindingLabel(resolved, KeybindingLabelStyle.UserSettings);
		if (!chord) {
			return;
		}
		const restarting = this.chords.length === MAX_KEYBINDING_CHORDS;
		if (restarting) {
			this.clear();
		}
		this.chords.push(chord);
		this.input.value = this.chords.join(' ');
		const binding = this.keybindingService.resolveUserBinding(this.input.value);
		if (binding) {
			this.input.value = getKeybindingLabel({
				chords: binding.chords.map(chord => ({ ...chord, kind: KeybindingChordKind.Logical, key: (chord.label ?? chord.key).toLocaleLowerCase() })),
				operatingSystem: binding.operatingSystem,
			}, KeybindingLabelStyle.UserSettings);
			this.label.value = new KeybindingLabel(this.preview, {
				...defaultKeybindingLabelStyles, keybinding: binding, presentation: 'keycap', useArrowSymbols: this.options.useArrowSymbols,
			});
		}
		this.changeEmitter.fire(restarting
			? localize('keybindings.recordingRestarted', 'Started a new sequence after {0} chords: {1}.', MAX_KEYBINDING_CHORDS, chord)
			: localize('keybindings.recordingChords', 'Recorded {0} of {1} chords: {2}.', this.chords.length, MAX_KEYBINDING_CHORDS, this.input.value));
	}

	private showModifiers(event: KeyboardEvent): void {
		const keys = [event.ctrlKey && 'ctrl', event.shiftKey && 'shift', event.altKey && 'alt', event.metaKey && 'meta'].filter(key => key !== false);
		if (keys.length === 0) {
			return;
		}
		const modifiers = this.keybindingService.resolveKeybinding(new Keybinding(keys.map(key => logicalKey(key))));
		this.input.value = modifiers.chords.map(chord => getKeybindingLabel(
			{ chords: [chord], operatingSystem: modifiers.operatingSystem }, KeybindingLabelStyle.UserSettings,
		)).join('+');
		this.label.value = new KeybindingLabel(this.preview, { ...defaultKeybindingLabelStyles, keybinding: modifiers, presentation: 'keycap' });
	}
}
