import { cellAddress, cellKey, isNumeric, parseAddress } from './sheetCells.js';
import { detectTemplates, type TemplateColumns, type TemplateOverrides } from './sheetFill.js';
import type { Scalar } from './sheetFunctionRuntime.js';
import type { OrderedColumns } from './sheetFormula.js';
import type { Worksheet } from './worksheet.js';

/** Row and column coordinates use stable cell keys even as the sheet grows. */
export type SheetUpdate = {
	kind: 'open';
	rows: readonly (readonly string[])[];
	text: string[];
	templates?: TemplateColumns;
	overrides?: TemplateOverrides;
	names: Worksheet['namedRanges'];
	locale?: string;
	merges: Worksheet['merges'];
} | (OrderedColumns & {
	// A checked row-major rewrite can use the model directly until encoding.
	kind: 'columns';
	rows: readonly (readonly string[])[];
}) | {
	// A completely filled rectangle needs no per-cell coordinates.
	kind: 'block';
	top: number;
	left: number;
	columns: number;
	values: string[];
} | {
	kind: 'edit';
	height: number;
	width: number;
	// A negative key -(key + 1) marks a text-formatted input, including A1.
	keys: number[];
	values: string[];
};

// SHW1, little endian. Coordinates on the wire are offsets in this revision,
// never truncated copies of the larger stable keys used by the editor.
export const sheetMagic = 0x31574853;
const flag = 0x80000000;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function writeAscii(bytes: Uint8Array, start: number, text: string): number {
	let n = 0;
	while (n < text.length) {
		const code = text.charCodeAt(n);
		if (code > 127) break;
		bytes[start + n++] = code;
	}
	return n;
}

/** Raw UTF-8 cells with the same length prefix as SHW1, without interpreting
 * formulas or number formats a second time. Empty cells still have a slot. */
export function displayedCells(values: readonly string[]): Uint8Array {
	let capacity = values.length * 4;
	for (const text of values) capacity += text.length * 3;
	const bytes = new Uint8Array(capacity);
	const view = new DataView(bytes.buffer);
	let offset = 0;
	for (const text of values) {
		const start = offset + 4;
		let n = writeAscii(bytes, start, text);
		if (n < text.length) n += encoder.encodeInto(text.slice(n), bytes.subarray(start + n)).written;
		view.setUint32(offset, n, true);
		offset = start + n;
	}
	return bytes.subarray(0, offset);
}

export type SheetMetadata = Pick<Extract<SheetUpdate, { kind: 'open'; }>, 'names' | 'merges' | 'locale'>;

function header(buffer: ArrayBuffer, kind: number, rows: number, width: number, top: number, left: number, columns: number, count: number): void {
	const data = new DataView(buffer);
	[sheetMagic, kind, rows, width, top, left, columns, count].forEach((v, i) => data.setUint32(4 * i, v, true));
}

interface PackedColumn {
	readonly tag: number;
	readonly source: Uint8Array;
}

type ReadCell = (row: number, column: number) => string;

// A non-negative result is already validated for both u32 and f64 payloads.
function unsigned(value: string): number {
	if (!value.length || value.length > 10) return -1;
	let number = 0;
	for (let j = 0; j < value.length; j++) {
		const digit = value.charCodeAt(j) - 48;
		if ((digit >>> 0) > 9) return -1;
		number = number * 10 + digit;
	}
	return number <= 0xffffffff ? number : -1;
}

// The flag with length zero denotes one little-endian u32 per row.
function writeIntegers(data: DataView, start: number, rows: number, column: number, raw: ReadCell): boolean {
	for (let r = 0; r < rows; r++) {
		const number = unsigned(raw(r, column));
		if (number < 0) return false;
		data.setUint32(start + 4 * r, number, true);
	}
	return true;
}

// Avoid allocating a numeric packet for the common input/formula pair.
function numericBlock(count: number, valueAt: (index: number) => string): ArrayBuffer | undefined {
	if ((count > 1 && valueAt(1).startsWith('=')) || !isNumeric(valueAt(0))) return;
	const buffer = new ArrayBuffer(32 + 8 * count);
	const data = new DataView(buffer);
	for (let i = 0; i < count; i++) {
		const value = valueAt(i);
		const integer = unsigned(value);
		if (integer < 0 && !isNumeric(value)) return;
		data.setFloat64(32 + 8 * i, integer < 0 ? Number(value) : integer, true);
	}
	return buffer;
}

/** Text flags belong to inputs, including numbers intentionally stored as text. */
export class SheetPackets {
	private rows = 0;
	private width = 0;
	private hasNames = false;
	private readonly text = new Set<number>();

	encode(update: SheetUpdate): ArrayBuffer {
		const open = update.kind === 'open';
		const ordered = update.kind === 'columns';
		const grid = open || ordered;
		const block = update.kind === 'block';
		const sparse = update.kind === 'edit';
		if (open) {
			this.hasNames = !!update.names?.length;
			this.rows = update.rows.length;
			this.width = update.rows[0].length;
			this.text.clear();
			for (const name of update.text) {
				const at = parseAddress(name);
				if (at) this.text.add(cellKey(at.row, at.column));
			}
		} else if (ordered) {
			if (update.templates && update.rows.length >= this.rows && update.rows[0].length >= this.width) {
				this.rows = update.rows.length;
				this.width = update.rows[0].length;
			}
			if (update.rows.length !== this.rows || update.rows[0]?.length !== this.width
				|| update.left < 0 || update.columns <= 0 || update.left + update.columns > this.width) throw new Error('Invalid sheet columns');
		} else if (sparse) {
			this.rows = update.height;
			this.width = update.width;
		}
		const top = block || ordered ? update.top ?? 0 : 0;
		const height = ordered ? update.height ?? this.rows : this.rows;
		if (ordered && (top < 0 || height <= 0 || top + height > this.rows)) throw new Error('Invalid sheet rows');
		const left = block || ordered ? update.left : 0;
		const columns = block || ordered ? update.columns : this.width;
		const count = grid ? height * columns : update.values.length;
		const full = !sparse && count === this.rows * this.width && columns === this.width && !top && !left;
		const read: ReadCell = grid ? (r, c) => update.rows[top + r][left + c] ?? '' : (r, c) => update.values[r * columns + c];
		let shared: (PackedColumn | undefined)[] | undefined;
		if (height >= 256 && !this.hasNames && !this.text.size) {
			const prepared = grid ? update.templates : undefined;
			const templates = prepared ?? (full ? detectTemplates(height, columns, read) : undefined);
			if (templates?.length) shared = templates.map((template, c) => {
				if (!template) return;
				const source = encoder.encode(open && update.overrides ? update.overrides.first[c] : read(0, c));
				return { source, tag: source.length | (template === 'relative' ? flag : 0) };
			});
		}

		// Common full-column update. Only literal numbers are eligible.
		if ((block || ordered) && !shared && !this.text.size && count) {
			const valueAt = block ? (i: number) => update.values[i]
				: columns === 1 ? (i: number) => update.rows[top + i][left]
					: (i: number) => update.rows[top + Math.floor(i / columns)][left + i % columns];
			const numeric = numericBlock(count, valueAt);
			if (numeric) {
				header(numeric, 4, this.rows, this.width, top, left, columns, count);
				return numeric;
			}
		}

		// Reserve one byte per UTF-16 unit for ASCII. Grow only on a non-ASCII
		// cell or when the estimate for a variable-length column is exceeded.
		let size = 32 + (sparse ? 8 : 4) * count;
		const overrides = shared && open ? update.overrides?.offsets.map(key => ({
			key, value: encoder.encode(read(Math.floor(key / columns), key % columns)),
		})) : undefined;
		if (shared) {
			// Reserve the integer payloads in the destination itself. A column
			// that fails validation keeps its ordinary length-prefixed values.
			size = 32 + columns * 4;
			for (const column of shared) size += column?.source.length ?? 4 * height;
			if (overrides) {
				size += 4;
				for (const { value } of overrides) size += 8 + value.length;
			}
		} else if (ordered) {
			if (update.templates) {
				for (let r = 0; r < height; r++) for (let c = 0; c < columns; c++) size += read(r, c).length;
			} else size += update.units;
		} else if (open) {
			for (const row of update.rows) for (const raw of row) size += raw.length;
		} else for (const raw of update.values) size += raw.length;
		let bytes = new Uint8Array(size);
		let view = new DataView(bytes.buffer);
		let offset = 32;
		const grow = (required: number) => {
			const next = new Uint8Array(Math.max(required, bytes.length * 2));
			next.set(bytes);
			bytes = next;
			view = new DataView(bytes.buffer);
		};
		const ordinary: number[] = [];
		if (shared) {
			for (let c = 0; c < columns; c++) {
				const column = shared[c];
				if (column) {
					view.setUint32(offset, column.tag, true);
					bytes.set(column.source, offset + 4);
					offset += 4 + column.source.length;
				} else if (writeIntegers(view, offset + 4, height, c, read)) {
					view.setUint32(offset, flag, true);
					offset += 4 + height * 4;
				} else {
					view.setUint32(offset, 0, true);
					offset += 4;
					ordinary.push(c);
				}
			}
		}
		// Kind 7 adds sorted exceptions between descriptors and ordinary cells.
		if (overrides) {
			view.setUint32(offset, overrides.length, true);
			offset += 4;
			for (const { key, value } of overrides) {
				view.setUint32(offset, key, true);
				view.setUint32(offset + 4, value.length, true);
				bytes.set(value, offset + 8);
				offset += 8 + value.length;
			}
		}
		// Only walk columns that still have length-prefixed cells.
		const stride = shared ? ordinary.length : columns;
		const remaining = shared ? stride * height : count;
		let row = top, slot = 0;
		for (let i = 0; i < remaining; i++) {
			const column = left + (shared ? ordinary[slot] : slot);
			const raw = grid ? update.rows[row][column] ?? '' : shared ? update.values[row * columns + column] : update.values[i];
			const required = offset + (sparse ? 8 : 4) + raw.length;
			if (required > bytes.length) grow(required);
			let text;
			if (sparse) {
				const encoded = update.keys[i];
				text = encoded < 0;
				const key = text ? -encoded - 1 : encoded;
				if (text) this.text.add(key);
				else this.text.delete(key);
				const address = cellAddress(key);
				view.setUint32(offset, address.row * this.width + address.column, true);
				offset += 4;
			} else text = this.text.size > 0 && this.text.has(cellKey(row, column));
			const start = offset + 4;
			let n = writeAscii(bytes, start, raw);
			if (n < raw.length) {
				// Three bytes per remaining UTF-16 unit also covers lone surrogates.
				const end = start + n + 3 * (raw.length - n);
				if (end > bytes.length) grow(end);
				n += encoder.encodeInto(raw.slice(n), bytes.subarray(start + n)).written;
			}
			view.setUint32(offset, n | (text ? flag : 0), true);
			offset = start + n;
			if (++slot === stride) {
				slot = 0;
				row++;
			}
		}
		const buffer = bytes.length === offset ? bytes.buffer : bytes.buffer.slice(0, offset);
		header(buffer, overrides ? 7 : shared ? (full ? 5 : 6) : open ? 1 : sparse ? 3 : 2, this.rows, this.width, top, left, columns, count);
		return buffer;
	}
}

/** A strided numeric delta can stay in its transferred backing store. */
export interface SheetNumberRun {
	readonly width: number;
	readonly first: number;
	readonly step: number;
	readonly numbers: DataView;
}

export function readSheetDelta(buffer: ArrayBuffer, write: (key: number, value: Scalar | undefined) => void,
	acceptRun?: (run: SheetNumberRun) => boolean) {
	const view = new DataView(buffer);
	let offset = 0;
	const word = () => { const n = view.getUint32(offset, true); offset += 4; return n; };
	if (word() !== sheetMagic) throw new Error('Unknown sheet protocol');
	const kind = word(), height = word(), width = word();
	if (!height || !width || kind < 1 || kind > 3) throw new Error('Invalid sheet result');
	const first = kind === 1 ? word() : 0, step = kind === 1 ? word() : 0;
	if (kind === 1) {
		const count = (buffer.byteLength - offset) / 8;
		if (!step || count < 1 || !Number.isInteger(count) || first + (count - 1) * step >= height * width) throw new Error('Invalid numeric sheet run');
		if (count >= 256 && acceptRun?.({ width, first, step, numbers: new DataView(buffer, offset) })) return { height, width };
	}
	for (let i = 0; offset < buffer.byteLength; i++) {
		const index = kind === 1 ? first + step * i : word();
		const key = index >= flag ? -cellKey(index - flag, word()) - 1 : cellKey(Math.floor(index / width), index % width);
		const type = kind === 3 ? word() : 4;
		if (type === 4) {
			write(key, view.getFloat64(offset, true));
			offset += 8;
		} else if (type >= flag) {
			const length = type - flag;
			write(key, decoder.decode(new Uint8Array(buffer, offset, length)));
			offset += length;
		} else if (type <= 3) write(key, type === 0 ? undefined : type === 1 ? null : type === 3);
		else throw new Error('Invalid sheet value');
	}
	return { height, width };
}
