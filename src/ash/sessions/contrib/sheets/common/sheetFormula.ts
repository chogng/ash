import { Emitter, type Event } from '../../../../base/common/event.js';
import { cellKey, cellName, parseAddress, type CellAddress, BlockChanges, type InputChanges } from './sheetCells.js';
import { localWorksheet } from './sheetRuntime.js';
import { SheetPackets, type SheetUpdate } from './sheetPacket.js';
import type { Scalar } from './sheetFunctionRuntime.js';
import type { Worksheet } from './worksheet.js';
import { detectTemplates, formulaCopies, isVolatile, type SheetOpening, type TemplateColumns, type TemplateOverrides } from './sheetFill.js';

export { supportsFormula } from './sheetRuntime.js';

// Read whole identifiers so a reference like A1 inside 销售A1 is never moved separately.
const formulaToken = /#REF!|<>|<=|>=|"(?:[^"]|"")*"|'[^']*'|(?:\d+(?:\.\d*)?|\.\d+)(?:E[+-]?\d+)?|[\p{L}_$][\p{L}\p{M}\p{N}_.$]*|\S/giu;

/** Preserve spacing, exponents and calls such as SUM(...) when a range is also named SUM. */
export function replaceFormulaNames(value: string, replacements: ReadonlyMap<string, string>): string {
	if (!replacements.size) return value;
	return value.replace(formulaToken, (token, index) => {
		const replacement = replacements.get(token.toUpperCase());
		return replacement && value[index - 1] !== '!' && !/^\s*[(!]/u.test(value.slice(index + token.length)) ? replacement : token;
	});
}

export type SheetValues = Pick<SheetCalculation, 'display' | 'rowCount' | 'columnCount' | 'spilledColumns'>;
type ReadInput = (address: CellAddress, value: string) => string;

// Keep the Wasm input hook independent of the calculation owning the instance.
// The callback receives the original spelling only when Rust reads a number.
function inputReader(rows: readonly (readonly string[])[], read: ReadInput) {
	return (row: number, column: number, n: number) => Number(read({ row, column }, rows[row][column]) ?? n);
}

/** Contiguous inputs in row-major order. A prepared block can also include
 * unchanged cells and start below the first row. */
export interface OrderedColumns {
	readonly left: number;
	readonly columns: number;
	readonly units: number;
	readonly top?: number;
	readonly height?: number;
	readonly templates?: TemplateColumns;
}

export interface SheetInputChange {
	readonly changes: InputChanges;
	readonly ordered?: OrderedColumns;
}

// Keep a bounded set of offsets across small edits, including a 512-row paste.
const maxTemplateEdits = 1024;

/** One live worksheet. Edits discard dependent results but keep their parsed expressions. */
export class SheetCalculation {
	private readonly nonDeterministic = new Set<number>();
	private inputChanges?: Emitter<SheetInputChange>;
	private published?: SheetValues;
	private indexed = false;
	private local?: ReturnType<typeof localWorksheet>;
	private readonly packets = new SheetPackets();
	private localHeight = 0;
	private localWidth = 0;
	private openingCount?: number;
	private shared?: {
		readonly templates: TemplateColumns;
		readonly height: number;
		readonly first: readonly string[];
		offsets?: Set<number>;
	};

	private rememberColumns(templates?: TemplateColumns, overrides?: TemplateOverrides): void {
		this.shared = templates && {
			templates, height: this.rows.length,
			first: overrides?.first ?? this.rows[0].slice(),
			offsets: overrides && new Set(overrides.offsets),
		};
	}

	// Consumers that cannot represent exceptions must never reuse these templates alone.
	get openingTemplates(): TemplateColumns | undefined { return this.shared?.offsets ? undefined : this.shared?.templates; }

	get openingColumns(): SheetOpening | undefined {
		if (!this.shared) return;
		const { templates, first, offsets } = this.shared;
		return { templates, overrides: offsets && { first, offsets: [...offsets].sort((a, b) => a - b) } };
	}

	static forSheet(sheet: Worksheet, readInput?: ReadInput, opening?: SheetOpening, locale?: string): SheetCalculation {
		const calculation = new SheetCalculation(sheet.rows, sheet.numberFormats, readInput, sheet.namedRanges, sheet.merges, locale);
		if (opening && !readInput) {
			calculation.rememberColumns(opening.templates, opening.overrides);
			if (opening.count !== undefined && !sheet.numberFormats) {
				calculation.openingCount = opening.count;
				calculation.indexed = true;
			}
		}
		return calculation;
	}

	constructor(private rows: readonly (readonly string[])[], private formats?: Worksheet['numberFormats'],
		private readonly readInput?: ReadInput, private readonly names?: Worksheet['namedRanges'], private readonly merges?: Worksheet['merges'], readonly locale?: string) { }

	/** A worksheet replacement may supply a new row buffer for the same grid. */
	updateRows(rows: Worksheet['rows']): void {
		if (rows === this.rows) return;
		const changes: CellAddress[] = [];
		for (let row = 0; row < rows.length; row++) {
			if (rows[row] === this.rows[row]) continue;
			for (let column = 0; column < rows[row].length; column++) {
				if (rows[row][column] !== this.rows[row][column]) changes.push({ row, column });
			}
		}
		this.rows = rows;
		if (this.readInput) this.releaseLocal();
		this.invalidate(changes);
	}

	updateFormats(next: Worksheet['numberFormats']): boolean {
		if (next === this.formats) return false;
		const changes: CellAddress[] = [];
		for (const key of new Set([...Object.keys(this.formats ?? {}), ...Object.keys(next ?? {})])) {
			if ((this.formats?.[key]?.kind === 'text') !== (next?.[key]?.kind === 'text')) changes.push(parseAddress(key)!);
		}
		this.formats = next;
		if (changes.length) this.invalidate(changes);
		return !!changes.length;
	}

	// Before the first worker request only eligibility and a count are needed.
	// Avoid filling the local formula and spill queues unless a read needs them.
	private scanOpening(): void {
		let count = 0;
		const height = this.rows.length, width = this.rows[0]?.length ?? 0;
		// On legacy files, classify columns once for both worker submission and
		// the first checkpoint. A shared column only changes reference digits.
		if (height >= 256 && !this.formats && !this.names?.length && !this.readInput && !this.shared) {
			this.rememberColumns(detectTemplates(height, width, (r, c) => this.rows[r][c] ?? '') ?? []);
		}
		const shared = !this.formats && this.openingTemplates;
		for (let column = 0; column < width; column++) {
			if (shared && shared[column] && !isVolatile(this.rows[0][column])) {
				count += height;
				continue;
			}
			for (let row = 0; row < height; row++) {
				const raw = this.rows[row][column] ?? '';
				if (!raw.startsWith('=') || this.formats?.[cellName({ row, column })]?.kind === 'text') continue;
				count++;
				if (isVolatile(raw)) this.nonDeterministic.add(cellKey(row, column));
			}
		}
		this.openingCount = count;
		this.indexed = true;
	}

	/** Keep clock and random functions in one interpreter, including synchronous reads. */
	get workerSafe(): boolean {
		if (!this.indexed) this.scanOpening();
		return !this.readInput && !this.nonDeterministic.size;
	}

	get pendingCount(): number {
		if (!this.indexed) this.scanOpening();
		if (this.published) return 0;
		if (this.local) return this.local.pending();
		if (this.openingCount === undefined) this.scanOpening();
		return this.openingCount!;
	}

	/** A calculation outlives worker sessions. Release the channel with the last subscriber. */
	readonly onDidChangeInputs: Event<SheetInputChange> = (listener, thisArgs, disposables) => {
		const emitter = this.inputChanges ??= new Emitter<SheetInputChange>({
			onDidRemoveLastListener: emitter => { this.inputChanges = undefined; emitter.dispose(); },
		});
		return emitter.event(listener, thisArgs, disposables);
	};

	publish(values: SheetValues): void {
		this.releaseLocal();
		this.published = values;
	}

	[Symbol.dispose](): void {
		this.releaseLocal();
		this.inputChanges?.dispose();
	}

	private releaseLocal(): void {
		this.local?.free();
		this.local = undefined;
	}

	/** Call once after applying a batch. References to previously empty cells are indexed too. */
	invalidate(changes: InputChanges, prepared?: OrderedColumns): void {
		// Offsets use the original row pitch. Any change in shape revokes them.
		const shared = this.shared;
		if (prepared && !prepared.top && !prepared.left && prepared.height === this.rows.length
			&& prepared.columns === this.rows[0]?.length) {
			this.rememberColumns(prepared.templates);
		} else if (shared && changes.length <= maxTemplateEdits && shared.height === this.rows.length
			&& shared.templates.length === this.rows[0]?.length) {
			for (const { row, column } of changes) {
				if (shared.templates[column]) (shared.offsets ??= new Set()).add(row * shared.templates.length + column);
			}
			if (shared.offsets && shared.offsets.size > maxTemplateEdits) this.shared = undefined;
		} else this.shared = undefined;
		if (!this.indexed || !changes.length) return;
		this.published = undefined;
		// A literal sheet has no dependents. Inspect only the changed inputs,
		// including cells whose text format was just removed.
		if (this.openingCount === 0 && !this.inputChanges && !this.hasFormula(changes)) {
			if (this.local) this.applyLocal(changes, prepared);
			return;
		}
		const ordered = this.updateWorkerInputs(changes, prepared);
		if (this.local) {
			// A worker will receive the same edits. Drop a transient foreground
			// snapshot instead of maintaining a second graph while it runs.
			if (this.inputChanges && this.workerSafe) this.releaseLocal();
			else this.applyLocal(changes, ordered);
		}
		this.inputChanges?.fire({ changes, ordered });
	}

	private hasFormula(changes: InputChanges): boolean {
		for (const at of changes) {
			if (this.rows[at.row]?.[at.column]?.startsWith('=') && this.formats?.[cellName(at)]?.kind !== 'text') return true;
		}
		return false;
	}

	private applyLocal(changes: InputChanges, ordered?: OrderedColumns): void {
		const height = this.rows.length, width = this.rows[0].length;
		let update: SheetUpdate;
		if (ordered && !this.formats && (ordered.templates || height === this.localHeight && width === this.localWidth)) {
			update = { kind: 'columns', rows: this.rows, ...ordered };
		} else {
			const keys: number[] = [], values: string[] = [];
			for (const address of changes) {
				const { row, column } = address;
				const key = cellKey(row, column);
				keys.push(this.formats?.[cellName(address)]?.kind === 'text' ? -key - 1 : key);
				values.push(this.rows[row]?.[column] ?? '');
			}
			update = { kind: 'edit', height, width, keys, values };
		}
		this.local!.begin(new Uint8Array(this.packets.encode(update)));
		this.localHeight = height;
		this.localWidth = width;
	}

	private updateWorkerInputs(changes: InputChanges, prepared?: OrderedColumns): OrderedColumns | undefined {
		this.openingCount = undefined;
		// External paste already checked the new inputs while decoding.
		// Existing volatile cells still need an address-by-address update.
		if (prepared && changes instanceof BlockChanges && changes.nonVolatile && !this.nonDeterministic.size) {
			return prepared;
		}
		// Row offsets only change digits, so call names and their boundaries
		// are constant within each certified column. Never skip clearing a
		// previously volatile cell or checking ordinary columns in a paste.
		const stable = prepared?.templates && Array.from(prepared.templates, (kind, c) =>
			!!kind && !isVolatile(this.rows[prepared.top ?? 0][prepared.left + c]));
		if (prepared && stable?.length === prepared.columns && !this.nonDeterministic.size
			&& stable.every(Boolean)) {
			return prepared;
		}
		// Reuse the volatility scan to certify complete ordered pastes and
		// estimate their ASCII packet size without another walk over the grid.
		const width = this.rows[0]?.length ?? 0;
		const columns = changes.length / this.rows.length;
		const left = changes instanceof BlockChanges ? changes.firstColumn : changes[0].column;
		let ordered = !prepared && changes.length >= 256 && Number.isInteger(columns) && left >= 0 && left + columns <= width;
		let nextRow = 0, nextColumn = left, units = 0;
		for (const { row, column } of changes) {
			if (prepared && stable?.[column - prepared.left] && !this.nonDeterministic.size) continue;
			const raw = this.rows[row]?.[column] ?? '';
			if (ordered) {
				ordered = row === nextRow && column === nextColumn;
				units += raw.length;
				if (++nextColumn === left + columns) {
					nextColumn = left;
					nextRow++;
				}
			}
			if (this.nonDeterministic.size) this.nonDeterministic.delete(cellKey(row, column));
			if (raw.startsWith('=') && isVolatile(raw)
				&& this.formats?.[cellName({ row, column })]?.kind !== 'text') {
				this.nonDeterministic.add(cellKey(row, column));
			}
		}
		return prepared ?? (ordered ? { left, columns, units } : undefined);
	}

	// A worker-only sheet never constructs a foreground graph. Synchronous
	// reads use the same opening packet, grammar and graph as worker requests.
	private worksheet() {
		if (this.local) return this.local;
		if (!this.indexed) this.scanOpening();
		const { names, merges, rows, formats, readInput } = this;
		const text = Object.keys(formats ?? {}).filter(key => formats![key].kind === 'text');
		const packet = this.packets.encode({ kind: 'open', rows, names, merges, text, ...this.openingColumns });
		const core = localWorksheet({ names, merges, locale: this.locale }, readInput && inputReader(rows, readInput));
		core.begin(new Uint8Array(packet));
		this.localHeight = rows.length;
		this.localWidth = rows[0].length;
		return this.local = core;
	}

	get hasPendingFormulas(): boolean {
		return !this.published && (this.local ? this.local.pending() > 0 : this.openingCount !== 0);
	}

	calculateBatch(shouldYield: () => boolean): void {
		if (!this.hasPendingFormulas) return;
		const core = this.worksheet();
		while (core.pending() && !core.step(1)) {
			if (shouldYield()) return;
		}
	}

	// Literal-only grids need neither a native snapshot nor a spill index.
	private get literalsOnly(): boolean {
		if (!this.indexed) this.scanOpening();
		return this.openingCount === 0;
	}

	get rowCount(): number { return this.published?.rowCount ?? (this.literalsOnly ? this.rows.length : this.worksheet().height()); }
	get columnCount(): number { return this.published?.columnCount ?? (this.literalsOnly ? this.rows[0]?.length ?? 0 : this.worksheet().width()); }

	spilledColumns(row: number): Iterable<number> | undefined {
		if (this.published) return this.published.spilledColumns(row);
		if (this.literalsOnly) return;
		const columns = this.worksheet().spilledColumns(row);
		return columns.length ? columns : undefined;
	}

	display(row: number, column: number, percent = false): string {
		if (this.published) return this.published.display(row, column, percent);
		const raw = this.rows[row]?.[column] ?? '';
		if (!percent && (raw && !raw.startsWith('=') || this.literalsOnly)) return raw;
		const value = this.worksheet().value(row, column) as Scalar;
		return value === null && !raw && !percent ? '' : displayScalar(value, percent);
	}
}

export function displayScalar(result: Scalar, percent: boolean): string {
	if (typeof result === 'boolean') return result ? 'TRUE' : 'FALSE';
	if (result === null) return '0';
	if (typeof result === 'string') return result;
	const number = percent ? result * 100 : result;
	// Integers with at most 15 digits already have the requested precision.
	const rounded = Number.isInteger(number) && Math.abs(number) < 1e15 ? number : Number(number.toPrecision(15));
	return String(rounded) + (percent ? '%' : '');
}

/** Relative references are translated only in the supported same-sheet grammar. */
export function translateFormula(value: string, rows: number, columns: number): string {
	return formulaCopies(value)?.(rows, columns) ?? value;
}
