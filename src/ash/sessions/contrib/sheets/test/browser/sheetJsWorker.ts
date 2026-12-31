// Structured-clone transport for comparison with the packed production port.
import { cellAddress } from '../../common/sheetCells.js';
import type { Scalar } from '../../common/sheetFunctionRuntime.js';
import { sheetMagic, SheetPackets, type SheetUpdate } from '../../common/sheetPacket.js';
import { Worksheet } from '../../../../../../../.build/sheet-calc/web/ash_sheet_calc.js';
import { SheetWasmWorker } from '../../browser/sheetWasmWorker.js';

export class SheetCalculationWorker {
	private readonly packets = new SheetPackets();
	private readonly worker = new SheetWasmWorker(Promise.resolve(Worksheet));

	$calculate(update: SheetUpdate): Promise<ArrayBuffer> {
		return this.worker.$calculate(this.packets.encode(update), update.kind === 'open' ? update : undefined);
	}
}

interface Output {
	readonly key: number;
	readonly value: Scalar | undefined;
}

export function testSheetDelta(height: number, width: number, changes: readonly Output[]): ArrayBuffer {
	const numeric = changes.every(change => typeof change.value === 'number');
	const flag = 0x80000000;
	const encoder = new TextEncoder();
	const strings = new Map<string, Uint8Array>();
	let size = 16;
	for (const { key, value } of changes) {
		size += (key < 0 ? 8 : 4) + (numeric ? 0 : 4);
		if (typeof value === 'number') size += 8;
		else if (typeof value === 'string') {
			const bytes = strings.get(value) ?? encoder.encode(value);
			strings.set(value, bytes);
			size += bytes.length;
		}
	}
	const buffer = new ArrayBuffer(size);
	const view = new DataView(buffer);
	let offset = 0;
	const word = (n: number) => { view.setUint32(offset, n, true); offset += 4; };
	word(sheetMagic);
	word(numeric ? 2 : 3);
	word(height);
	word(width);
	for (const { key, value } of changes) {
		const { row, column } = cellAddress(key < 0 ? -key - 1 : key);
		if (key < 0) { word(flag + row); word(column); }
		else word(row * width + column);
		if (typeof value === 'number') {
			if (!numeric) word(4);
			view.setFloat64(offset, value, true);
			offset += 8;
		} else if (typeof value === 'string') {
			const bytes = strings.get(value)!;
			word(flag + bytes.length);
			new Uint8Array(buffer, offset, bytes.length).set(bytes);
			offset += bytes.length;
		} else word(value === undefined ? 0 : value === null ? 1 : value ? 3 : 2);
	}
	return buffer;
}
