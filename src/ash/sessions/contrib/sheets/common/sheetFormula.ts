import { cellAddress, cellKey, SheetDependencies } from './sheetDependencies.js';
import { arrayFunctions, elementwise } from './sheetArrayFunctions.js';
import { calculateFunction, canCalculate, type Argument, type Scalar } from './sheetFunctionRuntime.js';
import { cellName, maxSheetCells, parseAddress, validRangeName, type CellAddress, type Worksheet } from './worksheet.js';
import { detectTemplates, type SheetOpening, type TemplateColumns, type TemplateOverrides } from './sheetTemplates.js';
import type { SheetRange } from './sheetRanges.js';
import { BlockChanges, formulaReference, isNumeric, type InputChanges } from './sheetCells.js';
export { isNumeric };

// Read whole identifiers so a reference like A1 inside 销售A1 is never moved separately.
const formulaToken = /#REF!|<>|<=|>=|"(?:[^"]|"")*"|'[^']*'|(?:\d+(?:\.\d*)?|\.\d+)(?:E[+-]?\d+)?|[\p{L}_][\p{L}\p{M}\p{N}_.]*|\S/giu;

/** Preserve spacing, exponents and calls such as SUM(...) when a range is also named SUM. */
export function replaceFormulaNames(value: string, replacements: ReadonlyMap<string, string>): string {
	if (!replacements.size) return value;
	return value.replace(formulaToken, (token, index) => {
		const replacement = replacements.get(token.toUpperCase());
		return replacement && value[index - 1] !== '!' && !/^\s*[(!]/u.test(value.slice(index + token.length)) ? replacement : token;
	});
}

function rangeIndex(names: Worksheet['namedRanges']) {
	return names && new Map(names.map(({ name, range }) => [name.toUpperCase(), range]));
}

export type SheetValues = Pick<SheetCalculation, 'display' | 'rowCount' | 'columnCount' | 'spilledColumns'>;
type OutputChanged = (key: number, value: Scalar | undefined, spill: boolean) => void;
type ReadInput = (address: CellAddress, value: string) => string;
interface FormulaCell {
	expression?: Expression;
	value?: Scalar | Error;
	evaluating: boolean;
}

interface SpillCell { readonly owner: number; readonly value: Scalar; }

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
type InputListener = (changes: InputChanges, ordered?: OrderedColumns) => void;

const volatileCall = /\b(?:RAND(?:BETWEEN)?|TODAY|NOW)\s*\(/iu;

// Short arithmetic expressions usually have no calls. For longer formulas a
// separate search for '(' costs more than testing the call names directly.
export function isVolatile(raw: string): boolean {
	return (raw.length >= 16 || raw.includes('(')) && volatileCall.test(raw);
}

const maxExpressionLength = 4096;
// Keep a bounded set of offsets across small edits, including a 512-row paste.
const maxTemplateEdits = 1024;
const arrayCall = new RegExp('\\b(?:LET|' + [...arrayFunctions.keys()].join('|') + ')\\s*\\(', 'iu');

/** One live worksheet. Edits discard dependent results but keep their parsed expressions. */
export class SheetCalculation {
	private readonly formulas = new Map<number, FormulaCell>();
	private readonly dependencies = new SheetDependencies(key => this.formulas.get(key)?.value !== undefined);
	private readonly remaining = new Set<number>();
	private readonly nonDeterministic = new Set<number>();
	private readonly listeners = new Set<InputListener>();
	private published?: SheetValues;
	private cursor?: IterableIterator<number>;
	private sweep?: IterableIterator<number>;
	private depth = 0;
	private readonly volatile = new Set<number>();
	private readonly names;
	private budget = 0;
	private readonly spilled = new Map<number, Map<number, SpillCell>>();
	private readonly footprints = new Map<number, SheetRange>();
	private readonly arrayAnchors = new Set<number>();
	private readonly dirtyArrays = new Set<number>();
	private readonly spillReaders = new Set<number>();
	private arrayOrder: number[] = [];
	private arrayPass = 0;
	private indexState: 'new' | 'worker' | 'local' = 'new';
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
	private height: number;
	private width: number;

	static forSheet(sheet: Worksheet, readInput?: ReadInput, opening?: SheetOpening): SheetCalculation {
		const calculation = new SheetCalculation(sheet.rows, sheet.numberFormats, readInput, sheet.namedRanges, sheet.merges);
		if (opening && !readInput) {
			calculation.rememberColumns(opening.templates, opening.overrides);
			if (opening.count !== undefined && !sheet.numberFormats) {
				calculation.openingCount = opening.count;
				calculation.indexState = 'worker';
			}
		}
		return calculation;
	}

	constructor(private rows: readonly (readonly string[])[], private formats?: Worksheet['numberFormats'],
		private readonly readInput?: ReadInput, names?: Worksheet['namedRanges'], private readonly merges?: Worksheet['merges'],
		private readonly outputChanged?: OutputChanged) {
		this.names = rangeIndex(names);
		this.height = rows.length;
		this.width = rows[0]?.length ?? 0;
	}

	/** Dropdown, date and agent edits may supply a new row buffer for the same grid. */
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

	private maySpill(raw: string, hasCall: boolean): boolean {
		if (!raw.startsWith('=') || raw.length - 1 > maxExpressionLength) return false;
		if (!raw.includes(':') && !this.names?.size && (!hasCall || !arrayCall.test(raw))) return false;
		// Skip arguments consumed by scalar calls. SUM(FILTER(...)) stays lazy,
		// while IF(..., A1:B1, 0) can publish a second cell before it is visible.
		const tokens = raw.match(formulaToken) ?? [];
		let scalarDepth = 0;
		for (let i = 0; i < tokens.length; i++) {
			const token = tokens[i];
			if (scalarDepth) {
				if (token === '(') scalarDepth++;
				if (token === ')') scalarDepth--;
			} else if (token === ':') return true;
			else if (tokens[i + 1] === '(' && /^[\p{L}_]/u.test(token)) {
				const name = token.toUpperCase();
				if (name === 'LET' || arrayFunctions.has(name)) return true;
				if (name !== 'IF' && name !== 'IFERROR' && name !== 'IFNA') {
					scalarDepth = 1;
					i++;
				}
			} else {
				const range = this.names?.get(token.toUpperCase());
				if (range && (range.top !== range.bottom || range.left !== range.right)) return true;
			}
		}
		return false;
	}

	// Before the first worker request only eligibility and a count are needed.
	// Avoid filling the local formula and spill queues unless a read needs them.
	private scanOpening(): void {
		let count = 0;
		const height = this.rows.length, width = this.rows[0]?.length ?? 0;
		// On legacy files, classify columns once for both worker submission and
		// the first checkpoint. A shared column only changes reference digits.
		if (height >= 256 && !this.formats && !this.names?.size && !this.readInput && !this.shared) {
			this.rememberColumns(detectTemplates(height, width, (r, c) => this.rows[r][c]) ?? []);
		}
		const shared = !this.formats && this.openingTemplates;
		for (let column = 0; column < width; column++) {
			if (shared && shared[column] && !isVolatile(this.rows[0][column])) {
				count += height;
				continue;
			}
			for (let row = 0; row < height; row++) {
				const raw = this.rows[row][column];
				if (!raw.startsWith('=') || this.formats?.[cellName({ row, column })]?.kind === 'text') continue;
				count++;
				if (isVolatile(raw)) this.nonDeterministic.add(cellKey(row, column));
			}
		}
		this.openingCount = count;
		this.indexState = 'worker';
	}

	/** Keep clock and random functions in one interpreter, including synchronous reads. */
	get workerSafe(): boolean {
		if (this.indexState === 'new') this.scanOpening();
		return !this.readInput && !this.nonDeterministic.size;
	}

	get pendingCount(): number {
		if (this.indexState === 'new') this.scanOpening();
		if (this.openingCount !== undefined) return this.openingCount;
		this.index();
		return this.remaining.size;
	}

	onInputsChanged(listener: InputListener): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	publish(values: SheetValues): void {
		this.published = values;
	}

	/** After replacing every literal input on a settled scalar sheet, the
	 * dependency walk would visit the entire graph. Keep the parsed cells and
	 * their edges, and queue the formulas in a single pass instead. */
	invalidateAllInputs(count: number): boolean {
		if (this.hasPendingFormulas || this.published || this.arrayAnchors.size || this.footprints.size
			|| this.listeners.size || this.nonDeterministic.size || count + this.formulas.size !== this.height * this.width) return false;
		for (const formula of this.formulas.values()) formula.value = undefined;
		this.sweep = this.formulas.keys();
		return true;
	}

	private indexCell(row: number, column: number, raw: string): void {
		const key = cellKey(row, column);
		if (this.nonDeterministic.size) this.nonDeterministic.delete(key);
		if (raw.startsWith('=') && this.formats?.[cellName({ row, column })]?.kind !== 'text') {
			const hasCall = raw.includes('(');
			if (hasCall && volatileCall.test(raw)) this.nonDeterministic.add(key);
			this.remaining.add(key);
			if (this.maySpill(raw, hasCall)) {
				this.arrayAnchors.add(key);
				this.dirtyArrays.add(key);
				return;
			}
		} else this.remaining.delete(key);
		if (this.arrayAnchors.size && this.arrayAnchors.delete(key)) this.dirtyArrays.delete(key);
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
		this.height = Math.max(this.height, this.rows.length);
		this.width = Math.max(this.width, this.rows[0]?.length ?? 0);
		if (this.indexState === 'new') return;
		this.published = undefined;
		if (this.sweep) {
			for (const key of this.sweep) if (this.formulas.get(key)?.value === undefined) this.remaining.add(key);
			this.sweep = undefined;
		}
		// A paused array pass may now have a different set of anchors. The
		// unvisited keys are still in dirtyArrays and will be sorted together.
		this.arrayOrder.length = 0;
		this.arrayPass = 0;
		if (this.height * this.width > maxSheetCells) {
			// Growth in the other axis can exhaust the space available to virtual outputs.
			this.invalidateResults(new Set(this.footprints.keys()));
		}
		// When the worker owns all reads, a paste only needs to keep the
		// volatility check current. A synchronous read, fallback or explicit
		// pending count rebuilds the local queues from the latest rows.
		if (this.indexState === 'local' && (this.listeners.size || prepared) && changes.length >= 256
			&& !this.formulas.size && !this.footprints.size) {
			this.indexState = 'worker';
			this.remaining.clear();
			this.cursor = undefined;
			this.arrayAnchors.clear();
			this.dirtyArrays.clear();
			// A blank grid may already have been read synchronously. Let the
			// scheduler count the first paste before building a local graph.
			if (!this.listeners.size) {
				this.indexState = 'new';
				this.openingCount = undefined;
				this.nonDeterministic.clear();
				return;
			}
		}
		if (this.indexState === 'worker' && changes.length) {
			this.openingCount = undefined;
			// External paste already checked the new inputs while decoding.
			// Existing volatile cells still need an address-by-address update.
			if (prepared && changes instanceof BlockChanges && changes.nonVolatile && !this.nonDeterministic.size) {
				for (const listener of this.listeners) listener(changes, prepared);
				return;
			}
			// Row offsets only change digits, so call names and their boundaries
			// are constant within each certified column. Never skip clearing a
			// previously volatile cell or checking ordinary columns in a paste.
			const stable = prepared?.templates && Array.from(prepared.templates, (kind, c) =>
				!!kind && !isVolatile(this.rows[prepared.top ?? 0][prepared.left + c]));
			if (prepared && stable?.length === prepared.columns && !this.nonDeterministic.size
				&& stable.every(Boolean)) {
				for (const listener of this.listeners) listener(changes, prepared);
				return;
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
			for (const listener of this.listeners) listener(changes, prepared ?? (ordered ? { left, columns, units } : undefined));
			return;
		}
		for (const listener of this.listeners) listener(changes, prepared);
		if (!changes.length) return;
		if (!this.formulas.size && !this.footprints.size) {
			for (const { row, column } of changes) {
				const raw = this.rows[row]?.[column] ?? '';
				if (raw.startsWith('=') || this.remaining.has(cellKey(row, column))) this.indexCell(row, column, raw);
			}
			return;
		}
		const affected = new Set(this.volatile);
		const batch = this.dependencies.shouldBatch(changes.length, this.height * this.width);
		for (const { row, column } of changes) {
			const key = cellKey(row, column);
			const replaced = this.formulas.delete(key);
			if (replaced) {
				this.dependencies.forget(key);
				this.outputChanged?.(key, undefined, false);
			}
			this.indexCell(row, column, this.rows[row]?.[column] ?? '');
			if (batch || replaced || this.arrayAnchors.has(key)) affected.add(key);
			else this.dependencies.collect(key, affected);
		}
		this.invalidateResults(affected);
	}

	private invalidateResults(affected: Set<number>): void {
		let resize = false;
		let visited = 0, covered = 0;
		// Set iteration visits newly added dependents once, including diamonds and cycles.
		for (const key of affected) {
			// The prefix sum covers only keys present before the query. A new
			// wave of readers may itself be large enough for another batch.
			if (visited >= covered && this.dependencies.shouldBatch(affected.size - visited, this.height * this.width)) {
				covered = affected.size;
				this.dependencies.collectBatch(affected, this.height, this.width);
			}
			const formula = this.formulas.get(key);
			if (formula) {
				formula.value = undefined;
				this.remaining.add(key);
			}
			this.volatile.delete(key);
			if (visited >= covered) this.dependencies.collect(key, affected);
			visited++;
			if (this.arrayAnchors.has(key)) this.dirtyArrays.add(key);
			const range = this.footprints.get(key);
			if (range) {
				this.footprints.delete(key);
				resize ||= range.bottom >= this.rows.length || range.right >= (this.rows[0]?.length ?? 0);
				for (let r = range.top; r <= range.bottom; r++) {
					const cells = this.spilled.get(r);
					for (let c = r === range.top ? range.left + 1 : range.left; c <= range.right; c++) {
						cells?.delete(c);
						this.outputChanged?.(cellKey(r, c), undefined, true);
						this.dependencies.collect(cellKey(r, c), affected);
					}
					if (!cells?.size) this.spilled.delete(r);
				}
			}
		}
		if (resize) {
			this.height = this.rows.length;
			this.width = this.rows[0]?.length ?? 0;
			for (const { bottom, right } of this.footprints.values()) {
				this.height = Math.max(this.height, bottom + 1);
				this.width = Math.max(this.width, right + 1);
			}
		}
	}

	// A virtual grid may read an output before its anchor. Scan once, then visit only
	// dirty anchors and formulas that read blanks newly occupied by an array.
	private index(): void {
		if (this.indexState === 'local') return;
		this.indexState = 'local';
		this.openingCount = undefined;
		for (let row = 0; row < this.rows.length; row++) {
			const line = this.rows[row];
			for (let column = 0; column < line.length; column++) {
				if (line[column].startsWith('=')) this.indexCell(row, column, line[column]);
			}
		}
	}

	private prepareArrays(shouldYield?: () => boolean): boolean {
		this.index();
		while (this.dirtyArrays.size || this.spillReaders.size) {
			if (!this.arrayOrder.length) {
				if (this.spillReaders.size) {
					this.invalidateResults(this.spillReaders);
					this.spillReaders.clear();
				}
				if (!this.dirtyArrays.size) break;
				this.arrayOrder = [...this.dirtyArrays].sort((a, b) => b - a);
				this.arrayPass++;
			}
			const key = this.arrayOrder.pop()!;
			this.dirtyArrays.delete(key);
			if (this.arrayPass > 128) {
				this.formulas.set(key, { evaluating: false, value: new Error('#CYCLE!') });
				this.remaining.delete(key);
				this.outputChanged?.(key, '#CYCLE!', false);
			} else this.calculate(key);
			if (shouldYield?.()) return false;
		}
		this.arrayPass = 0;
		return true;
	}

	private calculate(key: number): void {
		this.budget = maxSheetCells * 2;
		try { this.value(cellAddress(key)); }
		catch { /* The formula cell retains its error. */ }
	}

	get hasPendingFormulas(): boolean {
		return !this.published && this.openingCount !== 0 && (this.indexState !== 'local' || !!this.sweep || this.remaining.size > 0 || this.dirtyArrays.size > 0 || this.spillReaders.size > 0);
	}

	/** Foreground reads and edits update the same queue. Resume at the next live
	 * entry without copying the queue or revisiting a deleted prefix each slice. */
	calculateBatch(shouldYield: () => boolean): void {
		if (!this.prepareArrays(shouldYield)) return;
		while (this.sweep) {
			const next = this.sweep.next();
			if (next.done) {
				this.sweep = undefined;
				break;
			}
			this.calculate(next.value);
			if (shouldYield()) return;
		}
		while (this.remaining.size) {
			this.cursor ??= this.remaining.values();
			const next = this.cursor.next();
			if (next.done) {
				this.cursor = undefined;
				continue;
			}
			this.calculate(next.value);
			if (shouldYield()) break;
		}
		if (!this.remaining.size) this.cursor = undefined;
	}

	private spill({ row, column }: CellAddress, data: Scalar[][], reads: SheetRange[]): Scalar {
		const bottom = row + data.length - 1, right = column + data[0].length - 1;
		if (bottom === row && right === column) return data[0][0];
		const key = cellKey(row, column);
		const height = Math.max(this.height, bottom + 1), width = Math.max(this.width, right + 1);
		if (height * width > maxSheetCells) {
			// Another virtual output may shrink and free space in the opposite axis.
			const requiredHeight = Math.max(this.rows.length, bottom + 1);
			const requiredWidth = Math.max(this.rows[0]?.length ?? 0, right + 1);
			if (requiredHeight * requiredWidth > maxSheetCells) throw new Error('#SPILL!');
			for (const [owner, other] of this.footprints) {
				if (other.bottom < requiredHeight && other.right < requiredWidth) continue;
				if (owner > key) this.spillReaders.add(owner);
				reads.push({ top: other.top, bottom: other.top, left: other.left, right: other.left });
			}
			throw new Error('#SPILL!');
		}
		if (this.merges?.some(m => m.left <= right && m.right >= column && m.top <= bottom && m.bottom >= row)) throw new Error('#SPILL!');
		const range = { top: row, left: column, bottom, right };
		for (let r = row; r <= bottom; r++) {
			for (let c = column; c <= right; c++) {
				if (r === row && c === column) continue;
				const occupied = this.spilled.get(r)?.get(c);
				if (this.rows[r]?.[c] || occupied) {
					// An earlier anchor can grow into a later cached spill. Retry both
					// in the same row-major order as the initial calculation.
					if (occupied && occupied.owner > key) this.spillReaders.add(occupied.owner);
					// Retry when the obstruction is removed, even if the inputs stay the same.
					reads.push({ top: r, bottom: r, left: c, right: c });
					throw new Error('#SPILL!');
				}
			}
		}
		this.height = height;
		this.width = width;
		for (const [r, line] of data.entries()) {
			const cells = this.spilled.get(row + r) ?? new Map<number, SpillCell>();
			for (let c = r ? 0 : 1; c < line.length; c++) {
				this.dependencies.collect(cellKey(row + r, column + c), this.spillReaders);
				cells.set(column + c, { owner: key, value: line[c] });
				this.outputChanged?.(cellKey(row + r, column + c), line[c], true);
			}
			this.spilled.set(row + r, cells);
		}
		this.footprints.set(key, range);
		reads.push(range);
		return data[0][0];
	}

	get rowCount(): number { if (this.published) return this.published.rowCount; this.prepareArrays(); return this.height; }
	get columnCount(): number { if (this.published) return this.published.columnCount; this.prepareArrays(); return this.width; }

	spilledColumns(row: number): Iterable<number> | undefined {
		if (this.published) return this.published.spilledColumns(row);
		this.prepareArrays();
		return this.spilled.get(row)?.keys();
	}

	public display(row: number, column: number, percent = false): string {
		if (this.published) return this.published.display(row, column, percent);
		const raw = this.rows[row]?.[column] ?? '';
		this.prepareArrays();
		if (!raw.startsWith('=') && !percent && !this.spilled.get(row)?.has(column)) return raw;
		this.budget = maxSheetCells * 2;
		let result: Scalar;
		try { result = this.value({ row, column }); }
		catch (error) { return error instanceof Error ? error.message : '#ERROR!'; }
		return displayScalar(result, percent);
	}

	private value(address: CellAddress): Scalar {
		if (--this.budget < 0 || this.depth >= 128) throw new Error('#NUM!');
		const { row, column } = address;
		const raw = this.rows[row]?.[column] ?? '';
		if (!raw && this.spilled.size) return this.spilled.get(row)?.get(column)?.value ?? null;
		if (this.formats?.[cellName(address)]?.kind === 'text') return raw;
		if (!raw.startsWith('=')) {
			if (!isNumeric(raw)) return raw || null;
			return Number(this.readInput?.(address, raw) ?? raw);
		}
		const key = cellKey(row, column);
		let formula = this.formulas.get(key);
		if (formula) {
			if (formula.evaluating) throw new Error('#CYCLE!');
			if (formula.value instanceof Error) throw formula.value;
			if (formula.value !== undefined) return formula.value;
		} else {
			formula = { evaluating: false };
			this.formulas.set(key, formula);
		}
		formula.evaluating = true;
		if (!this.sweep) this.remaining.delete(key);
		this.depth++;
		const reads: SheetRange[] = [];
		try {
			formula.expression ??= new Formula(raw.slice(1), this.names).parse();
			const output = formula.expression({
				address, read: ref => this.value(ref), height: this.height, width: this.width,
				depend: range => reads.push(range),
				markVolatile: () => this.volatile.add(key),
				isFormula: ref => !!this.rows[ref.row]?.[ref.column]?.startsWith('=') && this.formats?.[cellName(ref)]?.kind !== 'text',
			});
			const result = Array.isArray(output) ? this.spill(address, output, reads) : output;
			if (typeof result === 'string' && result.length > 32767) throw new Error('#VALUE!');
			if (typeof result === 'number' && !Number.isFinite(result)) throw new Error('#NUM!');
			formula.value = result;
			return result;
		} catch (error) {
			const failure = error instanceof Error && error.message.startsWith('#') ? error : new Error('#ERROR!');
			formula.value = failure;
			throw failure;
		} finally {
			formula.evaluating = false;
			this.depth--;
			this.dependencies.replace(key, reads);
			this.outputChanged?.(key, formula.value instanceof Error ? formula.value.message : formula.value, false);
		}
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

/** Check syntax with the same grammar as the grid, without evaluating source cells. */
export function supportsFormula(expression: string, names?: Worksheet['namedRanges']): boolean {
	try {
		new Formula(expression, rangeIndex(names)).parse();
		return true;
	} catch {
		return false;
	}
}

interface Evaluation {
	readonly address: CellAddress;
	readonly locals?: ReadonlyMap<string, Argument>;
	readonly height: number;
	readonly width: number;
	depend(range: SheetRange): void;
	markVolatile(): void;
	read(ref: CellAddress): Scalar;
	isFormula(ref: CellAddress): boolean;
}

type Expression = (context: Evaluation) => Argument;
type Operand = Expression | SheetRange;

function number(value: Scalar): number {
	if (typeof value === 'string' && !isNumeric(value)) throw new Error('#VALUE!');
	return Number(value);
}

function binary(operator: string, left: Scalar, right: Scalar): Scalar {
	switch (operator) {
		case '+': return number(left) + number(right);
		case '-': return number(left) - number(right);
		case '*': return number(left) * number(right);
		case '/':
			if (number(right) === 0) throw new Error('#DIV/0!');
			return number(left) / number(right);
		case '^': return number(left) ** number(right);
		case '&': return String(left ?? '') + String(right ?? '');
	}
	const a = typeof left === 'string' ? left.toUpperCase() : left ?? 0;
	const b = typeof right === 'string' ? right.toUpperCase() : right ?? 0;
	switch (operator) {
		case '=': return a === b;
		case '<>': return a !== b;
		case '<': return a < b;
		case '>': return a > b;
		case '<=': return a <= b;
		case '>=': return a >= b;
		default: throw new Error('#ERROR!');
	}
}

const precedence = new Map([
	['=', 1], ['<>', 1], ['<', 1], ['>', 1], ['<=', 1], ['>=', 1],
	['&', 2], ['+', 3], ['-', 3], ['*', 4], ['/', 4], ['^', 5],
]);

/** Parsing builds deferred reads so syntax checks and unused IF branches never evaluate cells. */
class Formula {
	private readonly tokens: string[];
	private index = 0;
	private locals?: Set<string>;
	constructor(expression: string, private readonly names: ReadonlyMap<string, SheetRange> | undefined) {
		if (expression.length > maxExpressionLength) throw new Error('#NUM!');
		this.tokens = expression.match(formulaToken)?.map(token => token.startsWith('"') ? token : token.toUpperCase()) ?? [];
	}

	private take(token: string): boolean {
		if (this.tokens[this.index] !== token) return false;
		this.index++;
		return true;
	}

	public parse(): Expression {
		const value = this.expression();
		if (this.index !== this.tokens.length) throw new Error('#ERROR!');
		return value;
	}

	private expression(minimum = 1): Expression {
		let result = this.atom();
		while (true) {
			const operator = this.tokens[this.index];
			const level = precedence.get(operator);
			if (level === undefined || level < minimum) return result;
			this.index++;
			const left = result, right = this.expression(level + 1);
			const apply = (a: Scalar, b: Scalar) => binary(operator, a, b);
			result = context => elementwise(left(context), right(context), apply);
		}
	}

	private atom(): Expression {
		if (this.take('-')) {
			const value = this.atom();
			return context => elementwise(value(context), null, a => -number(a));
		}
		if (this.take('+')) {
			const value = this.atom();
			return context => elementwise(value(context), null, number);
		}
		if (this.take('(')) {
			const value = this.expression();
			if (!this.take(')')) throw new Error('#ERROR!');
			return value;
		}
		const token = this.tokens[this.index++];
		if (!token) throw new Error('#ERROR!');
		if (isNumeric(token)) {
			const literal = Number(token);
			return () => literal;
		}
		if (token.length >= 2 && token.startsWith('"')) {
			const literal = token.slice(1, -1).replaceAll('""', '"');
			return () => literal;
		}
		if (token === '#REF!') throw new Error(token);
		if (this.take('(')) return this.call(token);
		if (this.locals?.has(token)) return context => context.locals!.get(token)!;
		const named = this.names?.get(token);
		if (!named && (token === 'TRUE' || token === 'FALSE')) return () => token === 'TRUE';
		if (named && this.tokens.length === 1 && (named.top !== named.bottom || named.left !== named.right)) throw new Error('#VALUE!');
		const range = named ?? this.reference(token);
		if (!range) throw new Error('#NAME?');
		return context => readArgument(context, range);
	}

	private reference(token: string): SheetRange | undefined {
		const start = parseAddress(token);
		if (!start) return undefined;
		const end = this.take(':') ? parseAddress(this.tokens[this.index++] ?? '') : start;
		if (!end) throw new Error('#REF!');
		return {
			top: Math.min(start.row, end.row), bottom: Math.max(start.row, end.row),
			left: Math.min(start.column, end.column), right: Math.max(start.column, end.column),
		};
	}

	private argument(): Operand {
		// Retain bare references for streaming aggregates and reference-aware functions.
		const position = this.index;
		const token = this.tokens[this.index++] ?? '';
		if (!this.locals?.has(token) && this.tokens[this.index] !== '(') {
			const range = this.names?.get(token) ?? this.reference(token);
			if (range && [',', ')'].includes(this.tokens[this.index])) return range;
		}
		this.index = position;
		return this.expression();
	}

	private letExpression(): Expression {
		const outer = this.locals;
		this.locals = new Set(outer);
		const bindings = new Map<string, Expression>();
		while (this.tokens[this.index + 1] === ',') {
			const name = this.tokens[this.index];
			if (!validRangeName(name) || bindings.has(name) || name === 'TRUE' || name === 'FALSE') throw new Error('#NAME?');
			this.index += 2;
			bindings.set(name, this.expression());
			if (!this.take(',')) throw new Error('#VALUE!');
			this.locals.add(name);
		}
		const body = this.expression();
		if (!bindings.size || !this.take(')')) throw new Error('#VALUE!');
		this.locals = outer;
		return context => {
			const locals = new Map(context.locals);
			const scope = { ...context, locals };
			for (const [name, expression] of bindings) locals.set(name, expression(scope));
			return body(scope);
		};
	}

	private call(name: string): Expression {
		if (name === 'LET') return this.letExpression();
		if (!canCalculate(name)) throw new Error('#NAME?');
		const args: Operand[] = [];
		if (!this.take(')')) {
			do { args.push(this.argument()); } while (this.take(','));
			if (!this.take(')')) throw new Error('#ERROR!');
		}
		if (!canCalculate(name, args.length)) throw new Error('#VALUE!');
		return context => evaluateCall(context, name, args);
	}
}

function readArgument(context: Evaluation, arg: Operand): Argument {
	if (typeof arg === 'function') return arg(context);
	context.depend(arg);
	if (arg.top === arg.bottom && arg.left === arg.right) return context.read({ row: arg.top, column: arg.left });
	if ((arg.bottom - arg.top + 1) * (arg.right - arg.left + 1) > maxSheetCells) throw new Error('#NUM!');
	const rows: Scalar[][] = [];
	for (let row = arg.top; row <= arg.bottom; row++) {
		const values: Scalar[] = [];
		for (let column = arg.left; column <= arg.right; column++) values.push(context.read({ row, column }));
		rows.push(values);
	}
	return rows;
}

function evaluateCall(context: Evaluation, name: string, args: Operand[]): Argument {
	const first = args[0];
	if (name === 'ROW' || name === 'COLUMN' || name === 'ISFORMULA') {
		if (typeof first === 'function') throw new Error('#VALUE!');
		const at = first ? { row: first.top, column: first.left } : context.address;
		if (name === 'ISFORMULA') {
			if (first) context.depend(first);
			return context.isFormula(at);
		}
		return 1 + (name === 'ROW' ? at.row : at.column);
	}
	if (name === 'RAND' || name === 'RANDBETWEEN' || name === 'NOW' || name === 'TODAY') context.markVolatile();
	const read = (index: number) => readArgument(context, args[index]);
	switch (name) {
		case 'SUM': case 'COUNT': case 'AVERAGE': case 'MIN': case 'MAX': return aggregate(context, name, args);
		case 'IF': {
			const test = read(0);
			if (Array.isArray(test)) throw new Error('#VALUE!');
			return test ? read(1) : args.length > 2 ? read(2) : false;
		}
		case 'IFERROR': case 'IFNA': case 'ISERROR': case 'ISERR': case 'ISNA':
			try {
				const value = read(0);
				return name.startsWith('IS') ? false : value;
			} catch (error) {
				if (!(error instanceof Error) || error.message === '#CYCLE!') throw error;
				const na = error.message === '#N/A';
				if (name === 'IFNA' && !na) throw error;
				if (name.startsWith('IF')) return args.length > 1 ? read(1) : '';
				return name === 'ISERROR' || (name === 'ISNA' ? na : !na);
			}
		default: return calculateFunction(name, args.map(arg => readArgument(context, arg)));
	}
}

/** Stream numeric aggregates so large ranges neither allocate a matrix nor visit trailing blanks. */
function aggregate(context: Evaluation, name: string, args: Operand[]): number {
	let total = 0, count = 0, min = Infinity, max = -Infinity;
	const collect = (value: Scalar) => {
		if (typeof value !== 'number') return;
		total += value;
		count++;
		min = Math.min(min, value);
		max = Math.max(max, value);
	};
	for (const arg of args) {
		if (typeof arg === 'function') {
			const result = arg(context);
			if (Array.isArray(result)) for (const row of result) row.forEach(collect);
			else collect(result);
			continue;
		}
		context.depend(arg);
		const bottom = Math.min(context.height - 1, arg.bottom);
		const right = Math.min(context.width - 1, arg.right);
		for (let row = arg.top; row <= bottom; row++) {
			for (let column = arg.left; column <= right; column++) collect(context.read({ row, column }));
		}
	}
	switch (name) {
		case 'COUNT': return count;
		case 'MIN': return count ? min : 0;
		case 'MAX': return count ? max : 0;
		case 'AVERAGE':
			if (!count) throw new Error('#DIV/0!');
			return total / count;
		default: return total;
	}
}

function moveAddress(address: CellAddress, rows: number, columns: number): string {
	const row = address.row + rows, column = address.column + columns;
	if (row < 0 || column < 0 || (row + 1) * (column + 1) > maxSheetCells) return '#REF!';
	return cellName({ row, column });
}

/** Parse the source addresses once for horizontal copies and formulas outside
 * the shared-column grammar. Each destination still has its own bounds check. */
export function formulaCopies(value: string): (rows: number, columns: number) => string {
	const parts: { before: string; address: CellAddress; }[] = [];
	let start = 0;
	if (value.startsWith('=')) {
		for (const match of value.matchAll(formulaReference)) {
			if (!match[1]) continue;
			parts.push({ before: value.slice(start, match.index), address: parseAddress(match[1])! });
			if (match[2]) parts.push({ before: ':', address: parseAddress(match[2])! });
			start = match.index + match[0].length;
		}
	}
	if (!parts.length) return () => value;
	const tail = value.slice(start);
	return (rows, columns) => {
		let result = '';
		for (const part of parts) result += part.before + moveAddress(part.address, rows, columns);
		return result + tail;
	};
}

/** Relative references are translated only in the supported same-sheet grammar. */
export function translateFormula(value: string, rows: number, columns: number): string {
	if (!value.startsWith('=')) return value;
	const move = (reference: string) => moveAddress(parseAddress(reference)!, rows, columns);
	return value.replace(formulaReference, (token, first?: string, last?: string) => {
		if (!first) return token;
		return last ? move(first) + ':' + move(last) : move(first);
	});
}
