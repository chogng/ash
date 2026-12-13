import { isReducedMotion } from '../../../../base/browser/ui/animations/animations.js';
import { Disposable, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { PartGridReflow } from './partGridReflow.js';

/** Sample a running transition before cancelling it when two moves overlap. */
export class PartGridMotion extends Disposable {
	private readonly active = this._register(new MutableDisposable<PartGridReflow>());

	run(cells: readonly HTMLElement[], arrange: () => void): void {
		const before = new Map<HTMLElement, DOMRect>();
		for (const cell of cells) {
			if (cell.isConnected && !isReducedMotion(cell)) before.set(cell, cell.getBoundingClientRect());
		}
		this.active.clear();
		arrange();
		if (before.size) this.active.value = new PartGridReflow(before);
	}
}
