import type { AnchorAlignment, AnchorAxisAlignment, AnchorPosition } from '../contextview/contextview.js';
import type { HoverContent, HoverPersistence, IDelayedHoverOptions, IHoverAppearanceOptions, IHoverLifecycleOptions } from './hover.js';
import type { ResolvedKeybinding } from '../../../common/keybindings.js';
import type { IDisposable } from '../../../common/lifecycle.js';
import { toDisposable } from '../../../common/lifecycle.js';
import { CancellationToken } from '../../../common/cancellation.js';

/** A pause ends the crossing early. Continuous movement cannot extend it indefinitely. */
export const HoverHideDelay = 80;
export const HoverPointerGracePeriod = 200;

/** Base-owned inputs understood by any managed Hover implementation. */
export interface HoverDelegateSetupOptions {
	readonly target: HTMLElement;
	/** Allow an icon-only menu item to show its label within the owning popup. */
	readonly allowInMenu?: boolean;
	readonly commandId?: string;
	readonly keybinding?: ResolvedKeybinding;
	/** Element whose context owns the command when the trigger lives outside it. */
	readonly keybindingTarget?: HTMLElement;
	readonly content: HoverContent;
	readonly appearance?: IHoverAppearanceOptions;
	/** Explicit delay in milliseconds or a delay policy resolved by the host. */
	readonly delay?: number | 'standard' | 'reduced' | 'instant';
	readonly groupId?: string;
	readonly persistence?: HoverPersistence;
	readonly anchorAlignment?: AnchorAlignment;
	readonly anchorAxisAlignment?: AnchorAxisAlignment;
	readonly anchorPosition?: AnchorPosition;
	readonly gap?: number;
	readonly trapFocus?: boolean;
	readonly onDidHide?: () => void;
}

/** Mutable handle shared by base controls and the Workbench Hover service. */
export interface IManagedHover extends IDisposable {
	readonly visible: boolean;

	show(focus?: boolean): void;
	hide(): void;
	update(content: HoverContent): void;
}

/**
 * Installs managed Hovers for base controls without depending on a platform
 * service implementation.
 */
export interface IHoverDelegate {
	/** Initial pointer delay before expanding a submenu in this window. */
	readonly submenuHoverDelay?: number;
	/** Keep an expanded submenu while the pointer travels toward it across other rows. */
	readonly submenuPointerIntent?: boolean;
	setupHover(options: HoverDelegateSetupOptions): IManagedHover;
	setupDelayedHover(target: HTMLElement, hoverOptions: (() => IDelayedHoverOptions) | IDelayedHoverOptions, lifecycleOptions?: IHoverLifecycleOptions): IDisposable;
}

const defaultHoverDelegate: IHoverDelegate = {
	setupDelayedHover: (target, options) => new NativeTitleHover(target, () => {
		return (typeof options === 'function' ? options() : options).content;
	}),
	setupHover: (options) => new NativeTitleHover(
		options.target,
		options.content,
	),
};

let hoverDelegate = defaultHoverDelegate;

export function getHoverDelegate(): IHoverDelegate {
	return hoverDelegate;
}

/** Installs a process-local delegate and restores the previous one on dispose. */
export function setHoverDelegate(delegate: IHoverDelegate): IDisposable {
	const previous = hoverDelegate;
	hoverDelegate = delegate;
	return toDisposable(() => {
		if (hoverDelegate === delegate) hoverDelegate = previous;
	});
}

/** Measure only on activation so building a toolbar never forces layout. */
export function repeatsVisibleLabel(target: HTMLElement, text: string, measure = true): boolean {
	if (target.classList.contains('icon-only')) return false;
	const label = measure ? target.innerText ?? target.textContent : target.textContent;
	if (!label || label.trim() !== text.trim()) return false;
	if (measure) {
		// A nested caption or its wrapper can own the clipping.
		if (target.scrollWidth > target.clientWidth || target.scrollHeight > target.clientHeight) return false;
		for (const child of target.querySelectorAll<HTMLElement>('*')) {
			if (child.clientWidth && (child.scrollWidth > child.clientWidth || child.scrollHeight > child.clientHeight) && child.textContent?.trim()) return false;
		}
	}
	return true;
}

/** Read the current caption when a recycled row or a changing label is hovered. */
export function setupLabelHover(label: HTMLElement, target = label): IDisposable {
	return getHoverDelegate().setupDelayedHover(target, () => ({ content: label.textContent ?? '' }));
}

/** Native-title fallback for base controls used before Workbench startup. */
class NativeTitleHover implements IManagedHover {
	readonly visible = false;
	private readonly previousTitle: string | null;
	private disposed = false;
	private content: HoverContent;
	private readonly refresh = () => this.applyTitle(true);

	constructor(private readonly target: HTMLElement, content: HoverContent) {
		this.previousTitle = target.getAttribute('title');
		target.addEventListener('pointerenter', this.refresh);
		target.addEventListener('focus', this.refresh);
		this.update(content);
	}

	show(): void { }

	hide(): void { }

	update(content: HoverContent): void {
		if (this.disposed) return;
		this.content = content;
		this.applyTitle(false);
	}

	private applyTitle(measure: boolean): void {
		const content = this.content;
		const value = typeof content === 'function' ? content(CancellationToken.None) : content;
		const title = typeof value === 'string' ? value : value?.textContent;
		if (title && !repeatsVisibleLabel(this.target, title, measure)) {
			this.target.setAttribute('title', title);
		} else {
			this.target.removeAttribute('title');
		}
	}

	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		this.target.removeEventListener('pointerenter', this.refresh);
		this.target.removeEventListener('focus', this.refresh);
		if (this.previousTitle === null) {
			this.target.removeAttribute('title');
		} else {
			this.target.setAttribute('title', this.previousTitle);
		}
	}

	[Symbol.dispose](): void {
		this.dispose();
	}
}
