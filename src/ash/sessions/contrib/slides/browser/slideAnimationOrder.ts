import { addDisposableListener, getWindow, h, stopEvent } from '../../../../base/browser/dom.js';
import { GlobalPointerMoveMonitor } from '../../../../base/browser/globalPointerMoveMonitor.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { clamp } from '../../../../base/common/numbers.js';
import { localize } from '../../../../nls.js';
import type { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { WorkbenchList } from '../../../../platform/list/browser/listService.js';
import { defaultListStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { layerName } from '../../canvasEditor/browser/canvasLayersView.js';
import { motionCue, type SlideAnimationRow, type SlideDrop } from '../common/slideAnimation.js';

export const maxTime = 120000;
export const minDuration = 334;

export function stepLabel(row: SlideAnimationRow): string {
	if (!row.step) return localize('sessions.artifacts.slides.opens', 'When the slide opens');
	return row.trigger === 'after' ? localize('sessions.artifacts.slides.after', 'After previous') : localize('sessions.artifacts.slides.clickNumber', 'Click {0}', row.click);
}

interface OrderActions {
	canEdit(row: SlideAnimationRow): boolean;
	select(rows: readonly SlideAnimationRow[]): void;
	move(row: SlideAnimationRow, direction: -1 | 1): void;
	drop(row: SlideAnimationRow, target: SlideDrop): void;
	time(row: SlideAnimationRow, key: 'duration' | 'delay', value: number): void;
}

export class SlideAnimationOrder extends Disposable {
	private readonly list: WorkbenchList<SlideAnimationRow>;
	private readonly drag = this._register(new GlobalPointerMoveMonitor());
	private scale = 2000;
	private rows: readonly SlideAnimationRow[] = [];

	constructor(parent: HTMLElement, configurationService: IConfigurationService, private readonly actions: OrderActions) {
		super();
		const container = h(parent.ownerDocument, 'div', { className: 'ash-slide-order-list' });
		parent.append(container);
		this.list = this._register(new WorkbenchList<SlideAnimationRow>('Slide animation order', container, {
			configurationService, ariaLabel: localize('sessions.artifacts.slides.order', 'Order'),
			styles: { ...defaultListStyles, listActiveSelectionBackground: 'transparent', listInactiveSelectionBackground: 'transparent', listHoverBackground: 'transparent', listActiveSelectionForeground: 'var(--ash-foreground)' },
			getId: row => row.shape.id, getHeight: row => row.first ? 56 : 28, sizing: 'fit-content',
			multipleSelectionSupport: true, focusOnMouseMove: false, selectionNavigation: false,
			keyboardNavigationLabelProvider: { getKeyboardNavigationLabel: row => layerName(row.shape) },
			accessibilityProvider: { getAriaLabel: row => stepLabel(row) + ', ' + layerName(row.shape) },
			renderItem: (row, index) => this.render(row, index, container.ownerDocument),
			reorder: {
				getDragHandle: index => actions.canEdit(this.rows[index]) ? this.list.row(index)?.querySelector<HTMLElement>('.ash-slide-order-name') ?? undefined : undefined,
				getRangeEnd: index => index + 1, onHover: () => { },
				resolveDrop: (source, target, sector) => {
					const row = this.rows[source], step = this.rows[target].step;
					const position = sector === 'top' && step ? 'before' : sector === 'bottom' ? 'after' : 'over';
					const targetStep: SlideDrop = position === 'over' ? { join: step } : { after: step - Number(position === 'before'), start: 'click' };
					if (position === 'over' && row.step === step) return;
					return { position, drop: () => actions.drop(row, targetStep) };
				},
			},
		}));
		this._register(this.list.onDidChangeSelection(({ items, browserEvent }) => {
			if (browserEvent) actions.select(items);
		}));
		this._register(addDisposableListener(container, 'keydown', event => {
			const row = this.list.activeItem;
			if (row && event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
				stopEvent(event);
				actions.move(row, event.key === 'ArrowUp' ? -1 : 1);
			}
		}, true));
		this._register(addDisposableListener(container, 'pointerdown', event => this.beginTimingDrag(event), true));
		this._register(addDisposableListener(getWindow(container), 'keydown', event => {
			if (event.key === 'Escape' && this.drag.isMonitoring()) {
				stopEvent(event);
				this.drag.stopMonitoring(true);
			}
		}, true));
	}

	update(rows: readonly SlideAnimationRow[], selected: ReadonlySet<string>): void {
		if (rows !== this.rows) {
			this.drag.stopMonitoring(true);
			this.rows = rows;
			const end = rows.reduce((max, { shape }) => Math.max(max, (shape.motion.cue?.delay ?? 0) + shape.motion.duration), 0);
			this.scale = Math.ceil((end + 500) / 2000) * 2000;
			this.list.items = rows;
		}
		const indexes = rows.flatMap(({ shape }, i) => selected.has(shape.id) ? [i] : []);
		this.list.setSelection(indexes);
		const active = indexes.at(-1) ?? (rows.length ? 0 : -1);
		if (this.list.activeIndex !== active) this.list.setActiveIndex(active);
	}

	private render(row: SlideAnimationRow, index: number, doc: Document): HTMLElement {
		const root = h(doc, 'div', { className: 'ash-slide-order-item' });
		if (row.first) root.append(h(doc, 'div', { className: 'ash-slide-order-heading' }, stepLabel(row)));
		const bar = h(doc, 'span', { className: 'ash-slide-order-bar' }, h(doc, 'span', { className: 'ash-slide-order-resize' }));
		const cue = motionCue(row.shape);
		bar.classList.toggle('exit', !!cue.exit);
		bar.dataset.index = String(index);
		bar.style.left = cue.delay / this.scale * 100 + '%';
		bar.style.width = row.shape.motion.duration / this.scale * 100 + '%';
		const track = h(doc, 'span', { className: 'ash-slide-order-track', attributes: { 'aria-hidden': 'true' } }, bar);
		const name = h(doc, 'span', { className: 'ash-slide-order-name' }, layerName(row.shape));
		root.append(h(doc, 'div', { className: 'ash-slide-order-row' }, name, track));
		return root;
	}

	private beginTimingDrag(event: PointerEvent): void {
		if (event.button !== 0 || !event.isPrimary) return;
		const bar = (event.target as Element).closest<HTMLElement>('.ash-slide-order-bar');
		if (!bar) return;
		const row = this.rows[Number(bar.dataset.index)];
		if (!this.actions.canEdit(row)) return;
		stopEvent(event);
		const key = event.target === bar ? 'delay' : 'duration';
		const css = key === 'delay' ? 'left' : 'width';
		const original = key === 'delay' ? motionCue(row.shape).delay : row.shape.motion.duration;
		const ratio = this.scale / bar.parentElement!.getBoundingClientRect().width;
		let value = original;
		this.drag.startMonitoring(bar, event.pointerId, event.buttons, next => {
			const delta = next.clientX - event.clientX;
			value = Math.abs(delta) < 2 ? original : clamp(Math.round((original + delta * ratio) / 50) * 50, key === 'delay' ? 0 : minDuration, maxTime);
			bar.style[css] = value / this.scale * 100 + '%';
		}, end => {
			bar.style[css] = original / this.scale * 100 + '%';
			if (value !== original && (end?.type === 'pointerup' || end?.type === 'mouseup')) this.actions.time(row, key, value);
		}, event.pointerType);
	}
}
