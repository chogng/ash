import { elementwise } from './sheetArrayFunctions.js';
import { calculateFunction, canCalculate, type Argument, type Scalar } from './sheetFunctionRuntime.js';
import { cellName, maxSheetCells, parseAddress, validRangeName, type CellAddress, type Worksheet } from './worksheet.js';
import type { SheetRange } from './sheetRanges.js';
import { formulaReference, isNumeric } from './sheetCells.js';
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

type ReadInput = (address: CellAddress, value: string) => string;

/** A calculation cache lives for one version of one worksheet. Ordinary formulas are read on demand and array outputs are indexed once. */
export class SheetCalculation {
	private readonly values = new Map<string, Scalar | Error>();
	private readonly pending = new Set<string>();
	private readonly names;
	private budget = 0;
	private readonly spilled = new Map<number, Map<number, Scalar>>();
	private arraysReady = false;
	private height: number;
	private width: number;

	static forSheet(sheet: Worksheet, readInput?: ReadInput): SheetCalculation {
		return new SheetCalculation(sheet.rows, sheet.numberFormats, readInput, sheet.namedRanges, sheet.merges);
	}

	constructor(private readonly rows: readonly (readonly string[])[], private readonly formats?: Worksheet['numberFormats'],
		private readonly readInput?: ReadInput, names?: Worksheet['namedRanges'], private readonly merges?: Worksheet['merges']) {
		this.names = rangeIndex(names);
		this.height = rows.length;
		this.width = rows[0]?.length ?? 0;
	}

	// A virtual grid can render an output cell before the formula that owns it. Discover
	// array anchors once per revision without materializing results in the workbook.
	private prepareArrays(): void {
		if (this.arraysReady) return;
		this.arraysReady = true;
		for (let row = 0; row < this.rows.length; row++) {
			const line = this.rows[row];
			for (let column = 0; column < line.length; column++) {
				const raw = line[column];
				if (!raw.startsWith('=') || !/\b(?:FILTER|SORTN|SPLIT|LET|REGEXMATCH|REGEXEXTRACT|REGEXREPLACE)\s*\(/iu.test(raw)) continue;
				this.budget = maxSheetCells * 2;
				try { this.value({ row, column }); }
				catch { /* The formula cell retains its error. */ }
			}
		}
	}

	private spill({ row, column }: CellAddress, data: Scalar[][]): Scalar {
		const bottom = row + data.length - 1, right = column + data[0].length - 1;
		if (bottom === row && right === column) return data[0][0];
		const height = Math.max(this.height, bottom + 1), width = Math.max(this.width, right + 1);
		if (height * width > maxSheetCells || this.merges?.some(m => m.left <= right && m.right >= column && m.top <= bottom && m.bottom >= row)) throw new Error('#SPILL!');
		for (let r = row; r <= bottom; r++) {
			for (let c = column; c <= right; c++) {
				if (r === row && c === column) continue;
				if (this.rows[r]?.[c] || this.spilled.get(r)?.has(c)) throw new Error('#SPILL!');
			}
		}
		this.height = height;
		this.width = width;
		for (const [r, line] of data.entries()) {
			const cells = this.spilled.get(row + r) ?? new Map<number, Scalar>();
			for (let c = r ? 0 : 1; c < line.length; c++) cells.set(column + c, line[c]);
			this.spilled.set(row + r, cells);
		}
		return data[0][0];
	}

	get rowCount(): number { this.prepareArrays(); return this.height; }
	get columnCount(): number { this.prepareArrays(); return this.width; }

	spilledColumns(row: number): Iterable<number> | undefined {
		this.prepareArrays();
		return this.spilled.get(row)?.keys();
	}

	public display(row: number, column: number, percent = false): string {
		const raw = this.rows[row]?.[column] ?? '';
		this.prepareArrays();
		if (!raw.startsWith('=') && !percent && !this.spilled.get(row)?.has(column)) return raw;
		this.budget = maxSheetCells * 2;
		let result: Scalar;
		try { result = this.value({ row, column }); }
		catch (error) { return error instanceof Error ? error.message : '#ERROR!'; }
		if (typeof result === 'boolean') return result ? 'TRUE' : 'FALSE';
		if (result === null) return '0';
		if (typeof result === 'string') return result;
		return String(Number((result * (percent ? 100 : 1)).toPrecision(15))) + (percent ? '%' : '');
	}

	private value(address: CellAddress): Scalar {
		if (--this.budget < 0 || this.pending.size >= 128) throw new Error('#NUM!');
		const { row, column } = address;
		const raw = this.rows[row]?.[column] ?? '';
		if (!raw && this.spilled.size) return this.spilled.get(row)?.get(column) ?? null;
		if (this.formats?.[cellName(address)]?.kind === 'text') return raw;
		if (!raw.startsWith('=')) {
			if (!isNumeric(raw)) return raw || null;
			return Number(this.readInput?.(address, raw) ?? raw);
		}
		const key = row + ',' + column;
		if (this.pending.has(key)) throw new Error('#CYCLE!');
		const cached = this.values.get(key);
		if (cached instanceof Error) throw cached;
		if (cached !== undefined) return cached;
		this.pending.add(key);
		try {
			const output = new Formula(raw.slice(1), this.names).parse()({
				address, read: ref => this.value(ref), height: this.height, width: this.width,
				isFormula: ref => !!this.rows[ref.row]?.[ref.column]?.startsWith('=') && this.formats?.[cellName(ref)]?.kind !== 'text',
			});
			const result = Array.isArray(output) ? this.spill(address, output) : output;
			if (typeof result === 'string' && result.length > 32767) throw new Error('#VALUE!');
			if (typeof result === 'number' && !Number.isFinite(result)) throw new Error('#NUM!');
			this.values.set(key, result);
			return result;
		} catch (error) {
			const failure = error instanceof Error && error.message.startsWith('#') ? error : new Error('#ERROR!');
			this.values.set(key, failure);
			throw failure;
		} finally {
			this.pending.delete(key);
		}
	}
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
	private locals = new Set<string>();
	constructor(expression: string, private readonly names: ReadonlyMap<string, SheetRange> | undefined) {
		if (expression.length > 4096) throw new Error('#NUM!');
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
			result = context => elementwise(left(context), right(context), (a, b) => binary(operator, a, b));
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
		if (isNumeric(token)) return () => Number(token);
		if (token.length >= 2 && token.startsWith('"')) return () => token.slice(1, -1).replaceAll('""', '"');
		if (token === '#REF!') throw new Error(token);
		if (this.take('(')) return this.call(token);
		if (this.locals.has(token)) return context => context.locals!.get(token)!;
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
		if (!this.locals.has(token) && this.tokens[this.index] !== '(') {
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
		if (name === 'ISFORMULA') return context.isFormula(at);
		return 1 + (name === 'ROW' ? at.row : at.column);
	}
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

/** Relative references are translated only in the supported same-sheet grammar. */
export function translateFormula(value: string, rows: number, columns: number): string {
	if (!value.startsWith('=')) return value;
	const move = (reference: string) => {
		const address = parseAddress(reference)!;
		const row = address.row + rows, column = address.column + columns;
		if (row < 0 || column < 0 || (row + 1) * (column + 1) > maxSheetCells) return '#REF!';
		return cellName({ row, column });
	};
	return value.replace(formulaReference, (token, first?: string, last?: string) => {
		if (!first) return token;
		return last ? move(first) + ':' + move(last) : move(first);
	});
}
