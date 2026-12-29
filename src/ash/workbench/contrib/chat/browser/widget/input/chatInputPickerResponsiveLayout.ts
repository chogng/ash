import { addDisposableListener } from '../../../../../../base/browser/dom.js';
import { observeMutations, observeResize } from '../../../../../../base/browser/observer.js';
import { RunOnceScheduler } from '../../../../../../base/common/async.js';
import { Disposable, DisposableStore } from '../../../../../../base/common/lifecycle.js';

// Preserve a readable model name in toolbars that only compact the Agent picker.
const minimumReadableModelWidth = 48;

export interface IChatInputPickerResponsiveLayoutItem {
	setCompact(compact: boolean): void;
}

/** Keeps the chat input pickers readable as their toolbar changes width. */
export class ChatInputPickerResponsiveLayout extends Disposable {
	private readonly relayout = this._register(new RunOnceScheduler(() => this.layout(), 0));
	private readonly observers = this._register(new DisposableStore());
	/** Intrinsic widths after compacting each preceding group. */
	private readonly footerWidths: number[] = [];
	private footerHeight = 0;
	private footer: {
		readonly element: HTMLElement;
		readonly getGroups: () => readonly (readonly IChatInputPickerResponsiveLayoutItem[])[];
	} | undefined;

	constructor(private readonly toolbar: HTMLElement) {
		super();
		this.observers.add(observeResize(toolbar, () => this.scheduleLayout()));
	}

	public setFooter(element: HTMLElement, getGroups: () => readonly (readonly IChatInputPickerResponsiveLayoutItem[])[]): void {
		this.footer = { element, getGroups };
		this.toolbar.querySelector('.ash-chat-input-agent-selector.compact')?.classList.remove('compact');
		this.observers.clear();
		this.observers.add(observeResize(element, () => this.scheduleLayout()));
		// Labels and visibility can change while the footer retains the same width.
		const invalidate = () => {
			this.footerWidths.length = 0;
			this.scheduleLayout();
		};
		if (element.ownerDocument.fonts) this.observers.add(addDisposableListener(element.ownerDocument.fonts, 'loadingdone', invalidate));
		this.observers.add(observeMutations(element, invalidate, {
			subtree: true, childList: true, characterData: true, attributeFilter: ['hidden'],
		}));
		invalidate();
	}

	/** Action changes often rebuild both toolbars before the next layout. */
	public scheduleLayout(): void {
		if (!this.isDisposed) this.relayout.schedule();
	}

	private layout(): void {
		if (this.footer) {
			this.layoutFooter(this.footer);
			return;
		}
		if (!this.toolbar.isConnected || this.toolbar.clientWidth === 0) return;
		const modeSelector = this.toolbar.querySelector<HTMLElement>('.ash-chat-input-agent-selector');
		const modelSelector = this.toolbar.querySelector<HTMLElement>('.ash-chat-input-model-selector');
		if (!modeSelector || !modelSelector) return;
		modeSelector.classList.remove('compact');
		modelSelector.style.flexShrink = '0';
		const preferredModelWidth = modelSelector.getBoundingClientRect().width;
		modelSelector.style.removeProperty('flex-shrink');
		const availableModelWidth = modelSelector.getBoundingClientRect().width;
		modeSelector.classList.toggle('compact', availableModelWidth + 1 < Math.min(preferredModelWidth, minimumReadableModelWidth));
	}

	private layoutFooter({ element, getGroups }: NonNullable<ChatInputPickerResponsiveLayout['footer']>): void {
		if (!element.isConnected) return;
		const width = element.clientWidth;
		if (!width) return;
		const height = element.clientHeight;
		if (this.footerHeight !== height) {
			this.footerHeight = height;
			this.footerWidths.length = 0;
		}
		const groups = getGroups();
		let measuring = false;
		let compact = true;
		try {
			for (const [index, group] of groups.entries()) {
				if (!group.length) continue;
				// Measure a new threshold only when the previous group no longer fits.
				// Subsequent resizes, even across that threshold, only toggle the labels.
				if (compact && this.footerWidths[index] === undefined) {
					if (!measuring) {
						measuring = true;
						element.classList.add('ash-chat-input-footer-measuring');
						for (const remaining of groups.slice(index)) {
							for (const item of remaining) item.setCompact(false);
						}
					}
					this.footerWidths[index] = element.scrollWidth;
				}
				compact = compact && width < this.footerWidths[index]!;
				for (const item of group) item.setCompact(compact);
			}
		} finally {
			if (measuring) element.classList.remove('ash-chat-input-footer-measuring');
		}
	}
}
