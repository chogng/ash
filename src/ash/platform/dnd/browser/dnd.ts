import type { ISandboxGlobals } from '../../../base/parts/sandbox/electron-browser/sandboxTypes.js';
import { URI } from '../../../base/common/uri.js';
import type { ITextEditorSelection, ITextResourceEditorInput } from '../../editor/common/editor.js';
import { containsDragType, DataTransfers } from '../../../base/browser/dnd.js';
import { distinct } from '../../../base/common/arrays.js';
import { parse } from '../../../base/common/marshalling.js';
import { extractSelection } from '../../opener/common/opener.js';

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

/** Workbench formats can overlap. Keep the editor selection when CodeFiles also lists its path. */
export function extractEditorsDropData(event: DragEvent): ITextResourceEditorInput[] {
	const transfer = event.dataTransfer;
	if (!transfer) return [];

	const editors: ITextResourceEditorInput[] = [];
	const rawEditors = transfer.getData(CodeDataTransfers.EDITORS);
	const rawResources = transfer.getData(DataTransfers.RESOURCES);
	try {
		if (rawEditors) {
			const inputs = parse(rawEditors) as ITextResourceEditorInput[];
			editors.push(...inputs.filter(input => URI.isUri(input?.resource)));
		} else if (rawResources) {
			const resources: string[] = JSON.parse(rawResources);
			editors.push(...resources.map(value => {
				const { uri, selection } = extractSelection(URI.parse(value, true));
				return { resource: uri, options: { selection } };
			}));
		}
	} catch {
		// Ignore invalid transfers. CodeFiles is independent of the editor data.
	}

	const rawFiles = transfer.getData(CodeDataTransfers.FILES);
	if (rawFiles) {
		try {
			const paths: string[] = JSON.parse(rawFiles);
			editors.push(...paths.map(path => ({ resource: URI.file(path) })));
		} catch {
			// Ignore invalid transfers.
		}
	}
	return distinct(editors, editor => editor.resource.toString());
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
