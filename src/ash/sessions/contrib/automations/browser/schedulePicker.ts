import { addDisposableListener, h, stopEvent } from '../../../../base/browser/dom.js';
import { ContextView, ContextViewFocusRestore } from '../../../../base/browser/ui/contextview/contextview.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { Action } from '../../../../base/common/actions.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { getNLSLanguage, localize } from '../../../../nls.js';

const digits = (value: number) => String(value).padStart(2, '0');

function setSelected(button: HTMLButtonElement, selected: boolean): void {
	button.classList.toggle('selected', selected);
	button.setAttribute('aria-pressed', String(selected));
}

export class SchedulePicker extends Disposable {
	private readonly listeners = this._register(new DisposableStore());
	private view?: ContextView;
	private readonly yearFirst = getNLSLanguage().startsWith('zh');

	readonly input: HTMLInputElement;

	constructor(parent: HTMLElement, private readonly type: 'date' | 'time' | 'datetime-local', label: string) {
		super();
		const document = parent.ownerDocument;
		const choose = this._register(new Action('automations.chooseValue', localize('automations.chooseValue', 'Choose {0}', label), '', true, () => toggle()));
		choose.icon = type === 'time' ? Lxicon.clockface : Lxicon.calendar;
		// Chromium renders native date segments in the host language even when the app sets lang.
		const placeholder = type === 'date' ? localize('automations.dateFormat', 'MM/DD/YYYY')
			: type === 'datetime-local' ? localize('automations.dateTimeFormat', 'MM/DD/YYYY HH:mm') : undefined;
		const box = this._register(new InputBox(parent, {
			type: type === 'time' ? 'time' : 'text', placeholder, presentation: 'field', ariaLabel: label, actions: [choose],
		}));
		const field = box.element;
		field.classList.add('ash-automation-date-time');
		const input = this.input = box.inputElement;
		if (placeholder) {
			input.size = type === 'date' ? 13 : 20;
			this._register(box.onDidChange(() => this.validateDate()));
		}
		if (type !== 'date') input.setAttribute('aria-required', 'true');
		const trigger = field.querySelector('button')!;
		trigger.setAttribute('aria-haspopup', 'dialog');
		trigger.setAttribute('aria-expanded', 'false');
		const toggle = () => {
			if (this.view?.visible) {
				this.view.hide();
				return;
			}
			if (input.disabled) return;
			const view = this.view ??= this._register(new ContextView(field.closest('dialog') ?? parent));
			const panel = h(document, 'div', { className: 'ash-schedule-picker', attributes: { role: 'dialog', 'aria-label': label } });
			const focus = this.render(panel);
			this.listeners.add(addDisposableListener(panel, 'focusout', event => {
				if (event.relatedTarget && !panel.contains(event.relatedTarget as Node)) view.hide();
			}));
			input.focus();
			if (view.show({
				content: panel, anchor: field, presentation: 'menu', gap: 4,
				focusRestore: ContextViewFocusRestore.Previous,
				onHide: () => {
					trigger.setAttribute('aria-expanded', 'false');
					this.listeners.clear();
				},
			})) {
				trigger.setAttribute('aria-expanded', 'true');
				focus();
			}
		};
		this._register(addDisposableListener(trigger, 'mousedown', event => event.preventDefault()));
		this._register(addDisposableListener(input, 'keydown', event => {
			const separator = type === 'datetime-local' && input.selectionStart === 10 && input.value.length === 10;
			if ((event.key === ' ' && !separator) || event.key === 'F4' || (event.altKey && event.key === 'ArrowDown')) {
				stopEvent(event);
				toggle();
			}
		}));
	}

	/** Keep the schedule's ISO values independent of the localized editing format. */
	get value(): string {
		const text = this.input.value;
		if (!text || this.type === 'time') return text;
		const date = text.slice(0, 10);
		const parts = date.split('/');
		const [year, month, day] = this.yearFirst ? parts : [parts[2], parts[0], parts[1]];
		const iso = [year, month, day].join('-');
		if (!/^\d{4}-\d{2}-\d{2}$/.test(iso) || year === '0000') return '';
		const parsed = new Date(iso);
		if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== iso) return '';
		if (this.type === 'date') return text.length === 10 ? iso : '';
		const time = text.slice(10);
		return /^ ([01]\d|2[0-3]):[0-5]\d$/.test(time) ? iso + 'T' + time.slice(1) : '';
	}

	set value(value: string) {
		if (!value || this.type === 'time') {
			this.input.value = value;
		} else {
			const [year, month, day] = value.slice(0, 10).split('-');
			const date = this.yearFirst ? [year, month, day] : [month, day, year];
			this.input.value = date.join('/') + value.slice(10).replace('T', ' ');
		}
		if (this.type !== 'time') this.validateDate();
	}

	setMinimum(date: string): void {
		this.input.min = date;
		this.validateDate();
	}

	private validateDate(): void {
		const { input, value } = this;
		input.setCustomValidity(!input.value ? '' : !value ? localize('automations.invalidDateFormat', 'Use the format {0}.', input.placeholder)
			: value < input.min ? localize('automations.endBeforeStart', 'End date must be on or after the start date.') : '');
	}

	private render(panel: HTMLElement): () => void {
		const { input, type } = this;
		const document = input.ownerDocument;
		const now = new Date();
		const today = [now.getFullYear(), digits(now.getMonth() + 1), digits(now.getDate())].join('-');
		const combined = type === 'datetime-local';
		const value = input.validity.valid ? this.value : '';
		let date = value.slice(0, 10) || (input.min > today ? input.min : today);
		const time = ((combined ? value.slice(11) : value) || '09:00').slice(0, 5).split(':');
		const save = (value: string) => {
			this.value = value;
			input.dispatchEvent(new Event('input', { bubbles: true }));
			input.dispatchEvent(new Event('change', { bubbles: true }));
			this.view?.hide();
		};
		const action = (parent: HTMLElement, text: string, run: (button: HTMLButtonElement) => void) => {
			const button = h(document, 'button', { attributes: { type: 'button' } }, text);
			this.listeners.add(addDisposableListener(button, 'click', () => run(button)));
			parent.append(button);
			return button;
		};
		let focusDate: (() => void) | undefined;
		if (type !== 'time') {
			const header = h(document, 'div', { className: 'ash-schedule-header' });
			const title = h(document, 'strong', { attributes: { 'aria-live': 'polite' } });
			header.append(title);
			const grid = h(document, 'div', { className: 'ash-schedule-calendar' });
			panel.append(header, grid);
			// Use UTC for calendar arithmetic so local DST transitions cannot skip a day.
			const format = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(getNLSLanguage(), { ...options, timeZone: 'UTC', calendar: 'gregory' });
			const month = format({ year: 'numeric', month: 'long' });
			const weekday = format({ weekday: 'narrow' });
			const full = format({ dateStyle: 'full' });
			for (let i = 0; i < 7; i++) grid.append(h(document, 'span', {}, weekday.format(Date.UTC(2024, 0, i + 1))));
			const minimum = input.min.slice(0, 10) || '0001-01-01';
			const maximum = input.max.slice(0, 10) || '9999-12-31';
			const clamp = (day: Date) => Math.max(Date.parse(minimum), Math.min(Date.parse(maximum), day.getTime()));
			const cursor = new Date(clamp(new Date(date)));
			const days = Array.from({ length: 42 }, () => action(grid, '', button => {
				date = button.value;
				cursor.setTime(Date.parse(date));
				if (combined) refresh();
				else save(date);
			}));
			const refresh = () => {
				title.textContent = month.format(cursor);
				const day = new Date(cursor);
				day.setUTCDate(1);
				day.setUTCDate(1 - (day.getUTCDay() + 6) % 7);
				for (const button of days) {
					const value = day.toISOString().split('T')[0];
					button.value = value;
					button.textContent = String(day.getUTCDate());
					button.disabled = value < minimum || value > maximum;
					button.tabIndex = day.getTime() === cursor.getTime() ? 0 : -1;
					button.classList.toggle('outside', day.getUTCMonth() !== cursor.getUTCMonth());
					button.setAttribute('aria-label', full.format(day));
					setSelected(button, value === date && (combined || input.validity.valid && !!input.value));
					button.setAttribute('aria-current', value === today ? 'date' : 'false');
					day.setUTCDate(day.getUTCDate() + 1);
				}
			};
			const move = (months: number, offset: number) => {
				const next = new Date(cursor);
				if (months) {
					next.setUTCMonth(next.getUTCMonth() + months + 1, 0);
					next.setUTCDate(Math.min(cursor.getUTCDate(), next.getUTCDate()));
				}
				next.setUTCDate(next.getUTCDate() + offset);
				cursor.setTime(clamp(next));
				refresh();
			};
			for (const direction of [-1, 1]) {
				const label = direction < 0 ? localize('automations.previousMonth', 'Previous month') : localize('automations.nextMonth', 'Next month');
				this.listeners.add(new Button(header, {
					presentation: 'secondary', iconOnly: true, label, title: label,
					icon: direction < 0 ? Lxicon.chevronLeft : Lxicon.chevronRight,
					onClick: () => move(direction, 0),
				}));
			}
			refresh();
			focusDate = () => days.find(day => day.tabIndex === 0)?.focus();
			const offsets = new Map([['ArrowRight', 1], ['ArrowLeft', -1], ['ArrowDown', 7], ['ArrowUp', -7]]);
			this.listeners.add(addDisposableListener(grid, 'keydown', event => {
				const offset = offsets.get(event.key);
				const months = event.key === 'PageUp' ? -1 : event.key === 'PageDown' ? 1 : 0;
				if (!offset && !months) return;
				stopEvent(event);
				move(months * (event.shiftKey ? 12 : 1), offset ?? 0);
				focusDate?.();
			}));
		}
		const columns: HTMLButtonElement[][] = [];
		if (type !== 'date') {
			const clock = h(document, 'div', { className: 'ash-schedule-clock' });
			panel.append(clock);
			for (const [index, label] of [localize('automations.hourLabel', 'Hour'), localize('automations.minuteLabel', 'Minute')].entries()) {
				const list = h(document, 'div', { attributes: { role: 'group', 'aria-label': label } });
				clock.append(h(document, 'div', {}, h(document, 'span', {}, label), list));
				const options: HTMLButtonElement[] = [];
				columns.push(options);
				for (let value = 0; value < (index === 0 ? 24 : 60); value++) {
					const option = action(list, digits(value), button => {
						time[index] = digits(value);
						centerTime(button);
						for (const item of options) {
							setSelected(item, item === button);
							item.tabIndex = item === button ? 0 : -1;
						}
					});
					option.tabIndex = value === Number(time[index]) ? 0 : -1;
					setSelected(option, option.tabIndex === 0);
					options.push(option);
				}
				this.listeners.add(addDisposableListener(list, 'keydown', event => {
					const current = options.indexOf(event.target as HTMLButtonElement);
					const next = event.key === 'ArrowDown' ? current + 1 : event.key === 'ArrowUp' ? current - 1 :
						event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1 : undefined;
					if (next !== undefined) {
						stopEvent(event);
						const option = options[(next + options.length) % options.length];
						option.focus();
						option.click();
					} else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
						stopEvent(event);
						columns[1 - index][Number(time[1 - index])].focus();
					}
				}));
			}
		}
		const footer = h(document, 'div', { className: 'ash-schedule-footer' });
		panel.append(footer);
		action(footer, localize('automations.clear', 'Clear'), () => save(''));
		if (type === 'date') {
			action(footer, localize('automations.today', 'Today'), () => save(today)).disabled = today < input.min;
		} else {
			action(footer, localize('automations.done', 'Done'), () => save((combined ? date + 'T' : '') + time.join(':')));
		}
		return () => {
			for (const [index, options] of columns.entries()) {
				centerTime(options[Number(time[index])]);
			}
			if (type === 'time') columns[0][Number(time[0])].focus();
			else focusDate?.();
		};
	}
}

function centerTime(selected: HTMLButtonElement): void {
	const list = selected.parentElement!;
	list.scrollTop = selected.offsetTop - (list.clientHeight - selected.offsetHeight) / 2;
}
