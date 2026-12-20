import type { ISandboxGlobals } from '../../../base/parts/sandbox/electron-browser/sandboxTypes.js';
import { URI } from '../../../base/common/uri.js';
import type { ITextEditorSelection } from '../../editor/common/editor.js';
import { containsDragType, DataTransfers } from '../../../base/browser/dnd.js';
import { UriList } from '../../../base/common/dataTransfer.js';

export interface IResourceStat {
	readonly resource: URI;
	readonly isDirectory?: boolean;
	readonly selection?: ITextEditorSelection;
}

export const CodeDataTransfers = {
	EDITORS: 'CodeEditors',
	FILES: 'CodeFiles',
	SYMBOLS: 'application/vnd.code.symbols',
	MARKERS: 'application/vnd.code.diagnostics',
	NOTEBOOK_CELL_OUTPUT: 'notebook-cell-output',
	SCM_HISTORY_ITEM: 'scm-history-item',
	CHAT_REFERENCE: 'application/vnd.code.chat-reference',
} as const;

export interface IDraggedResourceEditorInput {
	readonly resource: URI;
	readonly instanceId?: string;
}

const editorFormats = [CodeDataTransfers.EDITORS, DataTransfers.RESOURCES, CodeDataTransfers.FILES, DataTransfers.INTERNAL_URI_LIST];

export function containsEditorsDropData(event: DragEvent): boolean {
	return editorFormats.some(format => containsDragType(event, format));
}

/** Read the most specific Workbench representation. Native files are owned by the drop target. */
export function extractEditorsDropData(transfer: DataTransfer): IDraggedResourceEditorInput[] {
	for (const format of editorFormats) {
		const data = transfer.getData(format);
		if (!data) continue;
		if (data.length > 32 * 1024 * 1024) throw new RangeError('Resource transfer too large');
		const entries: unknown = format === DataTransfers.INTERNAL_URI_LIST ? UriList.parse(data).filter(Boolean) : JSON.parse(data);
		if (!Array.isArray(entries) || entries.length > 1000) throw new TypeError('Invalid resource transfer');
		if (!entries.length) continue;
		return entries.map(entry => {
			if (format === CodeDataTransfers.EDITORS) {
				if (typeof entry?.resource !== 'string') throw new TypeError('Invalid editor resource');
				return { resource: URI.parse(entry.resource, true), instanceId: typeof entry.instanceId === 'string' ? entry.instanceId : undefined };
			}
			if (typeof entry !== 'string') throw new TypeError('Invalid resource');
			return { resource: format === CodeDataTransfers.FILES ? URI.file(entry) : URI.parse(entry, true) };
		});
	}
	return [];
}

/** A session drag lends an identity to this renderer without exposing its transcript. */
export class DraggedChatReferenceIdentifier {
	constructor(readonly resource: URI) { }
}

export function extractChatReferenceDropData(event: DragEvent): DraggedChatReferenceIdentifier | undefined {
	if (!containsDragType(event, CodeDataTransfers.CHAT_REFERENCE)) return undefined;
	return LocalSelectionTransfer.getInstance<DraggedChatReferenceIdentifier>().getData(DraggedChatReferenceIdentifier.prototype)?.[0];
}

/** Returns the desktop path associated with a browser File, when available. */
export function getPathForFile(file: File): string | undefined {
	const legacyPath = (file as File & { readonly path?: unknown; }).path;
	if (typeof legacyPath === 'string' && legacyPath.length > 0) return legacyPath;
	const globals = (globalThis as typeof globalThis & { readonly ash?: ISandboxGlobals; }).ash;
	if (!globals?.webUtils) return undefined;
	const path = globals.webUtils.getPathForFile(file);
	return path.length > 0 ? path : undefined;
}

/**
 * Holds one typed drag payload while it remains inside the current renderer.
 *
 * Browser DataTransfer is still populated for native compatibility. This
 * transfer preserves the in-memory identity required by same-renderer drops
 * without serializing product objects into a browser-visible format.
 */
export class LocalSelectionTransfer<T> {
	private static readonly instance = new LocalSelectionTransfer<unknown>();

	private data: readonly T[] | undefined;
	private token: object | undefined;

	private constructor() { }

	static getInstance<T>(): LocalSelectionTransfer<T> {
		return LocalSelectionTransfer.instance as LocalSelectionTransfer<T>;
	}

	hasData(token: object): boolean {
		return token === this.token;
	}

	getData(token: object): readonly T[] | undefined {
		return this.hasData(token) ? this.data : undefined;
	}

	setData(data: readonly T[], token: object): void {
		this.data = [...data];
		this.token = token;
	}

	clearData(token: object): void {
		if (!this.hasData(token)) return;
		this.data = undefined;
		this.token = undefined;
	}
}
