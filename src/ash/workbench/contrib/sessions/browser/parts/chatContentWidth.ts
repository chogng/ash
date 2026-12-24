import { addDisposableListener, h, stopEvent } from '../../../../../base/browser/dom.js';
import { trackFocus } from '../../../../../base/browser/focus.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { derived, observableValue } from '../../../../../base/common/observable.js';
import { localize } from '../../../../../nls.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { ChatConfiguration } from '../../../chat/common/constants.js';
import { CHAT_DEFAULT_MAX_CONTENT_WIDTH, IChatLayoutService, toCssContentWidth } from '../../../chat/common/widget/chatLayoutService.js';
import { chatContentWidthHelp, chatContentWidthTitle } from '../chat/chatPresentation.js';
import './media/chatContentWidth.css';

export class ChatContentWidthController extends Disposable {
	private readonly picker = this._register(new MutableDisposable<DisposableStore>());
	private readonly preview = observableValue<{ width: number; } | undefined>(this, undefined);
	readonly widthPreview = this.preview.map(value => value?.width);
	readonly maxContentWidth = derived(reader => this.widthPreview.read(reader) ?? this.layout.maxContentWidth.read(reader));

	constructor(
		@IConfigurationService private readonly configuration: IConfigurationService,
		@IChatLayoutService private readonly layout: IChatLayoutService,
		@INotificationService private readonly notifications: INotificationService,
	) {
		super();
	}

	show(windowContainer: HTMLElement, column: HTMLElement | undefined, focusChat: () => void): void {
		const resources = new DisposableStore();
		this.picker.value = resources;
		const document = windowContainer.ownerDocument;
		const stops = [
			{ width: 600, label: localize('sessions.chatContentWidth.narrow', 'Narrow') },
			{ width: CHAT_DEFAULT_MAX_CONTENT_WIDTH, label: localize('sessions.chatContentWidth.default', 'Default') },
			{ width: 960, label: localize('sessions.chatContentWidth.wide', 'Wide') },
			{ width: Number.POSITIVE_INFINITY, label: localize('sessions.chatContentWidth.fill', 'Fill') },
		];
		const slider = h(document, 'input', {
			attributes: {
				type: 'range', min: '0', max: String(stops.length - 1), step: '1',
				'aria-label': chatContentWidthTitle(), 'aria-description': chatContentWidthHelp(),
			}
		});
		const track = h(document, 'div', { className: 'ash-setting-percentage-controls' }, slider);
		const labels = stops.map(stop => h(document, 'span', {
			attributes: { 'aria-hidden': 'true' },
		}, stop.label));
		const custom = h(document, 'div', { className: 'ash-chat-content-width-custom' });
		const bar = h(document, 'div', { className: 'ash-chat-content-width-bar' }, custom, track, ...labels);
		const overlay = h(document, 'div', { className: 'ash-chat-content-width-preview' }, bar);
		(column ?? windowContainer).append(overlay);
		const initial = this.maxContentWidth.get();
		const render = (width: number) => {
			// The guides normally inherit the live column width, including the split override.
			if (!column) overlay.style.setProperty('--ash-chat-content-max-width', toCssContentWidth(width));
			const selected = stops.findIndex(stop => stop.width === width);
			// A custom IDE value stays intact until the user chooses a preset.
			const index = selected >= 0 ? selected : stops.reduce((best, stop, i) =>
				Math.abs(stop.width - width) < Math.abs(stops[best].width - width) ? i : best, 0);
			custom.hidden = selected >= 0;
			custom.textContent = selected < 0 ? `${width} px` : '';
			slider.valueAsNumber = index;
			slider.style.setProperty('--ash-slider-percent', `${100 * index / (stops.length - 1)}%`);
			slider.setAttribute('aria-valuetext', stops[selected]?.label ?? custom.textContent);
			labels.forEach((label, i) => label.classList.toggle('selected', i === selected));
		};
		const preview = (width: number) => {
			this.preview.set({ width }, undefined);
			render(width);
		};
		const finish = (cancel = false) => {
			if (resources.isDisposed) return;
			const current = this.preview.get();
			this.picker.clear();
			if (cancel || !current || current.width === initial) {
				this.preview.set(undefined, undefined);
				if (cancel) focusChat();
				return;
			}
			// Keep the preview in place until the configuration observer takes over.
			const value = current.width === Number.POSITIVE_INFINITY ? 0 : current.width;
			void this.configuration.updateValue(ChatConfiguration.MaxContentWidth, value === CHAT_DEFAULT_MAX_CONTENT_WIDTH ? undefined : value, ConfigurationTarget.USER_LOCAL)
				.catch(error => this.notifications.error(localize('sessions.chatContentWidth.saveFailed', 'Could not save the chat content width. {0}', String(error))))
				.finally(() => {
					if (this.preview.get() === current) this.preview.set(undefined, undefined);
				});
		};
		resources.add(addDisposableListener(slider, 'input', () => preview(stops[slider.valueAsNumber].width)));
		labels.forEach((label, i) => resources.add(addDisposableListener(label, 'click', () => preview(stops[i].width))));
		resources.add(addDisposableListener(slider, 'dblclick', () => preview(CHAT_DEFAULT_MAX_CONTENT_WIDTH)));
		resources.add(addDisposableListener(slider, 'keydown', event => {
			if (event.key !== 'Escape' || event.isComposing) return;
			stopEvent(event);
			finish(true);
		}));
		// A responsive grid rebuild can detach and refocus the same slider in one turn.
		const focus = resources.add(trackFocus(bar));
		resources.add(focus.onDidBlur(() => finish()));
		// Some toolbar buttons retain focus on pointerdown. Let their original click go through.
		resources.add(addDisposableListener(document, 'pointerdown', event => {
			if (!event.composedPath().includes(bar)) finish();
			else if (event.target !== slider) event.preventDefault();
		}, true));
		resources.add(toDisposable(() => overlay.remove()));
		render(initial);
		slider.focus({ preventScroll: true });
	}
}
