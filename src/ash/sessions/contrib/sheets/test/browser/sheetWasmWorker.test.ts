import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { test } from 'mocha';
import { SheetWasmWorker } from '../../browser/sheetWasmWorker.js';
import { Event } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { SheetBlock, SheetPaste } from '../../common/sheetFill.js';
import { WorkbookModel } from '../../common/workbookModel.js';
import { WorkbookJournal } from '../../common/workbookJournal.js';
import { SheetResults, SheetWorkerClient } from '../../browser/sheetWorkerClient.js';
import { cellKey, parseSheetRange } from '../../common/sheetCells.js';
import { SheetCalculation } from '../../common/sheetFormula.js';
import { calculationSignatures, canCalculate, type Scalar } from '../../common/sheetFunctionRuntime.js';
import { loadSheetRuntime } from '../../browser/sheetRuntime.js';
import { functionGroups } from '../../common/sheetFunctions.js';
import { readSheetDelta, SheetPackets, type SheetUpdate } from '../../common/sheetPacket.js';
import { createWorksheet, type Worksheet } from '../../common/worksheet.js';
import { examples, inputs } from '../common/sheetFunctionCases.js';

async function loadCore() {
	const url = pathToFileURL('.build/sheet-calc/web/ash_sheet_calc.js');
	const bindings = await import(url.href) as typeof import('../../../../../../../.build/sheet-calc/web/ash_sheet_calc.js');
	bindings.initSync({ module: await readFile(new URL('ash_sheet_calc_bg.wasm', url)) });
	return bindings.Worksheet;
}

async function exercise(sheet: Worksheet, run: (send: (update: SheetUpdate) => Promise<ArrayBuffer>, results: SheetResults) => Promise<void>) {
	const worker = new SheetWasmWorker(loadCore());
	const packets = new SheetPackets();
	const results = new SheetResults(sheet);
	try {
		await run(async update => {
			const delta = await worker.$calculate(packets.encode(update), update.kind === 'open' ? { names: update.names, merges: update.merges, locale: update.locale } : undefined);
			results.apply(delta);
			return delta;
		}, results);
	} finally {
		worker.dispose();
	}
}

function open(sheet: Worksheet): SheetUpdate {
	return {
		kind: 'open', rows: sheet.rows, merges: sheet.merges, names: sheet.namedRanges,
		text: Object.keys(sheet.numberFormats ?? {}).filter(k => sheet.numberFormats![k].kind === 'text'),
	};
}

function values(buffer: ArrayBuffer) {
	const changes = new Map<number, Scalar | undefined>();
	readSheetDelta(buffer, (key, value) => {
		assert.ok(!changes.has(key));
		changes.set(key, value);
	});
	return changes;
}

test('Wasm restores shared columns with sparse exceptions and tracks only their actual dependencies', async () => {
	const model = new WorkbookModel('test', 'sheet', [['']], undefined, () => { });
	model.setCells(0, 0, SheetBlock.paste(Array.from({ length: 2048 }, (_, row) =>
		[row + 1, '=A' + (row + 1) + '*2', '常规', '=42'].join('\t')).join('\n'))!);
	const first = model.prepareSave()!;
	first.committed!();
	model.setCell(2047, 1, '尾行');
	model.setCell(8, 3, '=B1+1');
	model.setCell(0, 1, '=A2*3');
	model.setCell(10, 1, '');
	model.setCell(0, 0, '8');
	const delta = model.prepareSave()!;
	const journal = WorkbookJournal.read(delta.fields.layout, JSON.parse(first.snapshot!));
	const restored = new WorkbookModel('test', 'sheet', journal, 'rev', () => { });
	const { calculation, sheet } = restored;
	assert.equal(calculation.pendingCount, 4094);
	assert.equal(calculation.openingTemplates, undefined);
	assert.deepEqual(calculation.openingColumns?.overrides?.offsets, [1, 35, 41, 8189]);
	const update = { ...open(sheet), ...calculation.openingColumns };
	const packet = new SheetPackets().encode(update);
	assert.equal(new DataView(packet).getUint32(4, true), 7);
	await exercise(sheet, async (send, results) => {
		await send(update);
		assert.equal(results.display(0, 1), '6');
		assert.equal(results.display(1, 1), '4');
		assert.equal(results.display(8, 3), '7');
		assert.equal(results.display(10, 1), '');
		assert.equal(results.display(2047, 1), '尾行');
		assert.equal(results.display(2046, 1), '4094');
		const changed = await send({ kind: 'edit', height: 2048, width: 4, keys: [cellKey(1, 0)], values: ['11'] });
		assert.deepEqual(values(changed), new Map([[cellKey(0, 1), 33], [cellKey(1, 1), 22], [cellKey(8, 3), 34]]));
	});
	restored.setCell(1, 0, '2'.repeat(140000));
	const fresh = restored.prepareSave()!;
	const saved = JSON.parse(fresh.snapshot!);
	assert.deepEqual(saved[0].columns[1].parts, ['=A', 1, '*2']);
	assert.deepEqual(WorkbookJournal.read(fresh.fields.layout, saved).book.sheets, restored.sheets);
});

test('Every deterministic calculation has a checked result on the foreground and worker paths', async () => {
	const volatile = new Set(['NOW', 'TODAY', 'RAND', 'RANDBETWEEN']);
	const supported = functionGroups.flatMap(g => g.items.map(item => item.name)).filter(name => canCalculate(name));
	const covered = examples.map(([formula]) => formula.slice(0, formula.indexOf('(')));
	assert.deepEqual([...covered, ...volatile].sort(), supported.sort());
	const checks = examples.flatMap(([expr, expected]) =>
		(Array.isArray(expected) ? expected : [expected]).map((value, offset) => ({ expr, value, offset })));
	const sheet = createWorksheet(checks.map(({ expr, offset }, i) => [...(inputs[i] ?? Array(8).fill('')), offset ? '' : '=' + expr, '']));
	const local = SheetCalculation.forSheet(sheet);
	await exercise(sheet, async (send, results) => {
		await send(open(sheet));
		for (const [i, { expr, value: expected }] of checks.entries()) {
			const value = local.display(i, 8);
			if (typeof expected === 'number') {
				assert.ok(value !== '' && Math.abs(Number(value) - expected) <= 1e-7, expr + ' returned ' + value);
			} else assert.equal(value, expected, expr);
			assert.equal(results.display(i, 8), value, expr);
		}
	});
});

test('Foreground and worker reuse one compiled module with independent instances', async () => {
	const [first, second] = await Promise.all([loadSheetRuntime(), loadSheetRuntime()]);
	assert.ok(first instanceof WebAssembly.Module);
	assert.equal(first, second);
	assert.ok(!WebAssembly.Module.imports(first).some(entry => entry.name.startsWith('__wbg_invoke_')));
	const url = pathToFileURL('.build/sheet-calc/web/ash_sheet_calc.js');
	url.search = 'isolated-worker';
	const worker = await import(url.href) as typeof import('../../../../../../../.build/sheet-calc/web/ash_sheet_calc.js');
	const state = worker.initSync({ module: structuredClone(first) });
	const foreground = await import('../../../../../../../.build/sheet-calc/web/ash_sheet_calc.js');
	assert.equal(foreground.compiledModule(), first);
	assert.notEqual(state.memory, foreground.initSync({ module: first }).memory);
	using sheet = worker.Worksheet.onDemand(calculationSignatures());
	sheet.begin(new Uint8Array(new SheetPackets().encode(open(createWorksheet([['=FACT(5)', '=PMT(0,10,1000)']])))));
	assert.equal(sheet.value(0, 0), 120);
	assert.equal(sheet.value(0, 1), -100);
});

test('All deterministic catalog examples run without any JS formula callback', async () => {
	const formulas = examples.flatMap(([expr, value]) => Array.isArray(value) ? value.map((_, i) => i ? '' : expr) : [expr]);
	const sheet = createWorksheet(formulas.map((expr, i) => [...(inputs[i] ?? Array(8).fill('')), expr ? '=' + expr : '', '']));
	const Core = await loadCore();
	using core = new Core(calculationSignatures());
	const packets = new SheetPackets();
	const results = new SheetResults(sheet);
	const run = (update: SheetUpdate) => {
		core.begin(new Uint8Array(packets.encode(update)));
		while (!core.step(8)) { /* Exercise suspended evaluation as well. */ }
		results.apply(core.finish().buffer as ArrayBuffer);
		const local = SheetCalculation.forSheet(sheet);
		for (const [i, expr] of formulas.entries()) assert.equal(results.display(i, 8), local.display(i, 8), expr);
	};
	run(open(sheet));
	sheet.rows[0][0] = '11';
	sheet.rows[1][6] = '120';
	run({ kind: 'edit', height: sheet.rows.length, width: 10, keys: [cellKey(0, 0), cellKey(1, 6)], values: ['11', '120'] });
});

test('Excel examples preserve tail conventions, coupon dates, and cash-flow timing', async () => {
	// Microsoft Support examples are often printed as rounded currency or percentages.
	const data = [
		[6, 7, 9, 15, 21],
		[20, 28, 31, 38, 40],
		[-10000, 2750, 4250, 3250, 2750],
		['2008-01-01', '2008-03-01', '2008-10-30', '2009-02-15', '2009-04-01'],
		[3, 4, 5, 8, 9, 1, 2, 4, 5],
		[6, 19, 3, 2, 14, 4, 5, 17, 1],
	];
	const cases: [string, number, number][] = [
		['F.TEST(A1:A5,B1:B5)', 0.64831785, 1e-8],
		['FTEST(B1:B5,A1:A5)', 0.64831785, 1e-8],
		['T.TEST(E1:E9,F1:F9,2,1)', 0.196016, 5e-7],
		['XIRR(C1:C5,D1:D5,0.1)', 0.3733625352382659, 1e-12],
		['XNPV(XIRR(C1:C5,D1:D5),C1:C5,D1:D5)', -0.000010030772727986914, 1e-10],
		['PRICE(DATE(2008,2,15),DATE(2017,11,15),0.0575,0.065,100,2,0)', 94.63, 0.005],
		['YIELD(DATE(2008,2,15),DATE(2016,11,15),0.0575,95.04287,100,2,0)', 0.065, 1e-8],
		['MDURATION(DATE(2008,1,1),DATE(2016,1,1),0.08,0.09,2,1)', 5.736, 0.0005],
		['DURATION(DATE(2018,7,1),DATE(2048,1,1),0.08,0.09,2,1)', 10.9191453, 5e-8],
		['TBILLPRICE("2008-03-31","2008-06-01",0.09)', 98.45, 1e-12],
		['TBILLEQ("3/31/2008","6/1/2008",0.0914)', 0.094151493565943, 1e-13],
		['ACCRINTM(39539,39614,0.1,,3)', 20.54794521, 5e-9],
		['CUMPRINC(0.05,10,1000,1,1,1)-PMT(0.05,10,1000,,1)', 0, 1e-10],
		['VDB(2400,300,120,6,18,1.5)', 311.81, 0.005],
		['BINOM.DIST.RANGE(60,0.75,45,50)', 0.524, 0.0005],
		['RATE(1,,-100,110)', 0.1, 1e-12],
		['CHIDIST(18.307,10)', 0.0500006, 5e-8],
		['FINV(0.01,6,4)', 15.206865, 5e-7],
		['LOGNORMDIST(4,3.5,1.2)', 0.0390836, 5e-8],
		['TINV(0.05464,60)', 1.96, 0.00005],
		['COUPNCD("2024-02-29","2025-08-31",2,1)', 45535, 0],
	];
	const sheet = createWorksheet(cases.map(([expr], i) => [...data.map(column => String(column[i] ?? '')), '=' + expr]));
	const local = SheetCalculation.forSheet(sheet);
	await exercise(sheet, async (send, results) => {
		await send(open(sheet));
		for (const [i, [expr, expected, tolerance]] of cases.entries()) {
			const value = results.display(i, 6);
			assert.equal(value, local.display(i, 6), expr);
			assert.ok(value && Math.abs(Number(value) - expected) <= tolerance, expr + ' returned ' + value);
		}
	});
});

test('SORT moves whole columns and refreshes its spill and dependent cells after edits', async () => {
	const sheet = createWorksheet([
		['2', '4', '1', '=SORT(A1:C2,1,-1,TRUE)', '', '', '=E2'],
		['a', 'b', 'c', '', '', '', ''],
	]);
	await exercise(sheet, async (send, results) => {
		await send(open(sheet));
		const check = (expected: string[]) => {
			const local = SheetCalculation.forSheet(sheet);
			for (const calc of [local, results]) {
				assert.deepEqual([0, 1].flatMap(row => [3, 4, 5].map(col => calc.display(row, col))), expected);
				assert.equal(calc.display(0, 6), expected[4]);
			}
		};
		const edit = (row: number, col: number, value: string) => {
			sheet.rows[row][col] = value;
			return send({ kind: 'edit', height: 2, width: 7, keys: [cellKey(row, col)], values: [value] });
		};
		check(['4', '2', '1', 'b', 'a', 'c']);
		await edit(0, 0, '5');
		check(['5', '4', '1', 'a', 'b', 'c']);
		await edit(1, 4, 'blocked');
		check(['#SPILL!', '', '', '', 'blocked', '']);
		await edit(1, 4, '');
		check(['5', '4', '1', 'a', 'b', 'c']);
	});
});

test('Wasm evaluates the same deterministic catalog as synchronous reads, including errors', async () => {
	const expressions = functionGroups.flatMap(group => group.items).filter(({ name }) =>
		canCalculate(name) && !['NOW', 'TODAY', 'RAND', 'RANDBETWEEN', 'LET'].includes(name)
	).map(({ name }) => {
		let arity = 0;
		while (!canCalculate(name, arity) && arity < 32) arity++;
		assert.ok(arity < 32, name);
		return name + '(' + Array(arity).fill('1').join(',') + ')';
	});
	expressions.push(
		'LET(销量,A1:A3,SUM(销量))', 'LET(x,2,LET(x,x*3,x)+x)', 'SUMIF(B1:B3,"east",A1:A3)',
		'IFERROR(1/0,"错误")', 'IFNA(NA(),"空")', 'IF(A1>0,"a""b",1/0)', 'ISFORMULA(C1)',
		'XLOOKUP("west",B1:B3,A1:A3)', 'STDEV.P(A1:A2)', 'YEAR(DATE(2024,2,1))', 'PMT(0,10,1000)',
		'REGEXEXTRACT("area 123","[0-9]+")', 'SUM(FILTER(A1:A3,A1:A3>2))', 'UPPER(B1)&TEXT(A1,"0.00")',
		'ROUND()', 'PI(1)', 'LAMBDA(1)', 'constructor(1)', 'COUNTIF(D1:D999999,2)', 'REPT("x",1E9)', '1/0',
	);
	const sheet = createWorksheet(expressions.map((expr, i) => [String(2 * i + 2), i === 1 ? 'west' : 'east', '=' + expr]));
	const reference = SheetCalculation.forSheet(sheet);
	await exercise(sheet, async (send, results) => {
		await send(open(sheet));
		for (const [i, expression] of expressions.entries()) {
			assert.equal(results.display(i, 2), reference.display(i, 2), expression);
		}
	});
});

test('Wasm switches lazy dependencies, clears spills and changes shape without stale results', async () => {
	const sheet = createWorksheet([['1', '2', '4', '=IF(A1,B1,C1)', '=D1*2', '=SPLIT("甲,乙",",")'], ['', '', '', '', '', '=G1']]);
	sheet.namedRanges = [{ name: '价格', range: parseSheetRange('B1')! }];
	await exercise(sheet, async (send, results) => {
		await send(open(sheet));
		assert.equal(results.display(1, 5), '乙');
		assert.equal(results.columnCount, 7);
		const edit = (column: number, raw: string) => {
			sheet.rows[0][column] = raw;
			return send({ kind: 'edit', height: 2, width: sheet.rows[0].length, keys: [column], values: [raw] });
		};
		assert.deepEqual(values(await edit(0, '0')), new Map([[3, 4], [4, 8]]));
		assert.equal((await edit(1, '9')).byteLength, 16);
		assert.deepEqual(values(await edit(2, '7')), new Map([[3, 7], [4, 14]]));
		assert.equal(values(await edit(5, '=价格')).get(-7), undefined);
		assert.equal(results.columnCount, 6);
		assert.equal(results.display(1, 5), '0');
		assert.equal(results.display(0, 5), '9');
		sheet.rows[1].push('');
		await edit(6, '=F1&"€"');
		assert.equal(results.display(0, 6), '9€');
		await edit(1, '=F1');
		assert.equal(results.display(0, 6), '#CYCLE!');
		await edit(1, '3');
		assert.equal(results.display(0, 6), '3€');
	});
});

test('Wasm respects text formats, merge blockers and withdrawal on full rewrites', async () => {
	const sheet = createWorksheet([['001', '=A1&"⭐"', '=SPLIT("a,b",",")', '']]);
	sheet.numberFormats = { A1: { kind: 'text' } };
	sheet.merges = [parseSheetRange('C1:D1')!];
	await exercise(sheet, async (send, results) => {
		await send(open(sheet));
		assert.equal(results.display(0, 1), '001⭐');
		assert.equal(results.display(0, 2), '#SPILL!');
		const delta = await send({ kind: 'block', top: 0, left: 0, columns: 4, values: ['002', '=A1', 'plain', '=B1=2'] });
		assert.deepEqual(values(delta), new Map<number, Scalar | undefined>([[1, '002'], [2, undefined], [3, false]]));
		const update = await send({ kind: 'edit', height: 1, width: 4, keys: [0], values: ['002'] });
		assert.deepEqual(values(update), new Map<number, Scalar>([[1, 2], [3, true]]));
	});
});

test('Dense and sparse Wasm transfers preserve coordinates above 32 bits', async () => {
	const sheet = createWorksheet(Array.from({ length: 4097 }, (_, i) => [String(i), '=A' + (i + 1) + '*2']));
	await exercise(sheet, async (send, results) => {
		assert.equal((await send(open(sheet))).byteLength, 24 + 8 * sheet.rows.length);
		const update = await send({ kind: 'block', top: 0, left: 0, columns: 1, values: sheet.rows.map((_, i) => String(i + 1)) });
		assert.equal(update.byteLength, 24 + 8 * sheet.rows.length);
		assert.equal(results.display(4096, 1), '8194');
		const delta = await send({ kind: 'edit', height: 4097, width: 2, keys: [cellKey(4096, 0)], values: ['42'] });
		assert.deepEqual(values(delta), new Map([[cellKey(4096, 1), 84]]));
	});
});

test('Ordinary, text and invalid range arguments stay in Wasm', async () => {
	const Core = await loadCore();
	using core = new Core(calculationSignatures());
	const sheet = createWorksheet([
		['5', '=FACT(A1)', '=SLN(A2,100,10)', '=BETA.DIST(6,2,2,TRUE,2,10)'],
		['', '=FACT("5")', '=FACT(A1:A2)', '=CHAR(65)'],
		['', '=ROUND("bad",2)', '=ISODD(A1:A2)', '=IFERROR(SQRT(-1),7)'],
	]);
	core.begin(new Uint8Array(new SheetPackets().encode(open(sheet))));
	while (!core.step(1)) { /* Resume across batches. */ }
	const result = values(core.finish().buffer as ArrayBuffer);
	assert.equal(result.get(cellKey(0, 1)), 120);
	assert.equal(result.get(cellKey(0, 2)), -10);
	assert.equal(result.get(cellKey(0, 3)), 0.5);
	assert.equal(result.get(cellKey(1, 1)), 120);
	assert.equal(result.get(cellKey(1, 2)), '#VALUE!');
	assert.equal(result.get(cellKey(1, 3)), 'A');
	assert.equal(result.get(cellKey(2, 1)), '#VALUE!');
	assert.equal(result.get(cellKey(2, 2)), '#VALUE!');
	assert.equal(result.get(cellKey(2, 3)), 7);
});

test('Shared reductions preserve lost low digits across synchronous reads and worksheet edits', async () => {
	const rows = Array.from({ length: 1500 }, () => ['0', '', '']);
	rows[0] = ['1E16', '1', '=SUM(A1:A1500)'];
	rows[1] = ['1', '2', '=SUBTOTAL(9,A1:A1500)'];
	rows[2] = ['0', '3', '=SUM(A1:A1500)+SUM(B1:B3)'];
	rows[1499][0] = '-1E16';
	const sheet = createWorksheet(rows);
	await exercise(sheet, async (send, results) => {
		const check = (sum: number) => {
			const local = SheetCalculation.forSheet(sheet);
			for (const [i, expected] of [sum, sum, sum + 6].entries()) {
				assert.equal(local.display(i, 2), String(expected));
				assert.equal(results.display(i, 2), String(expected));
			}
		};
		await send(open(sheet));
		check(1);
		sheet.rows[1200][0] = '2';
		await send({ kind: 'edit', height: rows.length, width: 3, keys: [cellKey(1200, 0)], values: ['2'] });
		check(3);
	});
});

test('Equal dated cash flows retain separate dependencies when a payment or date changes', async () => {
	const sheet = createWorksheet([
		['-100', '45000', '-100', '45000', '=XIRR(A1:A2,B1:B2)', '=XIRR(C1:C2,D1:D2)'],
		['110', '45365', '110', '45365', '=XIRR(C1:C2,D1:D2,0.9)', '=XIRR(C1:C2,D1:D2,-0.1)'],
	]);
	await exercise(sheet, async (send, results) => {
		await send(open(sheet));
		const check = (row: number, column: number, expected: number) => {
			assert.ok(Math.abs(Number(results.display(row, column)) - expected) < 1e-12);
		};
		check(0, 4, 0.09999999403953552);
		check(0, 5, 0.09999999403953552);
		check(1, 4, 0.09999999739229679);
		assert.equal(results.display(1, 5), '#NUM!');
		await send({ kind: 'edit', height: 2, width: 6, keys: [cellKey(1, 2)], values: ['90'] });
		check(0, 4, 0.09999999403953552);
		check(0, 5, -0.10000000335276127);
		await send({ kind: 'edit', height: 2, width: 6, keys: [cellKey(1, 1)], values: ['44999'] });
		assert.equal(results.display(0, 4), '#NUM!');
		check(0, 5, -0.10000000335276127);
	});
});

test('Matrix spills preserve off-diagonal results, padding errors and intercepts', async () => {
	const sheet = createWorksheet([
		['1', '2', '=MMULT(A1:B2,A3:B4)', '', '=HSTACK(A1,B1:B3)', '', '=ISNA(E2)'],
		['2', '4', '', '', '', '', ''],
		['3', '8', '=LINEST(B1:B4,A1:A4)', '', '', '', ''],
		['4', '16', '=CHOOSECOLS(A1:B4,2,1)', '', '', '', ''],
	]);
	await exercise(sheet, async (send, results) => {
		await send(open(sheet));
		for (const engine of [SheetCalculation.forSheet(sheet), results]) {
			assert.equal(engine.display(0, 3), '40');
			assert.equal(engine.display(1, 3), '80');
			assert.equal(engine.display(1, 4), '#N/A');
			assert.equal(engine.display(0, 6), 'TRUE');
			assert.equal(engine.display(2, 5), '8');
			assert.ok(Math.abs(Number(engine.display(2, 3)) + 4) < 1e-12);
			assert.equal(engine.display(6, 3), '4');
		}
	});
});

test('Currency layouts and resized conditional ranges agree locally and after worker edits', async () => {
	const sheet = createWorksheet([['1', '3', '=SUMIF(A1:A2,">0",B1)'], ['2', '5', '=DOLLAR(-1234.567)']]);
	const local = SheetCalculation.forSheet(sheet, undefined, undefined, 'zh-CN');
	assert.equal(local.display(0, 2), '8');
	assert.equal(local.display(1, 2), '¥-1,234.57');
	await exercise(sheet, async (send, results) => {
		await send({ kind: 'open', rows: sheet.rows, names: undefined, merges: undefined, text: [], locale: 'zh-CN' });
		assert.equal(results.display(0, 2), '8');
		assert.equal(results.display(1, 2), '¥-1,234.57');
		await send({ kind: 'edit', height: 2, width: 3, keys: [cellKey(1, 1)], values: ['7'] });
		assert.equal(results.display(0, 2), '10');
	});
});

test('Date serials and decimal rounding have independent expectations in both engines', async () => {
	const cases: [string, string][] = [
		['DATE(108,1,2)', '39449'], ['DATE(1900,2,29)', '60'], ['DAY(59)', '28'], ['DAY(60)', '29'],
		['DAY(0)', '0'], ['EDATE(31,1)', '59'], ['EDATE(60,1)', '89'], ['DATE(1900,3,0)', '60'],
		['COUNT(NA())', '0'], ['COUNTA(1/0,"")', '2'], ['ISNUMBER(NA())', 'FALSE'], ['TYPE(NA())', '16'],
		['LOG(1,1)', '#DIV/0!'], ['PMT(-1,5,100)', '#NUM!'], ['COUPNUM(1,45365,2,0)', '#NUM!'],
		['COUPNUM(74,45365,2,0)', '248'], ['SUMIF(A1:A4,">0",A1)', '4'], ['SUM(1,TRUE,"2")', '4'],
		['DAY(61)', '1'], ['EOMONTH(32,0)', '59'], ['DATE(2100,2,29)=DATE(2100,3,1)', 'TRUE'],
		['TEXT(1.005,"0.00")', '1.01'], ['FIXED(1.005,2)', '1.01'], ['TEXT(-2.675,"0.00")', '-2.68'],
		['TEXT(0.6125,"h:mm AM/PM")', '2:42 PM'], ['TEXT(0.01005,"0.00%")', '1.01%'],
		['ROUND(1.005,2)', '1.01'], ['ROUND(1.0049999999999997,2)', '1'], ['FLOOR(0.3,0.1)', '0.3'],
		['MROUND(0.35,0.1)', '0.4'], ['DEC2HEX(-54)', 'FFFFFFFFCA'], ['COMBIN(1000,2)', '499500'],
		['NETWORKDAYS(45358,45351)', '-6'], ['WORKDAY.INTL(45351,1,"0000011")', '45352'],
		['IFERROR(AVERAGEIF(A1:A3,">5"),"none")', 'none'], ['IFERROR(STDEV.S(A1),42)', '42'],
		['CEILING(-2.5,-2)', '-4'], ['CEILING(-2.5,2)', '-2'], ['FLOOR(-2.5,-2)', '-2'],
		['FLOOR(2.5,-2)', '#NUM!'], ['FLOOR.MATH(2.5,-2)', '2'], ['CEILING.MATH(-2.5,2,1)', '-4'],
		['SUMPRODUCT(A1:A2,A1:B1)', '#VALUE!'],
	];
	const sheet = createWorksheet(cases.map(([expr]) => ['1', '=' + expr]));
	await exercise(sheet, async (send, results) => {
		await send(open(sheet));
		const local = SheetCalculation.forSheet(sheet);
		for (const [i, [expr, expected]] of cases.entries()) {
			assert.equal(local.display(i, 1), expected, expr);
			assert.equal(results.display(i, 1), expected, expr);
		}
	});
});

test('Native normal distribution errors and argument coercion survive input changes', async () => {
	const sheet = createWorksheet([['1', '=NORMDIST(0,0,A1,TRUE)', '=IFERROR(NORM.DIST(0,0,A1,FALSE),-1)']]);
	await exercise(sheet, async (send, results) => {
		await send(open(sheet));
		for (const [input, expected] of [['0', '#NUM!'], ['bad', '#VALUE!'], ['2', '0.5']]) {
			sheet.rows[0][0] = input;
			await send({ kind: 'edit', height: 1, width: 3, keys: [0], values: [input] });
			assert.equal(results.display(0, 1), expected);
			assert.equal(results.display(0, 2), SheetCalculation.forSheet(sheet).display(0, 2));
		}
	});
});

test('Compiled payment and normal formulas follow changing rates, text inputs and zero deviations', async () => {
	const sheet = createWorksheet(Array.from({ length: 512 }, (_, row) => [
		String(row + 1), '1', '=PMT(0.01,36,A' + (row + 1) + ')', '=PMT(B' + (row + 1) + '/100,36,A' + (row + 1) + ')',
		'=NORM.DIST(-10,0,B' + (row + 1) + ',TRUE)',
	]));
	await exercise(sheet, async (send, results) => {
		await send(open(sheet));
		const row = 500;
		const edit = async (column: number, raw: string) => {
			sheet.rows[row][column] = raw;
			return values(await send({ kind: 'edit', height: 512, width: 5, keys: [cellKey(row, column)], values: [raw] }));
		};
		assert.equal(results.display(row, 2), results.display(row, 3));
		assert.ok(Math.abs(Number(results.display(row, 4)) / 7.61985302416047e-24 - 1) < 2e-14);
		const delta = await edit(1, '0');
		assert.equal(delta.size, 2);
		assert.equal(delta.get(cellKey(row, 3)), -501 / 36);
		assert.equal(delta.get(cellKey(row, 4)), '#NUM!');
		assert.equal((await edit(0, 'bad')).size, 2);
		assert.equal(results.display(row, 2), '#VALUE!');
		assert.equal(results.display(row, 3), '#VALUE!');
		await edit(0, '1000');
		await edit(1, '1');
		assert.equal(results.display(row, 2), results.display(row, 3));
		assert.equal(results.display(row, 2), '-33.2143098128512');
	});
});

test('Large statistical ranges stay native and publish only changed results after edits', async () => {
	const count = 100_000;
	const rows = Array.from({ length: count }, (_, i) => [String(i + 1), '']);
	rows[0][1] = '=STDEV.S(A1:A100000)';
	rows[1][1] = '=VAR.P(A1:A100000)';
	rows[2][1] = '=CORREL(A1:A100000,A1:A100000)';
	rows[3][1] = '=CORREL(A1:A3*1E100,A1:A3*1E100)';
	const Core = await loadCore();
	using core = new Core(calculationSignatures());
	const packets = new SheetPackets();
	const apply = (update: SheetUpdate) => {
		core.begin(new Uint8Array(packets.encode(update)));
		while (!core.step(256)) { /* Complete every batch. */ }
		return values(core.finish().buffer as ArrayBuffer);
	};
	const initial = apply(open(createWorksheet(rows)));
	assert.equal(initial.get(cellKey(0, 1)), Math.sqrt(count * (count + 1) / 12));
	assert.equal(initial.get(cellKey(1, 1)), (count * count - 1) / 12);
	assert.equal(initial.get(cellKey(2, 1)), 1);
	assert.equal(initial.get(cellKey(3, 1)), 1);
	const edit = (value: string) => apply({ kind: 'edit', height: count, width: 2, keys: [cellKey(count - 1, 0)], values: [value] });
	assert.deepEqual([...edit('0').keys()], []);
	assert.equal(edit('1').size, 2);
});

test('Spills settle in row order after collisions and nested output changes', async () => {
	const sheet = createWorksheet([
		['=SPLIT(C2&"X"&D2,"X",FALSE,FALSE)', '', '=B1&"!"', '=D2&"!"'],
		['a,b', '=SPLIT(A2,",")', '', ''],
	]);
	await exercise(sheet, async (send, results) => {
		const verify = () => {
			const reference = SheetCalculation.forSheet(sheet);
			assert.equal(results.columnCount, reference.columnCount);
			for (let r = 0; r < results.rowCount; r++) {
				for (let c = 0; c < results.columnCount; c++) {
					assert.equal(results.display(r, c), reference.display(r, c), JSON.stringify([sheet.rows, r, c]));
				}
			}
		};
		await send(open(sheet));
		verify();
		for (const [column, value] of [[0, 'm,n,o,p'], [2, 'stop'], [2, ''], [0, 'z'], [1, ''], [1, '=SPLIT("1,2,3",",")']] as const) {
			sheet.rows[1][column] = value;
			await send({ kind: 'edit', height: 2, width: 4, keys: [cellKey(1, column)], values: [value] });
			verify();
		}
		sheet.rows = [['1', '', '=FILTER(A1:A2,A1:A2>0)'], ['-1', '=SPLIT("a,b",",")', '']];
		const fresh = new SheetResults(sheet);
		fresh.apply(await send(open(sheet)));
		assert.equal(fresh.display(1, 2), 'b');
		for (const [value, expected] of [['2', '2'], ['0', 'b']]) {
			sheet.rows[1][0] = value;
			fresh.apply(await send({ kind: 'edit', height: 2, width: 3, keys: [cellKey(1, 0)], values: [value] }));
			assert.equal(fresh.display(1, 2), expected);
		}
	});
});

test('Dense edits preserve holes and propagate through overlapping range dependencies', async () => {
	const sheet = createWorksheet(Array.from({ length: 256 }, (_, i) => ['1', '=A' + (i + 1) + '*2', '=SUM(B1:B999999)', '']));
	sheet.rows[0][3] = '=SUM(A80:A120)';
	sheet.rows[1][3] = '=C1+C256';
	await exercise(sheet, async (send, results) => {
		await send(open(sheet));
		const keys = sheet.rows.flatMap((_, row) => row < 79 || row >= 120 ? [cellKey(row, 0)] : []);
		const delta = await send({ kind: 'edit', height: 256, width: 4, keys, values: keys.map(() => '3') });
		assert.equal(values(delta).size, 215 + 256 + 1);
		assert.equal(results.display(0, 3), '41');
		assert.equal(results.display(1, 3), String(4 * (215 * 3 + 41)));
	});
});

test('The 26 deterministic priority functions and common helpers run without host calls on open and edit', async () => {
	const expressions = [
		'SUM(A1:A3)', 'AVERAGE(A1:A3)', 'COUNT(A1:A3)', 'MIN(A1:A3)', 'MAX(A1:A3)', 'IF(A1,2,3)',
		'SUMIF(B1:B3,"east",A1:A3)', 'ROUND(A1/3,2)', 'XLOOKUP("WEST",B1:B3,A1:A3)', 'VLOOKUP(A1,A1:B3,2,FALSE)',
		'COUNTA(B1:B4)', 'COUNTIF(A1:A3,">2")', 'COUNTIFS(A1:A3,">=2",B1:B3,"east")',
		'SUMIFS(A1:A3,B1:B3,"east",A1:A3,">2")', 'IFERROR(1/0,"fallback")', 'INDEX(A1:B3,2,2)',
		'MATCH("east",B1:B3,0)', 'UNIQUE(A1:A3)', 'DATE(2024,2,29)', 'MONTH(45323)', 'YEAR(45323)',
		'TEXT(-1234.875,"$#,##0.00")', 'AND(A1>0,A3>0)', 'OR(A1>5,A3>5)', 'NOT(A1<3)', 'NPV(0.1,A1:A3)', 'TRUE()',
		'FALSE()', 'NA()', 'ISNUMBER(A1)', 'ISBLANK(B4)', 'ISTEXT(B1)', 'ISLOGICAL(TRUE)', 'COUNTBLANK(B1:B4)',
		'ROWS(A1:A3)', 'COLUMNS(A1:B3)', 'AVERAGEIF(B1:B3,"east",A1:A3)', 'AVERAGEIFS(A1:A3,B1:B3,"east")',
		'XMATCH("east",B1:B3,0,-1)', 'DAY(45323)', 'UPPER(B2)', 'LOWER("HELLO")', 'TRIM("  hello  world  ")',
		'LEN("📅")', 'LEFT(B1,2)', 'MID(B1,2,2)', 'RIGHT(B1,2)', 'ROUNDUP(A1/3,2)', 'ROUNDDOWN(A1/3,2)',
		'TRUNC(A1/3,2)', 'INT(A1/3)', 'SIGN(-A1)', 'PI()', 'POWER(A1,2)', 'MOD(A1,2)', 'PRODUCT(A1:A3)',
		'STDEV.S(A1:A3)', 'STDEV.P(A1:A3)', 'STDEV(A1:B3)', 'STDEVP(A1:A3)', 'VAR(A1:A3)', 'VARP(A1:A3)',
		'VAR.S(A1,A2,A3)', 'VAR.P(A1:B3)', 'CORREL(A1:A3,A1:A3*-1)', 'PEARSON(A1:A3,A1:A3)',
		'COVAR(A1:A3,A1:A3)', 'COVARIANCE.S(A1:A3,A1:A3)', 'COVARIANCE.P(A1:A3,A1:A3)',
		'PMT(0,A1,1000)', 'PMT(0.08/12,10,10000,,1)', 'PV(0,A1,-10)', 'FV(0,A1,-10)',
		'IPMT(0,1,A1,100)', 'PPMT(0,1,A1,100)', 'ISPMT(0.1,1,A1,10)', 'NPER(0,-10,A1)',
		'NORM.DIST(A1,A1,1,TRUE)', 'NORMDIST(0,0,1,FALSE)', 'NORM.S.DIST(0,TRUE)', 'NORMSDIST(0)',
		'STANDARDIZE(A1,1,2)', 'ERF(0,1)', 'ERF.PRECISE(1)', 'ERFC(1)', 'ERFC.PRECISE(1)',
		'LOG(100)', 'LOG10(100)', 'LN(1)', 'EXP(0)', 'COS(0)', 'TAN(0)', 'RADIANS(180)', 'DEGREES(PI())',
		'PMT("0",10,A1)', 'PMT("bad",1,A1)', 'PMT(0,A1:A2,1)', 'NORM.DIST(1,0,0,TRUE)',
	];
	const names = new Set(expressions.map(e => e.slice(0, e.indexOf('('))));
	const priority = functionGroups.flatMap(group => group.items).filter(({ priority }) => priority !== undefined && priority < 28);
	assert.deepEqual(priority.filter(f => !names.has(f.name)).map(f => f.name), ['TODAY', 'NOW']);
	const sheet = createWorksheet(expressions.map((expr, i) => [
		['2', '4', '6'][i] ?? '', ['east', 'west', 'east'][i] ?? '', '=' + expr,
	]));
	const Core = await loadCore();
	using core = new Core(calculationSignatures());
	const packets = new SheetPackets();
	const results = new SheetResults(sheet);
	const apply = (update: SheetUpdate) => {
		core.begin(new Uint8Array(packets.encode(update)));
		while (!core.step(8)) { /* Run every slice. */ }
		results.apply(core.finish().buffer as ArrayBuffer);
		const reference = SheetCalculation.forSheet(sheet);
		for (const [i, expression] of expressions.entries()) {
			assert.equal(results.display(i, 2), reference.display(i, 2), expression);
		}
	};
	apply(open(sheet));
	sheet.rows[0][0] = '12';
	apply({ kind: 'edit', height: sheet.rows.length, width: 3, keys: [0], values: ['12'] });
	// Switching from a priority formula to a factorial stays native.
	sheet.rows[0][2] = '=FACT(5)';
	apply({ kind: 'edit', height: sheet.rows.length, width: 3, keys: [2], values: [sheet.rows[0][2]] });
	assert.equal(results.display(0, 2), '120');
});

test('Wasm matches decimal boundaries, serial dates, criteria and lookup defaults', async () => {
	const expressions = [
		'ROUND(1.005,2)', 'ROUND(-1.255,2)', 'ROUND(2.5)', 'ROUND(-150,-2)', 'ROUNDDOWN(1.15,2)',
		'ROUNDUP(1.1,1)', 'ROUND(1E-7,2)', 'TEXT(1.125,"0.00")', 'TEXT(1.005,"0.00")', 'TEXT(0.125,"0%")',
		'TEXT(-12345.67,"$#,##0.00")', 'YEAR(0)', 'YEAR(2958465)', 'MONTH(59)', 'MONTH(60)', 'DAY(61)',
		'DATE(1900,2,29)', 'DATE(2024,13,0)', 'DATE(99,2,1)', 'DATE(2024,0,1)', 'YEAR("2024-02-01")',
		'IFERROR(YEAR(-1),1)', 'MATCH(3,A1:A3,1)', 'XMATCH(3,A1:A3,1)', 'XMATCH(3,A1:A3,-1)',
		'XLOOKUP("EAST",B1:B3,A1:A3,"missing",0,-1)', 'XLOOKUP("none",B1:B3,A1:A3,"missing")',
		'VLOOKUP(3,A1:B3,2)', 'IFNA(VLOOKUP(3,A1:B3,2,FALSE),0)', 'INDEX(A1:B3,4,3)',
		'COUNTIF(B1:B4,"<>")', 'COUNTIF(B1:B4,"=")', 'COUNTIF(B1:B4,"*")', 'COUNTIF(A1:A4,">="&A2)',
		'SUMIF(B1:B3,"east",A1:A3)', 'COUNTIFS(B1:B3,"east",A1:A3,">=3")', 'COUNTA(A1:A4,"",FALSE)',
		'AVERAGEIF(A1:A3,">10")', 'IFERROR(AND("abc"),"skip")', 'IFERROR(NOT("false"),"skip")',
		'ROUND(1,2,3)', 'INDEX()', 'XLOOKUP(2,A1:A3)', 'COUNTIF(A1:A3)', 'SUMIFS(A1:A3,B1:B3)',
	];
	const sheet = createWorksheet(expressions.map((expr, i) => [
		['2', '4', '6'][i] ?? '', ['east', 'west', 'east'][i] ?? '', '=' + expr,
	]));
	const reference = SheetCalculation.forSheet(sheet);
	await exercise(sheet, async (send, results) => {
		await send(open(sheet));
		for (const [i, expression] of expressions.entries()) {
			assert.equal(results.display(i, 2), reference.display(i, 2), expression);
		}
	});
});

test('Large ranges agree with foreground reads after indexed keys, amounts and predicates change', async () => {
	const expressions = [
		'XLOOKUP("EAST",地区,B1:B300)', 'XLOOKUP("east",地区,B1:B300,0,0,-1)',
		'MATCH("EAST",地区,0)', 'XMATCH("EAST",地区,0,-1)', 'VLOOKUP("east",A1:B300,2,FALSE)',
		'INDEX(A1:B300,299,2)', 'SUMIF(地区,"east",B1:B300)', 'AVERAGEIF(地区,"East",B1:B300)',
		'COUNTIFS(地区,"east",B1:B300,">4")', 'SUMIFS(B1:B300,B1:B300,">4",地区,"east")',
		'AVERAGEIFS(B1:B300,地区,"west",B1:B300,"<92")', 'SUMIF(地区,"*",B1:B300)',
		'XLOOKUP(19,B1:B300,地区,"missing")', 'XMATCH(19,B1:B300,0,-1)', 'MATCH(19,B1:B300,0)',
		'XLOOKUP(19.5,B1:B300,地区,"missing",1)', 'XLOOKUP("STRASSE",地区,B1:B300,0)',
		...['=', '<', '>', '<=', '>=', '<>'].map(op => 'COUNTIF(B1:B300,"' + op + '19")'),
	];
	const sheet = createWorksheet(Array.from({ length: 300 }, (_, i) => [
		['east', 'East', 'west', 'Straße'][i % 4], String(Math.floor(i / 3)), i < expressions.length ? '=' + expressions[i] : '',
	]));
	sheet.namedRanges = [{ name: '地区', range: parseSheetRange('A1:A300')! }];
	await exercise(sheet, async (send, results) => {
		const verify = () => {
			const reference = SheetCalculation.forSheet(sheet);
			for (const [i, expression] of expressions.entries()) {
				assert.equal(results.display(i, 2), reference.display(i, 2), expression);
			}
		};
		await send(open(sheet));
		verify();
		for (const [row, column, raw] of [[0, 0, 'west'], [299, 0, 'EAST'], [299, 1, '19'], [2, 1, '19'],
		[57, 1, '=B1+4'], [0, 1, '3'], [57, 1, '19'], [1, 0, '1'], [1, 0, 'East']] as const) {
			sheet.rows[row][column] = raw;
			await send({ kind: 'edit', height: 300, width: 3, keys: [cellKey(row, column)], values: [raw] });
			verify();
		}
	});
});

test('Cached ranges see new and withdrawn spill cells, cycles, and errors outside the match', async () => {
	const sheet = createWorksheet(Array.from({ length: 300 }, (_, i) => [
		'', '', String(i + 1), i === 0 ? '=COUNTIF(B1:B300,"target")' : i === 1 ? '=XLOOKUP(1,C1:C300,C1:C300)' : '',
	]));
	await exercise(sheet, async (send, results) => {
		await send(open(sheet));
		const edit = async (column: number, raw: string) => {
			sheet.rows[299][column] = raw;
			await send({ kind: 'edit', height: 300, width: 4, keys: [cellKey(299, column)], values: [raw] });
		};
		assert.equal(results.display(0, 3), '0');
		await edit(0, '=SPLIT("a,target",",")');
		assert.equal(results.display(0, 3), '1');
		await edit(0, '');
		assert.equal(results.display(0, 3), '0');
		await edit(2, '=1/0');
		assert.equal(results.display(1, 3), '#DIV/0!');
		await edit(2, '=D2');
		assert.equal(results.display(1, 3), '#CYCLE!');
		await edit(2, '300');
		assert.equal(results.display(1, 3), '1');
	});
});

test('Incremental numeric edits can refresh mounted labels while spill removal still requires layout', async () => {
	const sheet = createWorksheet(Array.from({ length: 1200 }, (_, i) => [String(i + 1), '=A' + (i + 1) + '*2']));
	await exercise(sheet, async (send, results) => {
		await send(open(sheet));
		const update = async (column: number, raw: string) => {
			sheet.rows[0][column] = raw;
			await send({ kind: 'edit', height: 1200, width: 2, keys: [cellKey(0, column)], values: [raw] });
		};
		await update(0, '10');
		assert.ok(results.numericRunOnly);
		assert.equal(results.display(0, 1), '20');
		await update(1, '="text"');
		assert.equal(results.numericRunOnly, false);
		await update(1, '=SPLIT("a,b",",")');
		assert.equal(results.display(0, 2), 'b');
		await update(1, '=A1*3');
		assert.equal(results.display(0, 2), '');
		assert.equal(results.numericRunOnly, false);
		await update(0, '11');
		assert.ok(results.numericRunOnly);
		assert.equal(results.display(0, 1), '33');
	});
});

test('A transferred numeric run survives sparse overrides, removals, replacement and changed row pitch', async () => {
	const sheet = createWorksheet(Array.from({ length: 300 }, (_, i) => [String(i + 1), '=A' + (i + 1) + '*2']));
	await exercise(sheet, async (send, results) => {
		const first = await send(open(sheet));
		assert.equal(new DataView(first).getUint32(4, true), 1);
		const edit = async (row: number, column: number, raw: string) => {
			sheet.rows[row][column] = raw;
			await send({ kind: 'edit', height: 300, width: sheet.rows[0].length, keys: [cellKey(row, column)], values: [raw] });
		};
		assert.equal(results.display(299, 1), '600');
		await edit(299, 1, '="end"');
		assert.equal(results.display(299, 1), 'end');
		await edit(299, 1, '');
		sheet.rows[299][1] = '=A300*2';
		assert.equal(results.display(299, 1), '…');
		await edit(299, 1, '=A300*2');
		await edit(0, 0, '42');
		assert.equal(results.display(0, 1), '84');
		const inputs = sheet.rows.map((row, i) => row[0] = String(i + 11));
		const replacement = await send({ kind: 'block', top: 0, left: 0, columns: 1, values: inputs });
		assert.equal(new DataView(replacement).getUint32(4, true), 1);
		assert.equal(results.display(0, 1), '22');
		assert.equal(results.display(299, 1), '620');
		for (const row of sheet.rows) row.push('', '');
		await edit(0, 3, '=A1');
		assert.equal(results.display(0, 3), '11');
		assert.equal(results.display(1, 1), '24');
		await edit(1, 0, '123');
		assert.equal(results.display(1, 1), '246');
		assert.equal(results.display(0, 3), '11');
	});
});

test('Packed columns shift references, ranges and context calls while preserving ordinary cells', async () => {
	const sheet = createWorksheet(Array.from({ length: 520 }, (_, i) => {
		const n = i + 1;
		return [
			i === 0 ? '4294967295' : String(n), String(n * 2), '=a' + n + '+B' + n,
			'=SUM(A' + n + ':B' + n + ')', '=ROW(C' + n + ')+COLUMN(C' + n + ')',
			'=ISFORMULA(C' + n + ')', '=LOG10(B' + n + ')', '=A1', '="A1"',
			'=A' + n + '&"A1"', '=B' + n + '+' + (i % 7), i % 2 ? '汉字' : '🚀',
			'=SUMIF(A' + n + ':A' + (n + 255) + ',A' + n + ',B' + n + ':B' + (n + 255) + ')',
		];
	}));
	const packet = new SheetPackets().encode(open(sheet));
	assert.equal(new DataView(packet).getUint32(4, true), 5);
	await exercise(sheet, async (send, results) => {
		await send(open(sheet));
		const verify = () => {
			const reference = SheetCalculation.forSheet(sheet);
			for (const r of [0, 1, 8, 9, 98, 99, 100, 255, 264, 519]) {
				for (let c = 2; c < sheet.rows[r].length; c++) {
					assert.equal(results.display(r, c), reference.display(r, c), sheet.rows[r][c]);
				}
			}
		};
		verify();
		sheet.rows[99][0] = '1.25';
		sheet.rows[99][2] = '7';
		await send({ kind: 'edit', height: 520, width: 13, keys: [cellKey(99, 0), cellKey(99, 2)], values: ['1.25', '7'] });
		verify();
	});
});

test('Ordered columns keep ordinary cells after late template and integer mismatches', async () => {
	const rows = Array.from({ length: 300 }, (_, i) => {
		const n = i + 1;
		return [String(n), String(2 * n), '=ROUND(A' + n + '/3,2)+ABS(A' + n + '*3)', '=LOG10(A' + n + ')', 'prefix文🚀', '=LEN(E' + n + ')'];
	});
	const sheet = createWorksheet(rows);
	const packets = new SheetPackets();
	const columns = (left: number, count: number): SheetUpdate => ({
		kind: 'columns', rows, left, columns: count, units: 0, // Underestimate to exercise growth.
	});
	const compare = (left: number, count: number, expected: number) => {
		const values = rows.flatMap(row => row.slice(left, left + count));
		const packet = packets.encode(columns(left, count));
		assert.equal(new DataView(packet).getUint32(4, true), expected);
		assert.deepEqual(packet, packets.encode({ kind: 'block', top: 0, left, columns: count, values }));
	};
	await exercise(sheet, async (send, results) => {
		await send(open(sheet));
		packets.encode(open(sheet));
		rows[299][0] = '4294967295';
		rows[299][1] = '4294967296';
		rows[299][2] = '=ROUND(A300/3,2)-ABS(A300*3)';
		rows[299][4] = 'prefix' + '文🚀'.repeat(300);
		compare(0, 6, 5);
		compare(1, 2, 2);
		await send(columns(0, 6));
		const reference = SheetCalculation.forSheet(sheet);
		for (let row = 0; row < rows.length; row++) {
			for (const col of [2, 3, 5]) assert.equal(results.display(row, col), reference.display(row, col));
		}
		rows[299][0] = '2';
		await send({ kind: 'edit', height: rows.length, width: 6, keys: [cellKey(299, 0)], values: ['2'] });
		assert.equal(results.display(299, 2), SheetCalculation.forSheet(sheet).display(299, 2));
	});
	for (const [i, value] of ['-0', '4294967296', '1e-3', '+4.3', ' 3 ', '.42', '0001'].entries()) rows[i][1] = value;
	compare(1, 1, 4);
	rows[299][1] = '0xff';
	compare(1, 1, 2);
	sheet.numberFormats = { B1: { kind: 'text' } };
	packets.encode(open(sheet));
	compare(0, 6, 2);
	assert.throws(() => packets.encode(columns(5, 2)), /Invalid sheet columns/);
});

test('Packed rewrites move reads, retire old formulas and clear spilled outputs', async () => {
	const sheet = createWorksheet(Array.from({ length: 256 }, (_, i) => [String(i), '2', '=A' + (i + 1), '']));
	await exercise(sheet, async (send, results) => {
		await send(open(sheet));
		const rewrite = (formula: (n: number) => string) => {
			sheet.rows.forEach((line, i) => line[2] = formula(i + 1));
			return send({ kind: 'block', top: 0, left: 0, columns: 4, values: sheet.rows.flat() });
		};
		const edit = (column: number, raw: string) => {
			sheet.rows[99][column] = raw;
			return send({ kind: 'edit', height: 256, width: 4, keys: [cellKey(99, column)], values: [raw] });
		};
		await rewrite(n => '=B' + n);
		assert.equal((await edit(0, '25')).byteLength, 16);
		assert.deepEqual(values(await edit(1, '33')), new Map([[cellKey(99, 2), 33]]));
		await rewrite(n => '=A' + n + ':B' + n);
		assert.equal(results.display(99, 3), '33');
		await rewrite(n => '=A' + n + '*3');
		assert.equal(results.display(99, 3), '');
		assert.equal(results.display(99, 2), '75');
		await rewrite(n => n === 100 ? '7' : '=A' + n);
		assert.equal((await edit(0, '48')).byteLength, 16);
		assert.equal(results.display(99, 2), '7');
	});
});

test('Packing refuses partial matches, ambiguous references, names and text overrides', () => {
	const sheet = createWorksheet(Array.from({ length: 256 }, (_, i) => ['1', '=A' + (i + 1)]));
	const kind = () => new DataView(new SheetPackets().encode(open(sheet))).getUint32(4, true);
	assert.equal(kind(), 5);
	sheet.namedRanges = [{ name: 'Price', range: parseSheetRange('A1')! }];
	assert.equal(kind(), 1);
	sheet.namedRanges = [];
	sheet.numberFormats = { B100: { kind: 'text' } };
	assert.equal(kind(), 1);
	sheet.numberFormats = {};
	sheet.rows[255][1] = '=B256';
	assert.equal(kind(), 1);
	for (const pattern of ['="A@"', '=A@+@', '=1E@', '=A@+税', '=A@&"x"', '=A0@', '=A@+B1']) {
		sheet.rows.forEach((line, i) => line[1] = pattern.replaceAll('@', String(i + 1)));
		assert.equal(kind(), 1, pattern);
	}
});

test('Shared numeric programs match ordinary evaluation through fallback, errors and dependency changes', async () => {
	const rows = Array.from({ length: 256 }, (_, i) => {
		const r = i + 1;
		return [
			['1.005', '-2.675', '0', '20.3', '0.00000001', 'x', '', '7'][i % 8], '3',
			'=ROUND(A' + r + '/B' + r + ',2)+ABS(A' + r + '*3)',
			'=ROUNDUP(A' + r + ',1)-ROUNDDOWN(A' + r + ',2)',
			'=ABS(A' + r + ')+SQRT(B' + r + ')+SIN(A' + r + ')',
			'=ROUND(A' + r + ',2)', '=IFERROR(C' + r + ',0)', '=ROUND(A' + r + ')',
			'=A' + r + '+J' + r, '=B' + r + '*2',
		];
	});
	const sheet = createWorksheet(rows);
	// Force ordinary cells for the reference worker while keeping all inputs identical.
	const reference = createWorksheet(rows);
	reference.namedRanges = [{ name: 'UnusedRange', range: parseSheetRange('A1')! }];
	const kind = (model: Worksheet) => new DataView(new SheetPackets().encode(open(model))).getUint32(4, true);
	assert.equal(kind(sheet), 5);
	assert.equal(kind(reference), 1);
	await exercise(sheet, async (send, results) => exercise(reference, async (ordinary, expected) => {
		const compare = () => {
			for (const [row, line] of rows.entries()) {
				for (let col = 2; col < line.length; col++) {
					assert.equal(results.display(row, col), expected.display(row, col), line[col]);
				}
			}
		};
		await send(open(sheet));
		await ordinary(open(reference));
		compare();
		for (const [column, raw] of [[1, '0'], [1, '-1'], [0, 'text'], [0, '=C1'], [0, '2.675'], [1, '9'], [9, '=A1*5'], [0, '1.005']] as const) {
			rows[0][column] = raw;
			const update: SheetUpdate = { kind: 'edit', height: 256, width: 10, keys: [cellKey(0, column)], values: [raw] };
			assert.deepEqual(values(await send(update)), values(await ordinary(update)), raw);
			compare();
		}
	}));
});

test('Dense fills and repeated pastes send bounded templates with local offsets and coalesce later edits', async () => {
	const rows = Array.from({ length: 310 }, (_, i) => [String(i + 1), i === 5 ? '=A6*2' : '', '=B' + (i + 1) + '+1']);
	const book = new WorkbookModel('fill', 'sheet', rows, undefined, () => { });
	const calculation = book.calculation;
	assert.ok(calculation.workerSafe);
	const encoder = new SheetPackets();
	const worker = new SheetWasmWorker(loadCore());
	let complete: () => void;
	let fail: () => void;
	let packet: ArrayBuffer;
	using owner = new SheetWorkerClient(calculation, book.sheet, {
		...Disposable.None, onDidFail: Event.None, ensureAvailable() { },
		proxy: {
			async $calculate(update: SheetUpdate) {
				packet = encoder.encode(update);
				return worker.$calculate(packet, update.kind === 'open' ? { names: update.names, merges: update.merges, locale: update.locale } : undefined);
			}
		},
	}, () => complete(), () => fail());
	const flush = async () => {
		await new Promise<void>((resolve, reject) => {
			complete = resolve;
			fail = () => reject(new Error('Worker failed'));
			owner.schedule();
		});
		const reference = SheetCalculation.forSheet(book.sheet);
		for (let row = 0; row < rows.length; row++) {
			for (let c = 1; c < rows[0].length; c++) assert.equal(calculation.display(row, c), reference.display(row, c), row + ',' + c);
		}
		return new DataView(packet).getUint32(4, true);
	};
	try {
		await flush();
		const range = { top: 5, bottom: 304, left: 1, right: 1 };
		book.setCells(5, 1, SheetBlock.fill(rows, range, { row: 5, column: 1 }, 'down'));
		assert.equal(await flush(), 6);
		assert.equal(packet!.byteLength, 36 + '=A6*2'.length);
		book.setCell(199, 0, '700');
		assert.equal(await flush(), 3);
		assert.equal(calculation.display(199, 2), '1401');
		const text = Array.from({ length: 300 }, (_, i) => '=A' + (i + 1) + '*3\t文' + i).join('\n');
		const paste = new SheetPaste();
		book.setCells(5, 1, paste.read(text)!);
		assert.equal(await flush(), 6);
		book.setCells(10, 3, paste.read(text)!);
		assert.equal(await flush(), 6);
		assert.equal(calculation.display(10, 3), '3');
		// A subsequent edit before submission must discard the prepared block.
		book.setCells(5, 1, SheetBlock.paste(text.replaceAll('*3', '*4'))!);
		book.setCell(304, 1, '=17');
		assert.equal(await flush(), 3);
		assert.equal(calculation.display(304, 1), '17');
		// Sparse differences in a large paste still send a sparse update.
		book.setCells(5, 1, SheetBlock.paste(text.replaceAll('*3', '*4'))!);
		assert.equal(await flush(), 3);
	} finally {
		worker.dispose();
	}
});

test('Regex spills, replacement captures and URL host checks agree after edits in both modes', async () => {
	const sheet = createWorksheet([
		['item-42', '=REGEXEXTRACT(A1:A2,"item-([0-9]+)")', '=REGEXREPLACE(A1,"item-([0-9]+)","$$$1/$&")', 'https://[::1]/', '=ISURL(D1)'],
		['item-7', '', '=REGEXMATCH(A2,"^item-\\d+$")', 'mailto:user@example.com', '=ISURL(D2)'],
	]);
	using local = SheetCalculation.forSheet(sheet);
	await exercise(sheet, async (send, worker) => {
		await send(open(sheet));
		for (const calc of [local, worker]) {
			assert.equal(calc.display(1, 1), '7');
			assert.equal(calc.display(0, 1), '42');
			assert.equal(calc.display(0, 2), '$42/item-42');
			assert.equal(calc.display(1, 2), 'TRUE');
			assert.equal(calc.display(0, 4), 'TRUE');
			assert.equal(calc.display(1, 4), 'FALSE');
		}
		sheet.rows[1][0] = 'missing';
		sheet.rows[0][3] = 'https://bad host/';
		local.invalidate([{ row: 1, column: 0 }, { row: 0, column: 3 }]);
		await send({ kind: 'edit', height: 2, width: 5, keys: [cellKey(1, 0), 3], values: ['missing', 'https://bad host/'] });
		for (const calc of [local, worker]) {
			assert.equal(calc.display(1, 1), '');
			assert.equal(calc.display(0, 1), '#N/A');
			assert.equal(calc.display(1, 2), 'FALSE');
			assert.equal(calc.display(0, 4), 'FALSE');
		}
	});
});

test('Complex TEXT, VALUE and calendar formulas agree before and after edits', async () => {
	const sheet = createWorksheet([
		['7', '=TEXT(A1,"000")', '=TEXT(A1,"0.00;[Red](0.00)")', '=VALUE("($1,234.50)")'],
		['=DATEVALUE("March 15, 2026")', '=TEXT(A2,"yyyy-mm-dd")', '=TIMEVALUE("6:00 PM")', '=VALUE("2 1/4")'],
		['=VALUE("1,2,3")', '=DATEVALUE("2026-02-29")', '=TEXT(60,"yyyy-mm-dd")', '=VALUE("2 1/0")'],
	]);
	const local = SheetCalculation.forSheet(sheet);
	await exercise(sheet, async (send, worker) => {
		await send(open(sheet));
		for (const calc of [local, worker]) {
			for (const [i, row] of [
				['7', '007', '7.00', '-1234.5'],
				['46096', '2026-03-15', '0.75', '2.25'],
				['#VALUE!', '#VALUE!', '1900-02-29', '#VALUE!'],
			].entries()) {
				for (const [j, expected] of row.entries()) assert.equal(calc.display(i, j), expected, sheet.rows[i][j]);
			}
		}
		sheet.rows[0][0] = '-8';
		local.invalidate([{ row: 0, column: 0 }]);
		await send({ kind: 'edit', height: 3, width: 4, keys: [0], values: ['-8'] });
		for (const calc of [local, worker]) {
			assert.equal(calc.display(0, 1), '-008');
			assert.equal(calc.display(0, 2), '(8.00)');
		}
	});
});
