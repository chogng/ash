export const patternFamilies = ['match', 'extract', 'replace', 'url', 'fixed', 'mask', 'currency', 'monthName', 'linear', 'mixed'];
export const migrationFamilies = ['ceiling', 'quotient', 'atan', 'convert', 'sumproduct', 'workingDays', 'textJoin', 'payment'];
export const scalarFamilies = ['mixed', 'payment', 'variablePayment', 'normal', 'normalCdf', 'student', 'exponential', 'effective', 'cumulative', 'depreciation'];

export function formula(family, i, factor) {
	const ref = 'A' + (i + 1);
	const range = ref + ':A' + (i + 2);
	if (family === 'match') return '=IF(REGEXMATCH("item-"&' + ref + ',"^item-[0-9]+$"),' + ref + '*' + factor + ',0)';
	if (family === 'extract') return '=VALUE(REGEXEXTRACT("item-"&' + ref + ',"item-([0-9]+)"))*' + factor;
	if (family === 'replace') return '=VALUE(REGEXREPLACE("item-"&' + ref + ',"^item-",""))*' + factor;
	if (family === 'url') return '=IF(ISURL("https://example.test/"&' + ref + '),' + ref + '*' + factor + ',0)';
	if (family === 'fixed') return '=VALUE(TEXT(' + ref + ',"0.00"))*' + factor;
	if (family === 'mask') return '=VALUE(TEXT(' + ref + ',"0.00;[Red](0.00)"))*' + factor;
	if (family === 'currency') return '=VALUE("$"&' + ref + ')*' + factor;
	if (family === 'monthName') return '=IF(DATEVALUE("March 15, 2026")=46096,' + ref + '*' + factor + ',0)';
	if (family === 'ceiling') return '=CEILING(' + ref + '*' + factor + '-0.1,1)';
	if (family === 'quotient') return '=QUOTIENT(' + ref + '*' + factor + ',1)';
	if (family === 'atan') return '=ATAN(' + ref + '/10000000)*' + factor;
	if (family === 'convert') return '=CONVERT(' + ref + ',"km","m")*' + factor;
	if (family === 'sumproduct') return '=SUMPRODUCT(' + ref + ',' + factor + ')';
	if (family === 'workingDays') return '=NETWORKDAYS(45000,45006)*' + ref + '*' + factor;
	if (family === 'textJoin') return '=VALUE(TEXTJOIN("",TRUE,' + ref + ',"0"))*' + factor;
	if (family === 'payment') return '=PMT(0.01,36,' + ref + '*' + factor + ')';
	if (family === 'variablePayment') return '=PMT(0.01+' + ref + '/1000000000,36,1000*' + factor + ')';
	if (family === 'normal') return '=NORM.DIST(' + ref + '/10000000,0,' + factor + ',FALSE)';
	if (family === 'normalCdf') return '=NORM.DIST(' + ref + '/10000000,0,' + factor + ',TRUE)';
	if (family === 'student') return '=T.DIST(1+' + ref + '/1000000,5,TRUE)*' + factor;
	if (family === 'exponential') return '=EXPON.DIST(' + ref + '/100000000,' + factor + ',TRUE)';
	if (family === 'effective') return '=EFFECT(0.01+' + ref + '/1000000000,12)*' + factor;
	if (family === 'cumulative') return '=CUMPRINC(0.01,36,' + ref + '*' + factor + ',1,12,0)';
	if (family === 'depreciation') return '=SLN(' + ref + '*' + factor + ',0,36)';
	if (family === 'mixedVaried') return formula('mixed', i, factor) + '+' + (i % 97);
	if (family === 'varied') return '=' + ref + '*' + factor + '+' + (i % 97);
	if (family === 'shifted') return '=A' + (i + 1 + factor % 2) + '*' + factor;
	if (family === 'mixed') return '=ROUND(' + ref + '/3,2)+ABS(' + ref + '*' + factor + ')';
	if (family === 'trig') return '=SQRT(' + ref + '+' + factor + ')+SIN(' + ref + ')';
	if (family === 'logic') return '=IF(AND(' + ref + '>0,NOT(' + ref + '=0)),' + ref + '*' + factor + ',0)';
	if (family === 'lookup') return '=XLOOKUP(' + ref + ',' + range + ',' + range + ')*' + factor;
	if (family === 'criteria') return '=SUMIF(' + range + ',' + ref + ')*' + factor;
	if (family === 'fanout' && i > 0) return '=' + ref + '+B1';
	return '=' + ref + '*' + factor;
}

// Old snapshots import coordinates from two modules that the harness no longer copies.
export function previousSheetImports(source) {
	return source.replaceAll('/sheetRanges.js', '/sheetCells.js')
		.replace(/import { cellAddress, cellKey(, SheetDependencies)? } from '([^']*\/)sheetDependencies\.js';/g, (_, deps, folder) =>
			"import { cellAddress, cellKey } from '" + folder + "sheetCells.js';" +
			(deps ? "import { SheetDependencies } from '" + folder + "sheetDependencies.js';" : ''));
}
