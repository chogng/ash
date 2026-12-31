export type WordImageSource = (bytes: Uint8Array, name: string) => Promise<string>;

/** UTF-16 offsets into one text snapshot, resolved by the caller before editing. */
export interface WordEdit {
	readonly start: number;
	readonly end: number;
	readonly text: string;
}

/** A temporary view over a Word file. The editor owns the working copy and undo history. */
export interface WordTextDocument {
	readonly text: string;
	readonly protectedDocument: boolean;
	apply(edits: readonly WordEdit[]): void;
	serialize(): Uint8Array;
}

/** An application-owned source stored alongside the interoperable Word body. */
export interface WordSourcePart {
	readonly name: string;
	readonly namespace: string;
}

export interface WordDocument<TContent> extends WordTextDocument {
	hasSource(part: WordSourcePart): boolean;
	readSource(part: WordSourcePart): { readonly text: string; readonly matchesBody: boolean; } | undefined;
	readContent(imageSource: WordImageSource): Promise<TContent>;
}

export interface WordPreview<THost> {
	render(host: THost): { pages: number; approximate: boolean; };
}
