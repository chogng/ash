import type { ProgressBar } from '../../../../base/browser/ui/progressbar/progressbar.js';
import { Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { emptyProgressRunner, type IProgressIndicator, type IProgressRunner } from '../../../../platform/progress/common/progress.js';
import type { IEditorGroupView } from '../../../browser/parts/editor/editor.js';

export interface IProgressScope {
	readonly onDidChangeActive: Event<void>;
	readonly isActive: boolean;
}

interface PendingProgress {
	total: number | undefined;
	worked: number;
	ready: boolean;
	timer?: ReturnType<typeof setTimeout>;
}

/** Retains presentation while a view is hidden, without owning the underlying task. */
export class ScopedProgressIndicator extends Disposable implements IProgressIndicator {
	private readonly pending = new Set<PendingProgress>();

	constructor(
		protected readonly progressBar: ProgressBar,
		private readonly scope: IProgressScope,
	) {
		super();
		this.progressBar.element.hidden = true;
		this._register(scope.onDidChangeActive(() => this.render()));
	}

	show(infinite: true, delay?: number): IProgressRunner;
	show(total: number, delay?: number): IProgressRunner;
	show(infiniteOrTotal: true | number, delay = 0): IProgressRunner {
		this.assertNotDisposed();
		const pending: PendingProgress = {
			total: infiniteOrTotal === true ? undefined : infiniteOrTotal,
			worked: 0,
			ready: delay <= 0,
		};
		this.pending.add(pending);
		if (!pending.ready) {
			pending.timer = setTimeout(() => {
				pending.timer = undefined;
				pending.ready = true;
				this.render();
			}, delay);
		}
		this.render();
		return {
			total: value => {
				if (!this.pending.has(pending)) return;
				pending.total = value;
				this.render();
			},
			worked: value => {
				if (!this.pending.has(pending)) return;
				pending.worked += value;
				this.render();
			},
			done: () => {
				if (!this.pending.delete(pending)) return;
				clearTimeout(pending.timer);
				this.render();
			},
		};
	}

	async showWhile(promise: Promise<unknown>, delay?: number): Promise<void> {
		const runner = this.show(true, delay);
		try {
			await promise;
		} catch {
			// Presentation completes on either outcome; the producer handles errors.
		} finally {
			runner.done();
		}
	}

	private render(): void {
		const current = [...this.pending].filter(pending => pending.ready).at(-1);
		this.progressBar.element.hidden = !this.scope.isActive || !current;
		if (current) {
			this.progressBar.value = current.total === undefined ? undefined : current.worked / Math.max(1, current.total);
		}
	}

	protected override disposeCore(): void {
		for (const pending of this.pending) clearTimeout(pending.timer);
		this.pending.clear();
		this.progressBar.element.hidden = true;
		super.disposeCore();
	}
}

/** Each editor replaces the previous reporter. Returning to a tab never replays its old work. */
export class EditorProgressIndicator extends ScopedProgressIndicator {
	private current: IProgressRunner | undefined;

	constructor(bar: ProgressBar, private readonly group: IEditorGroupView) {
		super(bar, { isActive: true, onDidChangeActive: Event.None });
		this._register(group.onDidChangeEditors(event => {
			if (event.kind === 'activeEditorChanged' || (event.kind === 'editorClosed' && !group.activeInput)) {
				this.current?.done();
				this.current = undefined;
			}
		}));
	}

	override show(infinite: true, delay?: number): IProgressRunner;
	override show(total: number, delay?: number): IProgressRunner;
	override show(value: true | number, delay?: number): IProgressRunner {
		// Ash commits the first editor only after setInput completes.
		if (!this.group.activeInput && !this.group.isOpening) return emptyProgressRunner;
		const previous = this.current;
		const element = this.progressBar.element;
		const keepVisible = !element.hidden && !element.hasAttribute('value');
		this.current = value === true ? super.show(true, keepVisible ? 0 : delay) : super.show(value, delay);
		previous?.done();
		return this.current;
	}
}
