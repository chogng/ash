import type { Worksheet } from '../../../../../../.build/sheet-calc/web/ash_sheet_calc.js';
import { calculateFunction, calculationSignatures, type Argument } from '../common/sheetFunctionRuntime.js';
import type { PackedCalculation, SheetMetadata } from '../common/sheetPacket.js';

// Rust owns parsing, evaluation order, caching, dependencies and spill placement.
// Keep the same allowlist, defaults and bounds as synchronous foreground reads.
const signatures = calculationSignatures();
const tasks = (globalThis as { scheduler?: { yield?(): Promise<void>; }; }).scheduler;
const catalog = {
	invoke(name: string, args: Argument[]) {
		try { return calculateFunction(name, args); }
		catch (error) { throw error instanceof Error && error.message.startsWith('#') ? error.message : '#ERROR!'; }
	},
};

export class SheetWasmWorker implements PackedCalculation {
	private sheet?: Worksheet;
	constructor(private readonly ready: Promise<typeof Worksheet>) { }

	async $calculate(packet: ArrayBuffer, metadata?: SheetMetadata): Promise<ArrayBuffer> {
		if (metadata) {
			const Core = await this.ready;
			this.sheet?.free();
			this.sheet = new Core(catalog, signatures);
			for (const { name, range: r } of metadata.names ?? []) this.sheet.range(name, r.top, r.left, r.bottom, r.right);
			for (const r of metadata.merges ?? []) this.sheet.range('', r.top, r.left, r.bottom, r.right);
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
