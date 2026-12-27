import './simpleFindWidget.css';
import { addDisposableListener, h, stopEvent } from '../../../../../base/browser/dom.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import type { IFindInputState } from '../../../../../base/browser/ui/findinput/findInput.js';
import { RunOnceScheduler } from '../../../../../base/common/async.js';
import { IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextScopedFindInput } from '../../../../../platform/history/browser/contextScopedHistoryWidget.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { Disposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { defaultButtonStyles, defaultInputBoxStyles } from '../../../../../platform/theme/browser/defaultStyles.js';

interface IFindOptions {
	readonly label: string;
	readonly placeholder: string;
	readonly previousLabel: string;
	readonly nextLabel: string;
	readonly closeLabel: string;
	readonly optionLabels: Record<keyof IFindInputState, string>;
	onToggle(key: keyof IFindInputState): void;
	onInput(value: string): void;
	onNavigate(previous: boolean): void;
	onClose(): void;
}

/** Presents find controls while the host owns the query, matches, and search scope. */
export class SimpleFindWidget extends Disposable {
	public readonly contextKeyService: IContextKeyService;
	private readonly element: HTMLElement;
	private readonly input: ContextScopedFindInput;
	private readonly status: HTMLElement;
	private readonly previousButton: Button;
	private readonly nextButton: Button;
	private readonly updateHistory = this._register(new RunOnceScheduler(() => {
		if (!this.isComposing) this.input.inputBox.addToHistory();
	}, 500));

	constructor(
		container: HTMLElement, options: IFindOptions,
		@IContextKeyService contextKeys: IContextKeyService,
		@IInstantiationService instantiation: IInstantiationService,
	) {
		super();
		const document = container.ownerDocument;
		this.element = h(document, 'section', { className: 'ash-simple-find' });
		this.element.hidden = true;
		this.element.setAttribute('role', 'search');
		this.element.setAttribute('aria-label', options.label);
		container.append(this.element);
		this.contextKeyService = this._register(contextKeys.createScoped(this.element));
		this._register(toDisposable(() => this.element.remove()));

		const row = h(document, 'div', { className: 'ash-simple-find-row' });
		const query = h(document, 'div', { className: 'ash-simple-find-query' });
		const actions = h(document, 'div', { className: 'ash-simple-find-actions' });
		this.status = h(document, 'span', { className: 'ash-simple-find-status' });
		this.status.setAttribute('role', 'status');
		this.status.setAttribute('aria-live', 'polite');
		this.element.append(row);
		row.append(query, this.status, actions);

		const controls = h(document, 'div', { className: 'ash-simple-find-options' });
		this.input = this._register(instantiation.createInstance(ContextScopedFindInput<false>, query, {
			inputBoxStyles: defaultInputBoxStyles,
			presentation: 'compact',
			label: options.placeholder,
			commonFindToggles: { container: controls, labels: options.optionLabels, buttonStyles: defaultButtonStyles },
		}));
		query.append(controls);
		this._register(this.input.onDidOptionChange(options.onToggle));
		this._register(this.input.onInput(value => {
			this.updateHistory.cancel();
			if (this.input.inputBox.isNowhereInHistory()) this.updateHistory.schedule();
			options.onInput(value);
		}));
		this.previousButton = this._register(new Button(actions, {
			...defaultButtonStyles, size: 'small', iconOnly: true, icon: Lxicon.chevronUp,
			label: options.previousLabel, title: options.previousLabel, enabled: false,
			onClick: () => options.onNavigate(true),
		}));
		this.nextButton = this._register(new Button(actions, {
			...defaultButtonStyles, size: 'small', iconOnly: true, icon: Lxicon.chevronDown,
			label: options.nextLabel, title: options.nextLabel, enabled: false,
			onClick: () => options.onNavigate(false),
		}));
		this._register(new Button(actions, {
			...defaultButtonStyles, size: 'small', iconOnly: true, icon: Lxicon.close,
			label: options.closeLabel, title: options.closeLabel, onClick: () => options.onClose(),
		}));

		const input = this.getFindInputDomNode();
		this._register(addDisposableListener(this.element, 'keydown', event => {
			if (this.isComposing || event.isComposing || event.keyCode === 229) { return; }
			if (event.key === 'Escape') {
				stopEvent(event);
				options.onClose();
			} else if (event.key === 'Enter' && event.target === input) {
				stopEvent(event);
				options.onNavigate(event.shiftKey);
			}
		}));
	}

	public getDomNode(): HTMLElement { return this.element; }
	public getFindInputDomNode(): HTMLInputElement { return this.input.inputBox.inputElement; }
	public get isComposing(): boolean { return this.input.isImeSessionInProgress; }
	public get inputValue(): string { return this.input.inputBox.value; }
	public set inputValue(value: string) {
		if (value !== this.inputValue) this.updateHistory.cancel();
		this.input.setValue(value);
	}

	public setOptions(state: IFindInputState): void { this.input.setOptions(state); }

	public focusFindBox(): void {
		this.input.inputBox.focus();
		this.input.inputBox.select();
	}

	public setResult(message: string, options: { hasMatches: boolean; invalid: boolean; detail: boolean; }): void {
		this.previousButton.enabled = this.nextButton.enabled = options.hasMatches;
		this.getFindInputDomNode().setAttribute('aria-invalid', String(options.invalid));
		this.element.classList.toggle('invalid', options.invalid);
		this.status.classList.toggle('detail', options.detail);
		if (this.status.textContent !== message) { this.status.textContent = message; }
	}
}
