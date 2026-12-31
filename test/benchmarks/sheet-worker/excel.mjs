// Run from the repository root with a verified SSH alias for Windows Excel.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { build } from 'esbuild';
import { initSync, Worksheet } from '../../../.build/sheet-calc/web/ash_sheet_calc.js';
import { currencyLayout } from '../../../src/ash/sessions/contrib/sheets/common/sheetCurrency.ts';
import { examples, inputs } from '../../../src/ash/sessions/contrib/sheets/test/common/sheetFunctionCases.ts';

const dir = 'output/sheet-worker';
mkdirSync(dir, { recursive: true });
const bundle = await build({
	stdin: { contents: "export * from './sheetFunctionRuntime.ts'; export * from './sheetPacket.ts';", resolveDir: resolve('src/ash/sessions/contrib/sheets/common') },
	bundle: true, platform: 'node', format: 'esm', write: false,
	tsconfigRaw: { compilerOptions: { experimentalDecorators: true } },
});
const { SheetPackets, calculationSignatures } = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
initSync({ module: readFileSync('.build/sheet-calc/web/ash_sheet_calc_bg.wasm') });
const signatures = calculationSignatures();
const base = [...examples.map(([expr]) => expr), 'TODAY()', 'NOW()', 'RAND()', 'RANDBETWEEN(2,2)'];
assert.deepEqual(base.map(x => x.split('(')[0]).sort(), signatures.split('\n').map(x => x.split(',')[0]).sort());
const edges = [
	'XIRR(G1:G2-5,H1:H2)', 'XIRR(G1:G2-1,H1:H2)', 'XIRR(G1:G2-60,H1:H2)',
	'TAKE(A1:B4,-2)', 'DROP(A1:B4,-1)', 'CHOOSECOLS(A1:B4,2,1)', 'UNIQUE(C2:C5,FALSE,TRUE)',
	'XIRR(G1:G2,H1:H2,0)', 'XIRR(G1:G2,H1:H2,-0.1)', 'XIRR(G1:G2,H1:H2,0.9)', 'XIRR(G1:G2,H1:H2,0.15)',
	'XIRR(G1:G2-10,H1:H2)', 'XIRR(G1:G2-20,H1:H2)', 'XIRR(-G1:G2,H1:H2)', 'XIRR(G1:G2*1000,H1:H2)',
	'EDATE(31,1)', 'EDATE(60,1)', 'EOMONTH(32,0)', 'EOMONTH(60,0)', 'WEEKNUM(0,2)', 'DATE(1900,3,0)',
	'COUPNUM(1,45365,2,0)', 'COUPNUM(74,45365,2,0)', 'PRICE(1,45365,0.05,0.07,100,2)', 'SUM(1,TRUE,"2")',
	'XNPV(XIRR(G1:G2,H1:H2),G1:G2,H1:H2)', 'VAR.S(A1:B3,D1,TRUE,"9")', 'COUNT(NA(),TRUE,"3")', 'COUNTA(1/0,"")',
	'DOLLAR(-1234.567,2)', 'DOLLAR(1234.56,-2)',
	'RANDBETWEEN(3,2)', 'RAND()>=0', 'TODAY()=INT(NOW())', 'NOW()>=TODAY()', 'TEXT(1.005,"0.00")', 'TEXT(0.6125,"h:mm AM/PM")',
	'PMT(0,12,1200)', 'PMT(0,0,1)', 'NPV(0,A1:A4)', 'IRR(A1:A4)', 'NORM.DIST(0,0,0,TRUE)', 'NORM.S.INV(1)', 'NORM.S.INV(0)', 'NORM.S.DIST(-8,TRUE)',
	'DATE(1900,2,29)', 'DAY(60)', 'YEAR(0)', 'DATE(9999,12,31)', 'DATE(10000,1,1)', 'DATEVALUE("2023-02-29")', 'TIME(24,0,0)',
	'ROUND(-1.005,2)', 'ROUND(2.675,2)', 'SQRT(-1)', 'LN(0)', 'LOG(1,1)', 'POWER(0,0)', 'MOD(-3,2)', 'MOD(1,0)', 'SUM(A5:A6)', 'AVERAGE(A5:A6)',
	'LEFT("abc",0)', 'RIGHT("abc",-1)', 'MID("abc",0,1)', 'REPT("x",-1)', 'CHAR(0)', 'FIND("z","abc")', 'VALUE("12%")', 'IF(FALSE,1/0,1)', 'IFERROR(1/0,42)',
];
const boundary = new Set(edges);
for (const expr of [
	'BETA.INV(1,2,2)', 'PMT(-2,3,100)', 'PMT(-1,3,100,10)', 'PV(-1,0,100)', 'FV(-1,3,100)', 'RATE(-2,0,-100,110)', 'NPER(-2,-10,100)',
	'XNPV(-0.1,G1:G2,H1:H2)', 'COUPPCD(1,45365,2,0)', 'COUPDAYBS(1,45365,2,0)', 'WEEKNUM(1)', 'EDATE(0,1)', 'DATE(1900,1,0)',
	'CORREL(A6:A7,B6:B7)', 'COVARIANCE.S(A1:A1,B1:B1)', 'STDEV.S(1)', 'COUNT(1/0,3)', 'COUNTA(1/0,3)', 'SUMIF(A1:A4,">0",B1)',
	'TAKE(A1:A4,0)', 'ISBLANK(A1:A2)', 'TYPE(A1:A2)', 'COUNTBLANK(A6:A7)', 'COUNT(A6:A7)', 'ROWS(A1)', 'COLUMNS(A1)', 'DEGREES(0)', 'RADIANS(0)',
	'IFNA(NA(),1)', 'NA()=1', 'ISBLANK(NA())', 'LOG(0,1)', 'LOG(10,-2)', 'TRUE()=TRUE', 'FALSE()=FALSE',
]) boundary.add(expr);
for (const expr of base) {
	const first = /^([^(]+)\(("[^"]*"|[^,()"]+(?:\(\))?)([,)].*)$/u.exec(expr);
	if (!first || first[1] === 'LET') continue;
	const [, name, arg, rest] = first;
	const args = /^[A-H]\d+(?::[A-H]\d+)?$/u.test(arg) ? ['A6:A7', 'A1:A1'] :
		arg.startsWith('"') ? ['""', 'NA()'] : ['0', '-1', 'NA()'];
	for (const v of args) boundary.add(name + '(' + v + rest);
}
for (const expr of [
	'MONTH(0)', 'DAY(0)', 'LOG(2,1)', 'LOG(2,0)', 'LOG(-1,1)', 'COUNT(NA())', 'COUNTA(NA())',
	'COUNT(TRUE,"1","")', 'COUNTA("")', 'TYPE(1/0)', 'ISNUMBER(1/0)', 'LET(x,0,x)', 'PI()>3', 'NA()', 'TRUE()=1', 'FALSE()=0',
	'PMT(-1,5,100)', 'RATE(0,1,1)', 'PV(0,3,5)', 'FV(0,3,5)', 'IRR(G1:G2)', 'XIRR(G1:G2,H1:H2,0.2)',
	'XNPV(0,G1:G2,H1:H2)', 'NORM.S.INV(0.0000001)', 'T.DIST(1,0,TRUE)', 'STDEV.S(A1:A1)', 'VAR.P(A1:A1)',
	'IFERROR(NA(),0)', 'ERROR.TYPE(NA())', 'ISNA(NA())', 'ISERR(NA())', 'ISERROR(NA())', 'IFNA(NA(),0)',
]) boundary.add(expr);
const formulas = [...base, ...[...boundary].filter(x => !base.includes(x))];
const names = cases => new Set(cases.map(expr => expr.split('(')[0]));
assert.deepEqual(names(formulas.slice(base.length)), names(base));
const snapshot = dir + '/excel-reference.json';
const request = { inputs, formulas };
let excel;
if (process.argv.includes('--live')) {
	const script = readFileSync(new URL('excel.ps1', import.meta.url), 'utf8');
	const result = execFileSync('ssh', ['-F', '.build/windows-remote/ssh-config', 'ash-windows-dev', 'powershell.exe -NoProfile -NonInteractive -EncodedCommand ' + Buffer.from(script, 'utf16le').toString('base64')], {
		input: Buffer.from(JSON.stringify(request)).toString('base64') + '\n', encoding: 'utf8', timeout: 180000,
	});
	excel = JSON.parse(result);
	assert.equal(excel.values.length, formulas.length);
	writeFileSync(snapshot, JSON.stringify({ request, excel }, null, 2));
} else {
	const saved = JSON.parse(readFileSync(snapshot));
	assert.deepEqual(saved.request, request);
	excel = saved.excel;
}
const rows = Array.from({ length: formulas.length * 6 }, (_, i) => [...(inputs[i] ?? Array(8).fill('')), i % 6 ? '' : '=' + formulas[i / 6], '', '', '']);
const sheet = new Worksheet(signatures);
sheet.currency(currencyLayout(excel.locale));
sheet.begin(new Uint8Array(new SheetPackets().encode({ kind: 'open', rows, text: [] })));
while (!sheet.step(256)) { /* drain */ }
const localNow = (Date.now() - new Date().getTimezoneOffset() * 60000) / 86400000 + 25569;
const equal = (a, b) => typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) <= 1e-10 + 1e-9 * Math.abs(b) : a === b;
const cases = formulas.map((expr, i) => {
	const actual = sheet.value(i * 6, 8);
	const expected = excel.values[i];
	const range = /^RANDBETWEEN\((-?\d+),(\d+)\)$/u.exec(expr);
	const valid = (v, clock) => range && +range[1] <= +range[2] ? Number.isInteger(v) && v >= +range[1] && v <= +range[2] : expr === 'RAND()' ? v >= 0 && v < 1 : expr === 'NOW()' ? Math.abs(v - clock) < 0.01 : expr === 'TODAY()' ? v === Math.floor(clock) : undefined;
	const match = valid(actual, localNow) !== undefined ? valid(actual, localNow) && valid(expected, excel.now) : equal(actual, expected);
	const spill = excel.spills[i];
	const spillCells = Array.from({ length: 6 }, (_, row) => sheet.spilledColumns(i * 6 + row).length).reduce((a, b) => a + b, 0);
	if (spill) {
		const { width, values } = spill;
		const actual = values.map((_, j) => sheet.value(i * 6 + Math.floor(j / width), 8 + j % width));
		return { expr, width, expected: values, actual, spillCells, status: spillCells === values.length - 1 && values.every((v, j) => equal(actual[j], v)) ? 'pass' : 'diff' };
	}
	return { expr, expected, actual, spillCells, status: expected === '#NAME?' ? 'unknown' : expected === '@rejected' ? 'rejected' : match && !spillCells ? 'pass' : 'diff' };
});
sheet.free();
writeFileSync(dir + '/excel-comparison.json', JSON.stringify(cases, null, 2));
for (const group of [cases.slice(0, base.length), cases.slice(base.length)]) {
	console.log(Object.fromEntries(Object.entries(Object.groupBy(group, x => x.status)).map(([k, v]) => [k, v.length])));
	for (const c of group.filter(c => c.status !== 'pass')) console.log(c.expr, c.expected, c.actual, c.spillCells);
}
if (cases.some(c => c.status === 'diff')) process.exitCode = 1;
