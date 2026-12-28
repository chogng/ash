import { cellAddress } from '../../../src/ash/sessions/contrib/sheets/common/sheetDependencies.ts';
import { displayScalar } from '../../../src/ash/sessions/contrib/sheets/common/sheetFormula.ts';

export function rangeFixture(count, scenario) {
	const [family, order] = scenario.split(' ');
	const queries = 4;
	const lookup = family === 'XLOOKUP' || family === 'VLOOKUP';
	const threshold = family === 'COUNTIF';
	const keys = 'A1:A' + count;
	const amounts = 'B1:B' + count;
	const min = Math.floor(count / 3);
	// A permutation for lookups. For aggregates group g occurs g times in
	// each 2,080-row cycle so adjacent criteria have different answers.
	const key = i => order === 'sorted' ? i + 1 : lookup ? (i * 37) % count + 1 : Math.ceil((Math.sqrt(8 * (i % 2080 + 1) + 1) - 1) / 2);
	const rows = Array.from({ length: count }, (_, i) => [String(key(i)), String(order === 'unsorted' ? (i * 37) % count + 1 : i + 1)]);
	const control = i => String(lookup ? key(count - 1 - i) : threshold ? min + i : 10 + i);
	for (let i = 0; i < queries; i++) {
		const ref = 'A' + (count + i + 1);
		const tests = keys + ',' + ref + ',' + amounts + ',">=' + min + '"';
		const args = {
			XLOOKUP: ref + ',' + keys + ',' + amounts,
			VLOOKUP: ref + ',A1:B' + count + ',2,FALSE',
			SUMIF: keys + ',' + ref + ',' + amounts,
			COUNTIFS: tests,
			SUMIFS: amounts + ',' + tests,
			COUNTIF: amounts + ',">"&' + ref,
		};
		rows.push([control(i), '=' + family + '(' + args[family] + ')']);
	}

	let last = [];
	function check(pairs, calc) {
		if (pairs[0] !== rows.length || pairs[1] !== 2) throw new Error('Incorrect worksheet size');
		const pending = new Map();
		const next = [];
		for (let q = 0; q < queries; q++) {
			const target = Number(rows[count + q][0]);
			let answer = 0;
			for (let i = 0; i < count; i++) {
				const value = Number(rows[i][1]);
				if (threshold) {
					if (value > target) answer++;
				} else if (Number(rows[i][0]) === target) {
					if (lookup) { answer = value; break; }
					if (family === 'SUMIF' || value >= min) answer += family === 'COUNTIFS' ? 1 : value;
				}
			}
			next.push(answer);
			if (last[q] !== answer) pending.set(count + q, answer);
			const actual = calc.display(count + q, 1);
			if (actual !== displayScalar(answer, false)) throw new Error([family, q, actual, answer].join(' '));
		}
		for (let j = 2; j < pairs.length; j += 2) {
			const { row, column } = cellAddress(pairs[j]);
			if (column !== 1 || pending.get(row) !== pairs[j + 1] || !pending.delete(row)) throw new Error('Wrong delta for ' + family);
		}
		if (pending.size) throw new Error('Missing delta for ' + family);
		last = next;
	}

	async function run(measure, smoke, transport) {
		let seq = queries;
		for (const [action, n, repeats] of [['probe', 1, transport ? 16 : 3], ['batch', queries, transport ? 5 : 1]]) {
			const warmups = transport && !smoke && action === 'probe' ? 3 : 1;
			for (let pass = -warmups; pass < (smoke ? 1 : repeats); pass++) {
				const changes = [];
				for (let q = 0; q < n; q++) {
					rows[count + q][0] = control(seq++);
					changes.push({ row: count + q, column: 0 });
				}
				await measure(action, changes, pass >= 0);
			}
		}
		const column = threshold ? 1 : 0;
		const row = lookup ? 0 : threshold ? count - 1 : rows.findLastIndex((r, i) => i < count && r[0] === rows[count][0]);
		const old = rows[row][column];
		const changed = lookup ? rows[count][0] : '0';
		for (let pass = -1; pass < (smoke ? 1 : transport ? 6 : 2); pass++) {
			rows[row][column] = pass % 2 === 0 ? old : changed;
			await measure('source', [{ row, column }], pass >= 0);
		}
	}
	return { rows, queries, check, run };
}
