import { runWhenWindowIdle } from '../../../../base/browser/dom.js';
import { Disposable, MutableDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import type { SheetCalculation } from '../common/sheetFormula.js';
import type { Worksheet } from '../common/worksheet.js';
import { SheetWorkerClient, type SheetWorkerStartup } from './sheetWorkerClient.js';

interface WorkerHost {
	worker: Pick<SheetWorkerStartup, 'prepare' | 'take' | 'onWillReleaseWorkers'>;
	sheet(): Worksheet;
	updated(): void;
}

// Bound the local fallback when workers are unavailable.
const batchSize = 256;

/** Each grid owns either a dedicated calculation worker or one idle callback.
 * A replacement calculation invalidates the previous worker and its replies. */
export class SheetCalculationScheduler extends Disposable {
	private readonly pending = this._register(new MutableDisposable<IDisposable>());
	private readonly worker = this._register(new MutableDisposable<SheetWorkerClient>());
	private failed = false;
	private releaseAfterUpdate = false;

	constructor(private readonly window: Window, private readonly current: () => SheetCalculation, private readonly host?: WorkerHost) {
		super();
		if (host) this._register(host.worker.onWillReleaseWorkers(() => {
			// SheetCalculation keeps the published values. The next edit sends a
			// new snapshot, so a retained window needs no copy of the Wasm graph.
			if (this.busy) this.releaseAfterUpdate = true;
			else this.worker.clear();
		}));
	}

	get busy(): boolean { return !!this.worker.value?.busy; }
	get view() { return this.worker.value?.results ?? this.current(); }

	prepare(): void {
		if (!this.isDisposed && !this.worker.value && !this.failed) this.host?.worker.prepare();
	}

	private fallback(): void {
		this.failed = true;
		this.worker.clear();
		this.schedule();
		this.host?.updated();
	}

	schedule(): void {
		if (this.isDisposed) return;
		const calculation = this.current();
		const current = this.worker.value;
		if (current?.calculation !== calculation || !calculation.workerSafe) {
			this.releaseAfterUpdate = false;
			const host = this.host;
			// workerSafe scans a new sheet. Asking for an exact count after an
			// edit would rebuild the entire local index before restarting Wasm.
			const useWorker = host && !this.failed && calculation.workerSafe && calculation.hasPendingFormulas;
			const reuse = useWorker ? current?.detach() : undefined;
			this.worker.clear();
			if (useWorker) {
				try {
					this.worker.value = new SheetWorkerClient(calculation, host.sheet(), reuse ?? host.worker.take(),
						() => {
							if (this.releaseAfterUpdate) this.worker.clear();
							host.updated();
						}, () => this.fallback());
				} catch {
					this.failed = true;
				}
			}
		}
		if (this.worker.value || !calculation.hasPendingFormulas) {
			this.pending.clear();
			this.worker.value?.schedule();
			return;
		}
		if (this.pending.value) return;
		this.pending.value = runWhenWindowIdle(this.window, idle => {
			this.pending.clear();
			if (this.isDisposed) return;
			// Bound both expensive formulas and cheap batches on coarse clocks.
			// A timeout still allows progress when the window stays busy.
			const end = this.window.performance.now() + 4;
			let count = 0;
			this.current().calculateBatch(() => ++count >= batchSize || this.window.performance.now() >= end
				|| !idle.didTimeout && idle.timeRemaining() < 1);
			this.schedule();
		}, 100);
	}
}
