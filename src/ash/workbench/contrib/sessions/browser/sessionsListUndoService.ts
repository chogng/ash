import { toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';

type Undo = () => void | Promise<void>;

interface IPresenter {
	visible(): boolean;
	show(message: string, undo: Undo, closed: () => void): IDisposable;
}

interface IBatch {
	readonly presenter: IPresenter;
	readonly kind: string;
	readonly changes: Undo[];
	running: boolean;
	handle?: IDisposable;
}

/** Collects completed changes in the visible list. Each successful undo consumes one change. */
export class SessionsListUndoService {
	private readonly presenters = new Set<IPresenter>();
	private current?: IBatch;

	registerPresenter(presenter: IPresenter): IDisposable {
		this.presenters.add(presenter);
		return toDisposable(() => {
			this.presenters.delete(presenter);
			if (this.current?.presenter === presenter) this.current.handle?.dispose();
		});
	}

	show(kind: string, changes: readonly Undo[], message: (count: number) => string): boolean {
		const presenter = [...this.presenters].reverse().find(candidate => candidate.visible());
		if (!presenter || !changes.length) return false;
		const previous = this.current;
		const pending = previous?.presenter === presenter && previous.kind === kind && !previous.running
			? [...previous.changes, ...changes] : [...changes];
		previous?.handle?.dispose();
		const batch: IBatch = { presenter, kind, changes: pending, running: false };
		this.current = batch;
		batch.handle = presenter.show(message(pending.length), async () => {
			if (batch.running || this.current !== batch) return;
			batch.running = true;
			try {
				while (pending.length) {
					await pending[pending.length - 1]!();
					pending.pop();
				}
			} finally {
				batch.running = false;
			}
		}, () => {
			if (this.current === batch) this.current = undefined;
		});
		return true;
	}
}
