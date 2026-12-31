import type { Worksheet } from '../../../../../../.build/sheet-calc/web/ash_sheet_calc.js';
import { workerWorksheet } from '../common/sheetRuntime.js';
import type { SheetMetadata } from '../common/sheetPacket.js';

const tasks = (globalThis as { scheduler?: { yield?(): Promise<void>; }; }).scheduler;

export class SheetWasmWorker {
	private sheet?: Worksheet;
	constructor(private readonly ready: Promise<typeof Worksheet>) { }

	async $calculate(packet: ArrayBuffer, metadata?: SheetMetadata): Promise<ArrayBuffer> {
		if (metadata) {
			const Core = await this.ready;
			this.sheet?.free();
			this.sheet = workerWorksheet(Core, metadata);
		}
		const sheet = this.sheet;
		if (!sheet) throw new Error('Missing initial worksheet');
		sheet.begin(new Uint8Array(packet));
		let end = performance.now() + 12;
		while (!sheet.step(256)) {
			if (performance.now() < end) continue;
			// Keep one continuation. Nested timers can be clamped during long sweeps.
			await (tasks?.yield?.() ?? new Promise<void>(resolve => setTimeout(resolve, 0)));
			end = performance.now() + 12;
		}
		return sheet.finish().buffer as ArrayBuffer;
	}

	dispose(): void {
		this.sheet?.free();
		this.sheet = undefined;
	}
}
