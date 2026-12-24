import { addDisposableListener, Dimension, h, type IDimension } from '../../base/browser/dom.js';
import { GlobalPointerMoveMonitor } from '../../base/browser/globalPointerMoveMonitor.js';
import { Button } from '../../base/browser/ui/button/button.js';
import { IconLabel } from '../../base/browser/ui/iconlabel/iconlabel.js';
import { ResizableHTMLElement } from '../../base/browser/ui/resizable/resizable.js';
import type { Icon } from '../../base/common/icon.js';
import { Disposable, toDisposable } from '../../base/common/lifecycle.js';
import { Lxicon } from '../../base/common/lxicons.js';
import { clamp } from '../../base/common/numbers.js';
import { localize } from '../../nls.js';
import { defaultButtonStyles } from '../../platform/theme/browser/defaultStyles.js';
import type { Event } from '../../base/common/event.js';
import './media/floatingDetails.css';

const gap = 8;
const headerHeight = 32;

interface IFloatingDetailsContent {
	readonly domNode: HTMLElement;
	readonly minimumWidth: number;
	readonly icon?: Icon;
	readonly onDidChangeTitle?: Event<unknown>;
	getTitle(): string;
	layout(size: IDimension): void;
}

/** Overlays a movable, resizable panel without shrinking the editor. */
export class FloatingDetails extends Disposable {
	private readonly frame: ResizableHTMLElement;
	private readonly drag = this._register(new GlobalPointerMoveMonitor());
	private readonly handle: HTMLButtonElement;
	private readonly pin: Button;
	private pinned = true;
	private left: number | undefined;
	private top = 0;
	private bounds = Dimension.Zero;
	private inset = 0;
	private preferred: IDimension | undefined;

	constructor(editor: HTMLElement, private readonly bar: IFloatingDetailsContent) {
		super();
		this.frame = this._register(new ResizableHTMLElement(editor));
		const root = this.frame.domNode;
		root.classList.add('ash-floating-details');
		const header = h(editor.ownerDocument, 'div', { className: 'ash-floating-details-header' });
		root.append(header, bar.domNode);
		this._register(toDisposable(() => {
			if (bar.domNode.parentElement === root) bar.domNode.remove();
		}));
		this.handle = h(editor.ownerDocument, 'button');
		this.handle.type = 'button';
		this.handle.title = localize('sessions.details.move', 'Drag or use arrow keys to move. Press Home to reset.');
		header.append(this.handle);
		this.pin = this._register(new Button(header, {
			...defaultButtonStyles, label: '', iconOnly: true, presentation: 'quiet', icon: Lxicon.pinFilled,
			onClick: () => { this.pinned = !this.pinned; this.updateExpansion(); },
		}));
		this.pin.element.setAttribute('aria-label', localize('sessions.details.pin', 'Keep panel expanded'));
		this._register(addDisposableListener(this.handle, 'pointerdown', event => {
			if (event.button !== 0) return;
			const left = this.currentLeft;
			const top = this.top;
			this.drag.startMonitoring(this.handle, event.pointerId, event.buttons, move => {
				this.move(left + move.clientX - event.clientX, top + move.clientY - event.clientY);
			}, () => this.updateExpansion(), event.pointerType);
		}));
		this._register(addDisposableListener(this.handle, 'dblclick', () => this.reset()));
		this._register(addDisposableListener(this.handle, 'keydown', event => {
			const step = event.shiftKey ? 50 : 10;
			switch (event.key) {
				case 'Home': this.reset(); break;
				case 'ArrowLeft': this.move(this.currentLeft - step, this.top); break;
				case 'ArrowRight': this.move(this.currentLeft + step, this.top); break;
				case 'ArrowUp': this.move(this.currentLeft, this.top - step); break;
				case 'ArrowDown': this.move(this.currentLeft, this.top + step); break;
				default: return;
			}
			event.preventDefault();
			event.stopPropagation();
		}));
		let right = 0;
		let bottom = 0;
		this._register(this.frame.onDidWillResize(() => {
			const { width, height } = this.frame.size;
			right = Math.min(this.bounds.width, this.currentLeft + width);
			bottom = Math.min(this.bounds.height, this.top + height);
			this.left = right - width;
			this.top = bottom - height;
		}));
		this._register(this.frame.onDidResize(event => {
			this.preferred = event.dimension;
			this.move(event.west ? right - event.dimension.width : this.currentLeft,
				event.north ? bottom - event.dimension.height : this.top);
		}));
		for (const type of ['pointerenter', 'pointerleave', 'focusin', 'focusout'] as const) {
			this._register(addDisposableListener(root, type, () => this.updateExpansion()));
		}
		const title = this._register(new IconLabel(this.handle, { label: bar.getTitle(), icon: bar.icon }));
		if (bar.onDidChangeTitle) this._register(bar.onDidChangeTitle(() => title.setLabel(bar.getTitle(), undefined, { icon: bar.icon })));
	}

	private get currentLeft(): number { return this.left ?? this.bounds.width - this.frame.size.width; }

	private reset(): void {
		this.left = undefined;
		this.top = 0;
		this.render();
	}

	private move(left: number, top: number): void {
		this.left = clamp(left, 0, this.bounds.width - this.frame.size.width);
		this.top = clamp(top, 0, this.bounds.height - this.frame.size.height);
		this.render();
	}

	private updateExpansion(): void {
		const root = this.frame.domNode;
		const expanded = this.pinned || this.drag.isMonitoring() || root.matches(':hover, :focus-within');
		root.classList.toggle('collapsed', !expanded);
		this.pin.icon = this.pinned ? Lxicon.pinFilled : Lxicon.pin;
		this.pin.element.setAttribute('aria-pressed', String(this.pinned));
		this.frame.enableSashes(expanded, expanded, expanded, expanded);
	}

	private render(): void {
		const { width, height } = this.frame.size;
		Object.assign(this.frame.domNode.style, {
			left: `${gap + Math.min(this.currentLeft, this.bounds.width - width)}px`,
			top: `${this.inset + gap + Math.min(this.top, this.bounds.height - height)}px`,
		});
		Object.assign(this.bar.domNode.style, { left: '0', top: `${headerHeight}px`, width: '100%', height: `calc(100% - ${headerHeight}px)` });
		this.bar.layout({ width, height: Math.max(0, height - headerHeight) });
	}

	layout(dimension: IDimension, inset: number, width: number): IDimension {
		this.inset = inset;
		this.bounds = new Dimension(Math.max(0, dimension.width - 2 * gap), Math.max(0, dimension.height - inset - 2 * gap));
		this.frame.minSize = Dimension.Zero;
		this.frame.maxSize = this.bounds;
		this.frame.minSize = new Dimension(Math.min(this.bar.minimumWidth, this.bounds.width), Math.min(120, this.bounds.height));
		this.frame.layout(this.preferred?.height ?? 400, this.preferred?.width ?? width);
		this.render();
		this.updateExpansion();
		return this.frame.size;
	}
}
