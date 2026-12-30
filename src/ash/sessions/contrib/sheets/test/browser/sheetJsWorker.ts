// Previous JS worker, retained for differential tests and the browser benchmark.
import { cellAddress } from '../../common/sheetDependencies.js';
import { SheetCalculation } from '../../common/sheetFormula.js';
import type { Scalar } from '../../common/sheetFunctionRuntime.js';
import type { SheetReply, SheetUpdate } from '../../common/sheetPacket.js';
import { cellName } from '../../common/sheetRanges.js';
import type { CellAddress } from '../../common/sheetCells.js';
import type { Worksheet } from '../../common/worksheet.js';

interface Output {
	readonly key: number;
	sent: Scalar | undefined;
	value: Scalar | undefined;
	queued: boolean;
}

/** The isolate owns the parsed expressions, dependency graph and last sent values. */
export class SheetCalculationWorker {
	private rows: string[][] = [];
	private formats: Worksheet['numberFormats'];
	private names: Worksheet['namedRanges'];
	private merges: Worksheet['merges'];
	private calculation?: SheetCalculation;
	private readonly outputs = new Map<number, Output>();
	private readonly changes: Output[] = [];

	private readonly record = (key: number, value: Scalar | undefined, spill: boolean) => {
		if (spill) key = -key - 1;
		let output = this.outputs.get(key);
		if (!output) {
			if (value === undefined) return;
			output = { key, sent: undefined, value, queued: false };
			this.outputs.set(key, output);
		}
		output.value = value;
		if (!output.queued && output.sent !== value) {
			output.queued = true;
			this.changes.push(output);
		}
	};

	private createCalculation(): SheetCalculation {
		return new SheetCalculation(this.rows, this.formats, undefined, this.names, this.merges, this.record);
	}

	private edit(update: Extract<SheetUpdate, { kind: 'edit'; }>): CellAddress[] {
		const { width, height, keys, values } = update;
		if (width > this.rows[0].length) {
			for (const line of this.rows) while (line.length < width) line.push('');
		}
		while (this.rows.length < height) this.rows.push(Array<string>(width).fill(''));
		const changes = [];
		for (let i = 0; i < keys.length; i++) {
			const text = keys[i] < 0;
			const address = cellAddress(text ? -keys[i] - 1 : keys[i]);
			if (text) (this.formats ??= {})[cellName(address)] = { kind: 'text' };
			else if (this.formats) delete this.formats[cellName(address)];
			if (this.rows[address.row]?.[address.column] !== undefined) this.rows[address.row][address.column] = values[i];
			changes.push(address);
		}
		return changes;
	}

	private replaceBlock(update: Extract<SheetUpdate, { kind: 'block'; }>, calculation: SheetCalculation): void {
		const { top, left, columns, values } = update;
		let inputsOnly = true;
		for (let i = 0, row = top; i < values.length; row++) {
			const line = this.rows[row];
			for (let column = left; column < left + columns; column++, i++) {
				if (line[column].startsWith('=') || values[i].startsWith('=')) inputsOnly = false;
				line[column] = values[i];
			}
		}
		if (inputsOnly && calculation.invalidateAllInputs(values.length)) return;
		if (values.length === this.rows.length * this.rows[0].length) {
			// All expressions have been replaced. Drop their graph as a unit,
			// retaining the last published values to filter unchanged results.
			for (const key of this.outputs.keys()) this.record(key, undefined, false);
			this.calculation = this.createCalculation();
			return;
		}
		const changes: CellAddress[] = [];
		for (let i = 0; i < values.length; i++) {
			changes.push({ row: top + Math.floor(i / columns), column: left + i % columns });
		}
		calculation.invalidate(changes);
	}

	async $calculate(update: SheetUpdate): Promise<SheetReply> {
		if (update.kind === 'open') {
			this.outputs.clear();
			this.changes.length = 0;
			this.rows = update.rows;
			this.names = update.names;
			this.merges = update.merges;
			this.formats = undefined;
			for (const key of update.text) (this.formats ??= {})[key] = { kind: 'text' };
			this.calculation = this.createCalculation();
		} else {
			if (!this.calculation) throw new Error('Missing initial worksheet');
			if (update.kind === 'columns') {
				const { left, columns, rows, top = 0, height = rows.length } = update;
				if (rows.length !== this.rows.length || rows[0].length !== this.rows[0].length) {
					this.edit({ kind: 'edit', width: rows[0].length, height: rows.length, keys: [], values: [] });
				}
				const values = rows.slice(top, top + height).flatMap(line => line.slice(left, left + columns));
				this.replaceBlock({ kind: 'block', top, left, columns, values }, this.calculation);
			} else if (update.kind === 'block') this.replaceBlock(update, this.calculation);
			else {
				const changes = this.edit(update);
				this.calculation.updateFormats(this.formats);
				this.calculation.invalidate(changes);
			}
		}
		const calculation = this.calculation;
		do {
			const end = performance.now() + 12;
			let count = 0;
			calculation.calculateBatch(() => ++count % 64 === 0 && performance.now() >= end);
			if (calculation.hasPendingFormulas) await new Promise<void>(resolve => setTimeout(resolve, 0));
		} while (calculation.hasPendingFormulas);
		return this.reply(calculation.rowCount, calculation.columnCount);
	}

	private reply(height: number, width: number): SheetReply {
		// A spill or formula can be withdrawn and reinstated within the same
		// batch. Compact in place once, after all slices have finished.
		const changes = this.changes;
		let numeric = true, count = 0;
		for (const output of changes) {
			output.queued = false;
			if (output.value === undefined) this.outputs.delete(output.key);
			if (output.sent === output.value) continue;
			output.sent = output.value;
			changes[count++] = output;
			if (typeof output.value !== 'number') numeric = false;
		}
		changes.length = count;
		if (!numeric) {
			const result = { height, width, keys: changes.map(o => o.key), values: changes.map(o => o.value) };
			changes.length = 0;
			return result;
		}
		const pairs = new Float64Array(2 + count * 2);
		pairs[0] = height;
		pairs[1] = width;
		let i = 2;
		for (const { key, value } of changes) {
			pairs[i++] = key;
			pairs[i++] = value as number;
		}
		changes.length = 0;
		return pairs.buffer;
	}
}
