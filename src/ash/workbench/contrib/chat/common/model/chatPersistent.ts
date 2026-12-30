import { findLast } from '../../../../../base/common/arraysFind.js';
import { isRecord } from '../../../../../base/common/types.js';
import type { ThreadItem, ThreadTranscriptEntry, Turn } from '../../../../services/chat/common/chatService.js';

type ToolCall = Extract<ThreadItem, { type: 'toolCall'; }>;

export type PersistentProgress =
	| { readonly kind: 'working'; }
	| { readonly kind: 'sleeping'; readonly wakeAt?: number; readonly status?: string; readonly summary?: string; };

export function isWaitControl(call: ToolCall): boolean {
	return (call.name === 'sleep' || call.name === 'curr_time' || call.name === 'update_up_next')
		&& !!call.binding?.sourceChain.some(source => source.type === 'extension' && source.id === call.name);
}

function waitArguments(call: ToolCall): Record<string, unknown> | undefined {
	try {
		const value: unknown = JSON.parse(call.argumentsJson);
		return isRecord(value) ? value : undefined;
	} catch {
		return undefined;
	}
}

/** Only a started built-in wait can change how the composer sends the next message. */
export function persistentProgress(turn: Turn | undefined, entries: readonly ThreadTranscriptEntry[]): PersistentProgress | undefined {
	if (turn?.reasoningEffort !== 'persistent' || turn.status === 'completed' || turn.status === 'failed' || turn.status === 'interrupted') return;
	const working = { kind: 'working' } as const;
	if (turn.status !== 'running' || turn.pendingInteraction || !turn.startedToolCallIds?.length) return working;

	const sleep = findLast(turn.items, (item): item is ToolCall => item.type === 'toolCall' && item.name === 'sleep'
		&& isWaitControl(item) && !!turn.startedToolCallIds?.includes(item.toolCallId));
	if (!sleep || turn.items.some(item => item.type === 'toolResult' && item.toolCallId === sleep.toolCallId)) return working;
	const duration = waitArguments(sleep)?.duration_ms;
	if (typeof duration !== 'number' || !Number.isSafeInteger(duration) || duration < 0 || duration > 43_200_000) return working;
	const entry = findLast(entries, item => item.type === 'item' && !item.transient && item.turnId === turn.turnId && item.item.itemId === sleep.itemId);
	const wakeAt = entry?.type === 'item' && entry.timestamp !== undefined ? entry.timestamp + duration : undefined;

	// Rejected updates leave the last successful status intact. A null status clears it.
	const accepted = new Set(turn.items.flatMap(item => item.type === 'toolResult' && !item.isError ? [item.toolCallId] : []));
	const update = findLast(turn.items, (item): item is ToolCall => item.type === 'toolCall' && item.name === 'update_up_next'
		&& isWaitControl(item) && accepted.has(item.toolCallId));
	const args = update && waitArguments(update);
	const status = typeof args?.status === 'string' ? args.status : undefined;
	const summary = args?.result_ready === true && typeof args.history_summary === 'string' ? args.history_summary : undefined;
	return { kind: 'sleeping', wakeAt, status, summary };
}
