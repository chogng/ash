export function formula(family, i, factor) {
	const ref = 'A' + (i + 1);
	const range = ref + ':A' + (i + 2);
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
