import { NodeColor } from './rbTreeBase.js';

export enum PieceBuffer {
	Original,
	Add,
}

export interface BufferPiece {
	readonly buffer: PieceBuffer;
	readonly startOffset: number;
	readonly length: number;
	/** Absolute offsets in the backing buffer. Split pieces share this immutable index. */
	readonly lineFeedOffsets: Uint32Array;
}

export class PieceNode {
	parent: PieceNode | undefined;
	left: PieceNode | undefined;
	right: PieceNode | undefined;
	color = NodeColor.Red;
	totalLength: number;
	totalLineFeeds: number;
	totalPieces: number;

	constructor(public piece: BufferPiece) {
		this.totalLength = piece.length;
		this.totalLineFeeds = piece.lineFeedOffsets.length;
		this.totalPieces = 1;
	}

	recompute(): void {
		this.totalLength = nodeLength(this.left) + this.piece.length + nodeLength(this.right);
		this.totalLineFeeds = nodeLineFeeds(this.left) + this.piece.lineFeedOffsets.length + nodeLineFeeds(this.right);
		this.totalPieces = nodePieces(this.left) + 1 + nodePieces(this.right);
	}
}

export function createPiece(buffer: PieceBuffer, startOffset: number, text: string): BufferPiece {
	const lineFeedOffsets: number[] = [];
	for (let index = text.indexOf('\n'); index !== -1; index = text.indexOf('\n', index + 1)) {
		lineFeedOffsets.push(startOffset + index);
	}
	return { buffer, startOffset, length: text.length, lineFeedOffsets: Uint32Array.from(lineFeedOffsets) };
}

export function slicePiece(piece: BufferPiece, startOffset: number, endOffset: number): BufferPiece {
	const firstLineFeed = lowerBound(piece.lineFeedOffsets, piece.startOffset + startOffset);
	const lastLineFeed = lowerBound(piece.lineFeedOffsets, piece.startOffset + endOffset);
	return {
		buffer: piece.buffer,
		startOffset: piece.startOffset + startOffset,
		length: endOffset - startOffset,
		lineFeedOffsets: piece.lineFeedOffsets.subarray(firstLineFeed, lastLineFeed),
	};
}

export function canCoalesce(left: BufferPiece, right: BufferPiece): boolean {
	return left.buffer === right.buffer && left.startOffset + left.length === right.startOffset;
}

export function coalescePieces(left: BufferPiece, right: BufferPiece): BufferPiece {
	const a = left.lineFeedOffsets, b = right.lineFeedOffsets;
	let lineFeedOffsets: Uint32Array;
	if (!a.length) lineFeedOffsets = b;
	else if (!b.length) lineFeedOffsets = a;
	else if (a.buffer === b.buffer && a.byteOffset + a.byteLength === b.byteOffset) {
		lineFeedOffsets = new Uint32Array(a.buffer, a.byteOffset, a.length + b.length);
	} else {
		lineFeedOffsets = new Uint32Array(a.length + b.length);
		lineFeedOffsets.set(a);
		lineFeedOffsets.set(b, a.length);
	}
	return {
		buffer: left.buffer,
		startOffset: left.startOffset,
		length: left.length + right.length,
		lineFeedOffsets,
	};
}

export function updateNodeAndAncestors(node: PieceNode): void {
	let current: PieceNode | undefined = node;
	while (current) {
		current.recompute();
		current = current.parent;
	}
}

export function nodeLength(node: PieceNode | undefined): number {
	return node?.totalLength ?? 0;
}

export function nodeLineFeeds(node: PieceNode | undefined): number {
	return node?.totalLineFeeds ?? 0;
}

export function nodePieces(node: PieceNode | undefined): number {
	return node?.totalPieces ?? 0;
}

export function lowerBound(values: Uint32Array, target: number): number {
	let low = 0;
	let high = values.length;
	while (low < high) {
		const middle = Math.floor((low + high) / 2);
		if (values[middle] < target) low = middle + 1;
		else high = middle;
	}
	return low;
}
