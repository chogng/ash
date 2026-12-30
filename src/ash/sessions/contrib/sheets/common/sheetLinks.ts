import { generateUuid, isUUID } from '../../../../base/common/uuid.js';
import { maxTableCells } from '../../../common/delimitedText.js';
import { isArtifactEmailLink, isArtifactWebLink } from '../../artifact/common/artifactWebLink.js';
import { fitsSheet, insertRangeLine, parseSheetRange, rangeLabel, deleteRangeLines, validSheetRange, type SheetRange } from './sheetRanges.js';
import type { CellAddress } from './sheetCells.js';
import type { NamedRange, Worksheet } from './worksheet.js';

export interface SheetLocation {
	readonly sheet: Worksheet;
	readonly range?: SheetRange;
	readonly named?: NamedRange;
}

const provisional = new WeakMap<Worksheet | NamedRange, string>();

/** Listing places or cancelling a picker must never dirty a workbook. */
function idOf(item: Worksheet | NamedRange): string {
	if (item.id) return item.id;
	let id = provisional.get(item);
	if (!id) provisional.set(item, id = generateUuid());
	return id;
}

export function sheetHref({ sheet, range, named }: SheetLocation): string {
	const suffix = named ? '~name-' + idOf(named) : range ? '~' + rangeLabel(range).replace(':', '-') : '';
	return '#sheet-' + idOf(sheet) + suffix;
}

function parseReference(href: string) {
	if (!href.startsWith('#sheet-')) return;
	const [id, address, extra] = href.slice(7).split('~');
	if (!isUUID(id) || extra !== undefined) return;
	if (address === undefined) return { id };
	if (address.startsWith('name-') && isUUID(address.slice(5))) return { id, nameId: address.slice(5) };
	const range = parseSheetRange(address.replace('-', ':'));
	if (range && rangeLabel(range).replace(':', '-') === address) return { id, range };
	return undefined;
}

export function validCellLink(value: unknown): value is string {
	return typeof value === 'string' && (isArtifactWebLink(value) || isArtifactEmailLink(value) || !!parseReference(value));
}

/** Older files allowed any URL parsed as HTTP, HTTPS or mailto. Keep blocked links removable
 * without allowing them through the stricter authoring, opening or publishing checks. */
export function readableCellLink(value: unknown): boolean {
	if (validCellLink(value)) return true;
	if (typeof value !== 'string') return false;
	try {
		const url = new URL(value);
		return url.protocol === 'http:' || url.protocol === 'https:' || url.protocol === 'mailto:' && !!url.pathname;
	} catch { return false; }
}

export function resolveSheetLocation(sheets: readonly Worksheet[], href: string): SheetLocation | undefined {
	const ref = parseReference(href);
	if (!ref) return;
	const sheet = sheets.find(item => (item.id ?? provisional.get(item)) === ref.id);
	if (!sheet || sheet.hidden) return;
	const named = ref.nameId && sheet.namedRanges?.find(item => (item.id ?? provisional.get(item)) === ref.nameId);
	if (ref.nameId && !named) return;
	const range = named ? named.range : ref.range;
	if (range && !fitsSheet(sheet, range.bottom, range.right)) return;
	return { sheet, range, named: named || undefined };
}

export function saveSheetLocation(target: SheetLocation): boolean {
	const { sheet, named } = target;
	const changed = !sheet.id || !!named && !named.id;
	sheet.id ??= idOf(sheet);
	if (named) named.id ??= idOf(named);
	return changed;
}

export function sheetLocationLabel({ sheet, range, named }: SheetLocation): string {
	return range ? sheet.name + '!' + (named?.name ?? rangeLabel(range)) : sheet.name;
}

export function splitAddress(value: string) {
	const separator = value.lastIndexOf('!');
	const sheet = value.slice(0, separator).trim().replace(/^'(.*)'$/u, (_, name: string) => name.replaceAll("''", "'"));
	return {
		sheet: separator < 0 ? undefined : sheet.toUpperCase(),
		address: value.slice(separator + 1).trim().toUpperCase(),
	};
}

/** The formula bar and link picker accept exactly the same cross-sheet references. */
export function lookupSheetAddress(sheets: readonly Worksheet[], current: Worksheet, value: string): SheetLocation | undefined {
	const target = splitAddress(value);
	const sheet = target.sheet === undefined ? current : sheets.find(item => item.name.toUpperCase() === target.sheet);
	if (!sheet || sheet.hidden) return;
	const range = parseSheetRange(target.address);
	if (range) return { sheet, range };
	const named = sheet.namedRanges?.find(entry => entry.name.toUpperCase() === target.address);
	return named && { sheet, named, range: named.range };
}

/** A copied sheet's own links must stay within the copy. Other sheets keep their identities. */
export function remapCopiedSheet(sheet: Worksheet): void {
	if (!sheet.id) return;
	const original = sheet.id;
	sheet.id = generateUuid();
	for (const [key, href] of Object.entries(sheet.links ?? {})) {
		if (parseReference(href)?.id === original) sheet.links![key] = href.replace(original, sheet.id);
	}
}

export interface SheetLineChange {
	readonly axis: keyof CellAddress;
	readonly index: number;
	/** Zero denotes an insertion. */
	readonly removed: number;
}

/** Source keys shift with cell contents. Adjust incoming address references across the entire book too. */
export function adjustSheetLinks(sheets: readonly Worksheet[], target: Worksheet, changes: readonly SheetLineChange[]): void {
	if (!target.id || !changes.length) return;
	for (const sheet of sheets) {
		if (!sheet.links) continue;
		for (const [key, href] of Object.entries(sheet.links)) {
			const ref = parseReference(href);
			if (ref?.id !== target.id || !ref.range) continue;
			let range: SheetRange | undefined = ref.range;
			for (const { axis, index, removed } of changes) {
				range = removed ? deleteRangeLines(range, axis, index, removed) : insertRangeLine(range, axis, index);
				if (!range) break;
			}
			if (range && validSheetRange(range, maxTableCells)) sheet.links[key] = sheetHref({ sheet: target, range });
			else delete sheet.links[key];
		}
		if (!Object.keys(sheet.links).length) delete sheet.links;
	}
}
