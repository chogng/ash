import { addDisposableListener, stopEvent } from '../../../../base/browser/dom.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import './artifactPreview.css';

interface ArtifactPreviewOptions<T> {
	render(content: T): void;
	clear(): void;
	/** When the preview replaces the editor, move focus into it and return on Escape. */
	readonly focusEditor?: () => void;
}

/** Displays an editor's rendered output in place or alongside the source. */
export class ArtifactPreview<T extends string | object> extends Disposable {
	private readonly changed = this._register(new Emitter<boolean>());
	readonly onDidChangeOpen = this.changed.event;
	private content?: T;

	constructor(readonly domNode: HTMLElement, private readonly options: ArtifactPreviewOptions<T>) {
		super();
		domNode.classList.add('ash-artifact-preview');
		domNode.hidden = true;
		if (options.focusEditor) {
			this._register(addDisposableListener(domNode, 'keydown', event => {
				if (!this.isOpen || event.defaultPrevented || event.isComposing || event.key !== 'Escape') return;
				stopEvent(event);
				this.close();
			}));
		}
	}

	get isOpen(): boolean { return this.content !== undefined; }

	open(content: T): void {
		if (this.isDisposed || this.content === content) return;
		const opening = !this.isOpen;
		this.content = content;
		if (opening) {
			this.domNode.hidden = false;
			this.changed.fire(true);
		}
		try {
			this.options.render(content);
		} catch (error) {
			this.close();
			throw error;
		}
		if (opening && this.options.focusEditor) this.focus();
	}

	focus(): void {
		if (this.isOpen) this.domNode.focus({ preventScroll: true });
	}

	close(restore = true): void {
		if (!this.isOpen) return;
		this.clear();
		this.changed.fire(false);
		if (restore) this.options.focusEditor?.();
	}

	private clear(): void {
		this.content = undefined;
		this.domNode.hidden = true;
		this.options.clear();
	}

	protected override disposeCore(): void {
		if (this.isOpen) this.clear();
		this.domNode.remove();
		super.disposeCore();
	}
}
