import { isRecord } from '../../../../base/common/types.js';
import { URI } from '../../../../base/common/uri.js';
import { parseEditorPartState, type IEditorPartUIState } from '../../../browser/parts/editor/editorPart.js';
import { partGridEdges, type IPartGridCellState } from '../../../common/partGrid.js';
import { ChatWindowLayoutMode, ChatWindowTerminalPosition } from '../common/chatWindowLayout.js';

type IStoredChatWindowPart = IPartGridCellState<IEditorPartUIState>;

export interface IStoredChatWindow {
	readonly chats: readonly string[];
	readonly active?: string;
	readonly bounds: unknown;
	readonly layout: ChatWindowLayoutMode;
	readonly inputOnly: boolean;
	readonly terminalPosition: ChatWindowTerminalPosition;
	readonly sizes?: { readonly main: number; readonly terminals: number; };
	readonly editors: IEditorPartUIState;
	readonly terminals: IEditorPartUIState;
	readonly createdParts: readonly IStoredChatWindowPart[];
}

export function readChatWindowState(raw: string | undefined): readonly IStoredChatWindow[] {
	if (!raw) return [];
	let value: unknown;
	try { value = JSON.parse(raw); } catch { return []; }
	if (!isRecord(value) || value.version !== 1 || !Array.isArray(value.windows)) return [];
	const windows: IStoredChatWindow[] = [];
	for (const entry of value.windows) {
		if (!isRecord(entry) || !Array.isArray(entry.chats) || !entry.chats.every(isChatUri)
			|| (entry.layout !== ChatWindowLayoutMode.Stacked && entry.layout !== ChatWindowLayoutMode.SideBySide)) continue;
		const active = entry.active;
		if (active !== undefined && typeof active !== 'string') continue;
		if (entry.chats.length ? active === undefined || !entry.chats.includes(active) : active !== undefined) continue;
		try {
			const sizes = isRecord(entry.sizes) && isSize(entry.sizes.main) && isSize(entry.sizes.terminals)
				? { main: entry.sizes.main, terminals: entry.sizes.terminals }
				: undefined;
			const editors = parseEditorPartState(entry.editors as IEditorPartUIState, 0);
			const terminals = parseEditorPartState(entry.terminals as IEditorPartUIState, 0);
			const createdParts = readCreatedParts(entry.createdParts);
			if (!entry.chats.length && ![editors, terminals, ...createdParts.map(part => part.editors)]
				.some(part => part.groups.some(group => group.editors.length))) continue;
			windows.push({
				chats: entry.chats, active, bounds: entry.bounds, layout: entry.layout, sizes,
				inputOnly: entry.inputOnly === true,
				terminalPosition: entry.terminalPosition === ChatWindowTerminalPosition.UnderChat || entry.terminalPosition === ChatWindowTerminalPosition.UnderEditor
					? entry.terminalPosition : ChatWindowTerminalPosition.FullWidth,
				editors, terminals, createdParts,
			});
		} catch { /* A malformed entry must not prevent the other windows from restoring. */ }
	}
	return windows;
}

function readCreatedParts(value: unknown): readonly IStoredChatWindowPart[] {
	if (!Array.isArray(value)) return [];
	const parts: IStoredChatWindowPart[] = [];
	const indices = new Map<number, number>();
	for (const [index, part] of value.entries()) {
		if (!isRecord(part) || !isSize(part.size)) continue;
		const edge = partGridEdges.find(candidate => candidate === part.edge);
		if (!edge) continue;
		try {
			const editors = parseEditorPartState(part.editors as IEditorPartUIState, 0);
			// Only already restored cells can be parents. Invalid or skipped parents fall back to a window edge.
			const reference = typeof part.reference === 'number' ? indices.get(part.reference) : undefined;
			indices.set(index, parts.length);
			parts.push({ edge, size: part.size, reference, editors });
		} catch { /* Skip this cell without discarding the remaining editors. */ }
	}
	return parts;
}

function isSize(value: unknown): value is number {
	return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function isChatUri(value: unknown): value is string {
	if (typeof value !== 'string') return false;
	try { return !!URI.parse(value, true).scheme; } catch { return false; }
}
