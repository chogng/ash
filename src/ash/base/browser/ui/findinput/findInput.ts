import { Emitter } from '../../../common/event.js';
import { Lxicon } from '../../../common/lxicons.js';
import { addDisposableListener } from '../../dom.js';
import { Button, type IButtonStyles } from '../button/button.js';
import { Disposable } from '../../../common/lifecycle.js';
import { HistoryInputBox, type IHistoryInputOptions } from '../inputbox/inputbox.js';

export interface IFindInputState {
	readonly matchCase: boolean;
	readonly wholeWord: boolean;
	readonly isRegex: boolean;
}

export interface IFindInputOptions<Flexible extends boolean = false> extends IHistoryInputOptions<Flexible> {
	readonly label: string;
	readonly commonFindToggles?: {
		readonly container: HTMLElement;
		readonly labels: Record<keyof IFindInputState, string>;
		readonly buttonStyles: IButtonStyles;
	};
}

export class FindInput<Flexible extends boolean = false> extends Disposable {
	public readonly domNode: HTMLElement;
	public readonly inputBox: HistoryInputBox<Flexible>;

	private readonly toggles = new Map<keyof IFindInputState, Button>();
	private readonly optionChanged = this._register(new Emitter<keyof IFindInputState>());
	public readonly onDidOptionChange = this.optionChanged.event;
	private readonly input = this._register(new Emitter<string>());
	public readonly onInput = this.input.event;
	private composing = false;
	private settingValue = false;

	constructor(inputBox: HistoryInputBox<Flexible>, controls?: IFindInputOptions<Flexible>['commonFindToggles']) {
		super();
		this.inputBox = this._register(inputBox);
		this.domNode = this.inputBox.element;
		if (controls) {
			for (const [key, icon] of [
				['matchCase', Lxicon.caseSensitive], ['wholeWord', Lxicon.wholeWord], ['isRegex', Lxicon.regex],
			] as const) {
				const label = controls.labels[key];
				this.toggles.set(key, this._register(new Button(controls.container, {
					...controls.buttonStyles, size: 'small', label, title: label, icon, iconOnly: true, checked: false,
					onClick: () => this.optionChanged.fire(key),
				})));
			}
		}

		const element = inputBox.inputElement;
		this._register(addDisposableListener(element, 'compositionstart', () => { this.composing = true; }));
		this._register(addDisposableListener(element, 'compositionend', () => {
			if (!this.composing) return;
			this.composing = false;
			this.input.fire(inputBox.value);
		}));
		// A history selection updates the value without dispatching a DOM input event.
		this._register(addDisposableListener<InputEvent>(element, 'input', event => {
			if (event.isComposing) this.composing = true;
		}, true));
		this._register(inputBox.onDidChange(value => {
			if (!this.composing && !this.settingValue) this.input.fire(value);
		}));
	}

	public get isImeSessionInProgress(): boolean { return this.composing; }

	public setValue(value: string): void {
		this.composing = false;
		this.settingValue = true;
		try { this.inputBox.value = value; }
		finally { this.settingValue = false; }
	}

	public setOptions(state: IFindInputState): void {
		for (const [key, button] of this.toggles) button.checked = state[key];
	}
}
