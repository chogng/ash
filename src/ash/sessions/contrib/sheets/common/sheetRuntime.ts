import { Worksheet } from '../../../../../../.build/sheet-calc/web/ash_sheet_calc_runtime.js';
import { calculationSignatures } from './sheetFunctionRuntime.js';
import { currencyLayout } from './sheetCurrency.js';
import type { SheetMetadata } from './sheetPacket.js';

const signatures = calculationSignatures();
let validator: Worksheet | undefined;

function configureWorksheet(core: Worksheet, { names, merges, locale }: SheetMetadata): Worksheet {
	if (locale) core.currency(currencyLayout(locale));
	for (const { name, range: r } of names ?? []) core.range(name, r.top, r.left, r.bottom, r.right);
	for (const r of merges ?? []) core.range('', r.top, r.left, r.bottom, r.right);
	return core;
}

export function workerWorksheet(Core: typeof Worksheet, metadata: SheetMetadata): Worksheet {
	return configureWorksheet(new Core(signatures), metadata);
}

export function localWorksheet(metadata: SheetMetadata, input?: (row: number, column: number, n: number) => number): Worksheet {
	return configureWorksheet(Worksheet.onDemand(signatures, input), metadata);
}

/** Validate imported expressions without executing any worksheet functions. */
export function supportsFormula(expression: string, names?: SheetMetadata['names']): boolean {
	if (!names?.length) {
		validator ??= new Worksheet(signatures);
		return validator.supports(expression);
	}
	using core = localWorksheet({ names, merges: undefined });
	return core.supports(expression);
}
