import { cellName, maxSheetCells, parseAddress, type CellAddress, type Worksheet } from './worksheet.js';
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

/** A calculation cache lives for one version of one worksheet. Only requested cells are evaluated. */
export class SheetCalculation {
	private readonly values = new Map<string, number | string>();
	private readonly pending = new Set<string>();
	private readonly names;
	private budget = 0;

	static forSheet(sheet: Worksheet, readInput?: ReadInput): SheetCalculation {
		return new SheetCalculation(sheet.rows, sheet.numberFormats, readInput, sheet.namedRanges);
	}

	constructor(private readonly rows: readonly (readonly string[])[], private readonly formats?: Worksheet['numberFormats'],
		private readonly readInput?: ReadInput, names?: Worksheet['namedRanges']) {
		this.names = rangeIndex(names);
	}

	public display(row: number, column: number, percent = false): string {
		const raw = this.rows[row]?.[column] ?? '';
		if (!raw.startsWith('=') && !percent) return raw;
		this.budget = maxSheetCells * 2;
		const result = this.value({ row, column });
		if (typeof result === 'string') return result;
		return String(Number((result * (percent ? 100 : 1)).toPrecision(15))) + (percent ? '%' : '');
	}

	private value(address: CellAddress): number | string {
		if (--this.budget < 0 || this.pending.size >= 128) throw new Error('#NUM!');
		const { row, column } = address;
		const raw = this.rows[row]?.[column] ?? '';
		if (this.formats?.[cellName(address)]?.kind === 'text') return raw;
		if (!raw.startsWith('=')) {
			if (!isNumeric(raw)) return raw;
			return Number(this.readInput?.(address, raw) ?? raw);
		}
		const key = row + ',' + column;
		if (this.pending.has(key)) throw new Error('#CYCLE!');
		const cached = this.values.get(key);
		if (cached !== undefined) return cached;
		this.pending.add(key);
		try {
			const result = new Formula(raw.slice(1), ref => {
				const value = this.value(ref);
				if (typeof value === 'string' && this.rows[ref.row]?.[ref.column]?.startsWith('=') && this.formats?.[cellName(ref)]?.kind !== 'text') throw new Error(value);
				return value;
			}, this.rows.length, this.rows[0]?.length ?? 0, this.names).evaluate();
			if (!Number.isFinite(result)) throw new Error('#NUM!');
			this.values.set(key, result);
			return result;
		} catch (error) {
			const message = error instanceof Error && error.message.startsWith('#') ? error.message : '#ERROR!';
			this.values.set(key, message);
			return message;
		} finally {
			this.pending.delete(key);
		}
	}
}

/** Check syntax with the same grammar as the grid, without evaluating source cells. */
export function supportsFormula(expression: string, names?: Worksheet['namedRanges']): boolean {
	try {
		new Formula(expression, undefined, 0, 0, rangeIndex(names)).evaluate();
		return true;
	} catch {
		return false;
	}
}

/** Small arithmetic grammar. Cell contents never become executable JavaScript. */
class Formula {
	private readonly tokens: string[];
	private index = 0;
	constructor(
		expression: string,
		private readonly read: ((address: CellAddress) => number | string) | undefined,
		private readonly height: number,
		private readonly width: number,
		private readonly names: ReadonlyMap<string, SheetRange> | undefined,
	) {
		if (expression.length > 4096) throw new Error('#NUM!');
		this.tokens = expression.toUpperCase().match(formulaToken) ?? [];
	}
	private take(token: string): boolean {
		if (this.tokens[this.index] !== token) return false;
		this.index++;
		return true;
	}
	private expect(token: string): void {
		if (!this.take(token)) throw new Error('#ERROR!');
	}

	public evaluate(): number {
		const value = this.expression();
		if (this.index !== this.tokens.length) throw new Error('#ERROR!');
		return value;
	}
	private expression(): number {
		let result = this.product();
		while (true) {
			if (this.take('+')) result += this.product();
			else if (this.take('-')) result -= this.product();
			else return result;
		}
	}
	private product(): number {
		let result = this.atom();
		while (true) {
			if (this.take('*')) result *= this.atom();
			else if (this.take('/')) {
				const divisor = this.atom();
				if (this.read && divisor === 0) throw new Error('#DIV/0!');
				result /= divisor;
			} else return result;
		}
	}
	private atom(): number {
		if (this.take('-')) return -this.atom();
		if (this.take('+')) return this.atom();
		if (this.take('(')) {
			const value = this.expression();
			this.expect(')');
			return value;
		}
		const token = this.tokens[this.index++];
		if (!token) throw new Error('#ERROR!');
		if (isNumeric(token)) return Number(token);
		if (token === '#REF!') throw new Error(token);
		if (this.take('(')) return this.aggregate(token);
		const named = this.names?.get(token);
		if (named && (named.top !== named.bottom || named.left !== named.right)) throw new Error('#VALUE!');
		const ref = named ? { row: named.top, column: named.left } : parseAddress(token);
		if (!ref) throw new Error('#NAME?');
		const value = this.read?.(ref) ?? 0;
		if (value === '') return 0;
		if (typeof value === 'string') throw new Error('#VALUE!');
		return value;
	}
	private aggregate(name: string): number {
		let total = 0, count = 0, min = Infinity, max = -Infinity;
		const collect = (value: string | number | undefined) => {
			if (typeof value !== 'number') return;
			total += value;
			count++;
			min = Math.min(min, value);
			max = Math.max(max, value);
		};
		do {
			const named = this.names?.get(this.tokens[this.index] ?? '');
			if (named && (this.tokens[this.index + 1] === ',' || this.tokens[this.index + 1] === ')')) {
				this.index++;
				for (let row = named.top; row <= named.bottom && row < this.height; row++) {
					for (let column = named.left; column <= named.right && column < this.width; column++) {
						collect(this.read?.({ row, column }));
					}
				}
				continue;
			}
			const start = parseAddress(this.tokens[this.index] ?? '');
			if (start && this.tokens[this.index + 1] === ':') {
				this.index += 2;
				const end = parseAddress(this.tokens[this.index++] ?? '');
				if (!end) throw new Error('#REF!');
				// All supported aggregates ignore blanks outside the stored rectangle.
				const bottom = Math.min(this.height - 1, Math.max(start.row, end.row));
				const right = Math.min(this.width - 1, Math.max(start.column, end.column));
				for (let row = Math.min(start.row, end.row); row <= bottom; row++) {
					for (let column = Math.min(start.column, end.column); column <= right; column++) {
						collect(this.read?.({ row, column }));
					}
				}
			} else if (start && (this.tokens[this.index + 1] === ',' || this.tokens[this.index + 1] === ')')) {
				this.index++;
				collect(this.read?.(start));
			} else collect(this.expression());
		} while (this.take(','));
		this.expect(')');
		switch (name) {
			case 'SUM': return total;
			case 'COUNT': return count;
			case 'MIN': return count ? min : 0;
			case 'MAX': return count ? max : 0;
			case 'AVERAGE':
				if (this.read && count === 0) throw new Error('#DIV/0!');
				return total / count;
			default: throw new Error('#NAME?');
		}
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
