import type { AnchorAlignment, AnchorAxisAlignment, AnchorPosition } from '../contextview/contextview.js';
import type { HoverContent, HoverPersistence, IDelayedHoverOptions, IHoverAppearanceOptions, IHoverLifecycleOptions } from './hover.js';
import type { IDisposable } from '../../../common/lifecycle.js';
import { toDisposable } from '../../../common/lifecycle.js';
import { CancellationToken } from '../../../common/cancellation.js';

/** Base-owned inputs understood by any managed Hover implementation. */
export interface HoverDelegateSetupOptions {
	readonly target: HTMLElement;
	readonly commandId?: string;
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

/** Native-title fallback for base controls used before Workbench startup. */
class NativeTitleHover implements IManagedHover {
	readonly visible = false;
	private readonly previousTitle: string | null;
	private disposed = false;

	constructor(private readonly target: HTMLElement, content: HoverContent) {
		this.previousTitle = target.getAttribute('title');
		this.update(content);
	}

	show(): void { }

	hide(): void { }

	update(content: HoverContent): void {
		if (this.disposed) return;
		const value = typeof content === 'function' ? content(CancellationToken.None) : content;
		const title = typeof value === 'string' ? value : value?.textContent;
		if (title) {
			this.target.setAttribute('title', title);
		} else {
			this.target.removeAttribute('title');
		}
	}

	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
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
