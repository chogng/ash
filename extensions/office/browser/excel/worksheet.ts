import type { ExcelWorksheet } from '../../common/excel.js';

/** The binary reader returns cloneable data. Install the calendar conversion on the host. */
export interface WorkbookSheet extends Omit<ExcelWorksheet, 'calendarSerial'> {
	readonly date1904: boolean;
}

export function worksheet({ date1904, cells, merges, omitted }: WorkbookSheet): ExcelWorksheet {
	return { cells, merges, omitted, calendarSerial: date1904 ? value => value + 1462 : undefined };
}

export function validSheetNames(names: readonly string[]): boolean {
	return names.length > 0 && !names.some(name => /[\[\]]/u.test(name)) && new Set(names).size === names.length;
}
