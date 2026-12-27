import type { IOpenAgentsWindowOptions } from '../../../../platform/native/common/nativeHost.js';
import type { URI } from '../../../../base/common/uri.js';
import type { VSBuffer } from '../../../../base/common/buffer.js';
import type { ITerminalOutputSnapshot } from '../../../../platform/terminal/common/terminal.js';
import type { ThemeIcon } from '../../../../base/common/themables.js';
import type { IMarkdownString } from '../../../../base/common/htmlContent.js';
import { localize } from '../../../../nls.js';

export interface ResolvedChatContext {
	/** Local library selection. Consumed by the artifact turn before constructing model input. */
	readonly artifactAssetId?: string;
	readonly localAttachment?: { readonly uri: string; readonly kind: 'file' | 'directory'; };
	readonly sourceUrl?: string;
	readonly name: string;
	readonly content: string;
	/** The backend reads this conversation when it admits the Turn, including queued Turns. */
	readonly chatReference?: { readonly sessionId: string; readonly threadId: string; };
	/** UTF-16 offsets in the untrimmed submitted text, replacing the visible attachment label. */
	readonly reference?: { readonly start: number; readonly end: number; };
	/** Images and audio hold a URL; instructions hold an authorized backend path; tool selections hold a JSON array of disabled names. */
	readonly kind?: 'image' | 'audio' | 'instruction' | 'toolSelection';
}

export interface ChatContextAttachment {
	/** Source-owned context stays until its producer closes or the user removes it. */
	readonly lifetime?: 'submission' | 'source';
	readonly terminalSnapshot?: ITerminalOutputSnapshot;
	readonly id: string;
	readonly kind: string;
	/** The file itself is referenced. Older file attachments may carry a text snapshot at the same URI. */
	readonly fileReference?: true;
	/** Set by a native selection, never inferred from text, a URL or clipboard metadata. */
	readonly localAttachment?: true;
	/** Original source for opening an attachment. */
	readonly resource?: URI;
	readonly name: string;
	/** Provider presentation is optional; accepted content remains an immutable draft snapshot. */
	readonly iconPath?: ThemeIcon | URI | { light: URI; dark: URI; };
	readonly tooltip?: IMarkdownString;
	/** A source-owned action can retire independently of the saved attachment content. */
	readonly open?: () => Promise<void>;
	/** Position of the visible reference in the message; older saved drafts may omit it. */
	readonly reference?: { readonly start: number; readonly end: number; };
	resolve(): Promise<ResolvedChatContext>;
}

export interface IChatComposerDraft {
	readonly text: string;
	readonly contexts: readonly ChatContextAttachment[];
}

export const maxDisabledChatTools = 4096;

/** Reads the tool selection captured in a draft or a submitted context attachment. */
export function parseChatToolSelection(content: string): string[] {
	try {
		const disabled: unknown = JSON.parse(content);
		if (Array.isArray(disabled) && disabled.length <= maxDisabledChatTools
			&& disabled.every(name => typeof name === 'string' && name.trim()) && new Set(disabled).size === disabled.length) {
			return disabled;
		}
	} catch {
		// Invalid JSON and an invalid selection both require reconfiguring the tools.
	}
	throw new Error(localize('chat.tools.invalidSelection', 'The tool selection is invalid. Configure tools again.'));
}

/** Repeated inline occurrences have a unique suffix. The first component is the saved library ID. */
export function artifactAssetId(attachment: ChatContextAttachment): string | undefined {
	return attachment.kind === 'artifactAsset' ? attachment.id.split(':', 1)[0] : undefined;
}

/** Carry composer positions alongside the captured content without changing the shared snapshot. */
export async function resolveChatContextAttachment(attachment: ChatContextAttachment): Promise<ResolvedChatContext> {
	const assetId = artifactAssetId(attachment);
	if (assetId) return { name: attachment.name, content: '', artifactAssetId: assetId, reference: attachment.reference };
	const snapshot = await attachment.resolve();
	const sourceUrl = attachment.kind === 'transcriptContext' && attachment.resource?.scheme === 'https' ? attachment.resource.toString() : undefined;
	const localAttachment = attachment.localAttachment && attachment.resource?.scheme === 'file'
		&& (attachment.kind === 'directory' || attachment.kind === 'file' && attachment.fileReference)
		? { kind: attachment.kind, uri: attachment.resource.toString() } as const : undefined;
	return { ...snapshot, ...(localAttachment ? { localAttachment } : {}), ...(sourceUrl ? { sourceUrl } : {}), ...(attachment.reference ? { reference: attachment.reference } : {}) };
}

/** Audio captures use PCM WAV. Image bytes retain their declared encoding. */
export type ChatDraftMediaItem =
	| { readonly kind: 'image'; readonly name: string; readonly mimeType: 'image/png' | 'image/jpeg'; readonly bytes: Uint8Array; }
	| { readonly kind: 'audio'; readonly name: string; readonly bytes: Uint8Array; };

/** The composer checks the selected model before starting a capture and owns its cancellation. */
export interface ChatDraftMedia {
	readonly kinds: readonly ChatDraftMediaItem['kind'][];
	capture(signal: AbortSignal): Promise<readonly ChatDraftMediaItem[]>;
}

export type ChatImageCapture = (signal: AbortSignal) => Promise<VSBuffer | undefined>;

/** A Chat view that accepts context from another Workbench contribution. */
export interface IChatContextTarget {
	addContext(attachment: ChatContextAttachment): void;
	/** Appends to the currently visible composer synchronously, preserving its draft and attachments. */
	appendToDraft(text: string): void;
	/** Captures and previews an image through the active composer’s attachment lifecycle. */
	captureScreenshot(capture?: ChatImageCapture): Promise<void>;
	acceptInput(value?: string): Promise<void>;
}

/** Serializes attachments for drafts, clipboard and window handoff. */
export async function captureChatDraft(text: string, attachments: readonly ChatContextAttachment[]): Promise<NonNullable<IOpenAgentsWindowOptions['draft']>> {
	const contexts = await Promise.all(attachments.map(async attachment => {
		const resolved = attachment.fileReference ? undefined : await attachment.resolve();
		return {
			id: attachment.id,
			kind: attachment.kind,
			name: attachment.name,
			content: resolved?.content ?? '',
			...(attachment.localAttachment ? { localAttachment: true as const } : {}),
			...(attachment.fileReference ? { fileReference: true as const } : {}),
			...(resolved?.chatReference ? { chatReference: true as const } : {}),
			...(attachment.resource ? { resource: attachment.resource.toString() } : {}),
			...(attachment.terminalSnapshot ? { terminalSnapshot: attachment.terminalSnapshot } : {}),
			...(attachment.reference ? { reference: attachment.reference } : {}),
		};
	}));
	return { text, contexts };
}
