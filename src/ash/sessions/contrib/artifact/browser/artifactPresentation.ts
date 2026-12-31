import { addDisposableListener, getActiveElement, h, isHTMLElement, stopEvent } from '../../../../base/browser/dom.js';
import { exitFullscreen, requestFullscreen } from '../../../../base/browser/fullscreen.js';
import { restoreFocus } from '../../../../base/browser/focus.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import './artifactPresentation.css';

type ArtifactPresentationOptions = {
	/** Request full screen on open and end the presentation when the window leaves it. */
	readonly fullscreenOnOpen?: boolean;
	/** Let a nested interaction consume Escape before leaving the presentation. */
	readonly handleEscape?: () => boolean;
	readonly focusEditor?: () => void;
} & ({
	readonly label: string;
	readonly className: string;
} | {
	/** A live editor keeps its existing surface mounted and owns its visibility. */
	readonly host: HTMLElement;
	readonly focusTarget: HTMLElement;
});

/** A presentation can suspend while its editor is hidden. The editor owns playback. */
export class ArtifactPresentation extends Disposable {
	readonly domNode: HTMLElement;
	private readonly changed = this._register(new Emitter<boolean>());
	readonly onDidChangeOpen = this.changed.event;
	private readonly background: HTMLElement[] = [];
	private returnFocus?: HTMLElement;
	private openState = false;
	private visible = true;

	constructor(owner: Document, private readonly options: ArtifactPresentationOptions) {
		super();
		this.domNode = 'host' in options ? options.host : h(owner, 'section', {
			className: ['ash-artifact-presentation', options.className],
			attributes: { role: 'region', 'aria-label': options.label, tabindex: '0' },
			properties: { hidden: true },
		});
		this._register(addDisposableListener(this.domNode, 'keydown', event => {
			if (!this.isOpen || !this.visible || event.defaultPrevented || event.isComposing || event.key !== 'Escape') return;
			stopEvent(event);
			if (this.options.handleEscape?.()) return;
			if (this.isFullscreen && !options.fullscreenOnOpen) void this.exitFullscreen();
			else this.close();
		}));
		if (options.fullscreenOnOpen) {
			this._register(addDisposableListener(this.domNode, 'fullscreenchange', () => {
				if (!this.isFullscreen) this.close();
			}));
		}
	}

	get isOpen(): boolean { return this.openState; }
	get isFullscreen(): boolean { return this.domNode.ownerDocument.fullscreenElement === this.domNode; }
	get canFullscreen(): boolean { return this.domNode.ownerDocument.fullscreenEnabled && typeof this.domNode.requestFullscreen === 'function'; }

	async enterFullscreen(): Promise<void> {
		if (!this.isOpen || !this.visible || !this.canFullscreen) return;
		try {
			await requestFullscreen(this.domNode);
			// A live surface can still be connected after its presentation has ended.
			if (!this.isOpen || !this.visible) await this.exitFullscreen();
		} catch { /* The in-pane presentation remains available when full screen is denied. */ }
	}

	open(background: Iterable<Element> = []): void {
		if (this.isDisposed) return;
		if (!this.isOpen) {
			const active = getActiveElement(this.domNode.ownerDocument);
			this.returnFocus = isHTMLElement(active) ? active : undefined;
			for (const element of background) {
				if (element !== this.domNode && isHTMLElement(element) && !element.inert) {
					element.inert = true;
					this.background.push(element);
				}
			}
			this.openState = true;
			this.updateVisibility();
			this.changed.fire(true);
			if (this.options.fullscreenOnOpen) void this.enterFullscreen();
		}
		this.focus();
	}

	focus(): void {
		if (!this.isOpen || !this.visible || this.domNode.hidden) return;
		const target = 'focusTarget' in this.options ? this.options.focusTarget : this.domNode;
		target.focus({ preventScroll: true });
	}

	setVisible(visible: boolean): void {
		this.visible = visible;
		if (!visible) void this.exitFullscreen();
		this.updateVisibility();
	}

	private updateVisibility(): void {
		if (!('host' in this.options)) this.domNode.hidden = !this.visible || !this.isOpen;
	}

	close(restore = true): void {
		if (!this.isOpen) return;
		const target = this.returnFocus;
		const exiting = this.exitFullscreen();
		this.reset();
		this.changed.fire(false);
		if (!restore || !this.visible) return;
		const focus = () => {
			if (this.isDisposed || this.isOpen || !this.visible) return;
			if (this.options.focusEditor) this.options.focusEditor();
			else restoreFocus(target);
		};
		// The browser blocks focus outside a fullscreen element until it has finished exiting.
		if (exiting) void exiting.then(focus);
		else focus();
	}

	private reset(): void {
		this.openState = false;
		this.updateVisibility();
		this.returnFocus = undefined;
		for (const element of this.background) element.inert = false;
		this.background.length = 0;
	}

	exitFullscreen(): Promise<void> | undefined {
		if (this.isFullscreen) return exitFullscreen(this.domNode.ownerDocument).catch(() => { /* The window may already be exiting. */ });
	}

	protected override disposeCore(): void {
		void this.exitFullscreen();
		this.reset();
		if (!('host' in this.options)) this.domNode.remove();
		super.disposeCore();
	}
}
