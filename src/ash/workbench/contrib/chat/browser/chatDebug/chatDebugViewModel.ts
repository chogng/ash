import type { ChatDebugFilterState } from './chatDebugFilters.js';
import { isRecord } from '../../../../../base/common/types.js';
import { isUUID } from '../../../../../base/common/uuid.js';
import { localize } from '../../../../../nls.js';
import type { ObjectTreeElement } from '../../../../../base/browser/ui/tree/objectTreeModel.js';
import { diagnosticPayload, performanceKey, type InvocationPerformance, type PerformanceDuration, type PerformanceUnknownReason, type AgentTrace, type AgentTraceEvent, type AgentTraceDiagnosticEvent, type AgentTraceNode, type AgentTracePayloadRef } from '../../common/chatDebugEvents.js';

/** Older desktop sessions stored the creation command as the root Thread ID. */
export function traceIdLabel(id: string): string {
	const prefix = 'thread:desktop-session-';
	if (!id.startsWith(prefix)) { return id; }
	const uuid = id.slice(prefix.length);
	return isUUID(uuid) ? uuid : id;
}

export interface ChatDebugRelation {
	readonly kind: string;
	readonly outgoing: boolean;
	readonly target: ChatDebugEntry;
}

export interface ChatDebugEntry {
	readonly id: string;
	readonly kind: 'thread' | 'turn' | 'event';
	readonly threadId: string;
	readonly turnId?: string;
	readonly label: string;
	readonly description?: string;
	readonly key?: string;
	readonly record?: AgentTraceEvent;
	readonly diagnostic?: AgentTraceDiagnosticEvent;
	readonly performance?: InvocationPerformance;
	readonly failed: boolean;
}

/** Derived navigation only; the editor owns raw captures and payloads. Immutable record
 * identities let repeated searches reuse their text without serializing full history. */
export class ChatDebugViewModel {
	readonly entries = new Map<string, ChatDebugEntry>();
	roots: readonly ObjectTreeElement<ChatDebugEntry>[] = [];
	readonly matched = new Set<string>();
	private readonly records = new WeakMap<object, ChatDebugEntry>();
	private readonly entriesByKey = new Map<string, ChatDebugEntry[]>();
	private readonly threadIdLabels = new Map<string, string>();
	private readonly searchText = new WeakMap<ChatDebugEntry, string>();
	private capture: AgentTrace | undefined;
	private readonly savedRelations = new Map<string, ChatDebugRelation[]>();
	eventCount = 0;
	shownCount = 0;

	update(trace: AgentTrace | undefined): boolean {
		if (trace === this.capture) { return false; }
		this.capture = trace;
		this.entries.clear();
		this.entriesByKey.clear();
		this.eventCount = 0;
		this.savedRelations.clear();
		const performance = new Map(trace?.performance?.calls.map(call => [performanceKey(call.threadId, call.eventId), call]));
		const threads = new Map<string, { element: ChatDebugEntry; children: ObjectTreeElement<ChatDebugEntry>[]; collapsed: boolean; }>();
		for (const thread of trace?.threads ?? []) {
			const created = thread.events.find(record => record.event.type === 'threadCreated')?.event;
			const entry: ChatDebugEntry = { id: JSON.stringify(['thread', thread.threadId]), kind: 'thread', threadId: thread.threadId, label: typeof created?.title === 'string' ? created.title : localize('chatDebug.threadShort', 'Thread'), description: localize('chatDebug.threadShort', 'Thread'), failed: false };
			threads.set(thread.threadId, { element: entry, children: [], collapsed: false });
		}
		// Diagnostics may refer to a Thread whose durable page is still being read.
		for (const record of trace?.diagnostics?.events ?? []) {
			if (!threads.has(record.threadId)) {
				threads.set(record.threadId, { element: { id: JSON.stringify(['thread', record.threadId]), kind: 'thread', threadId: record.threadId, label: localize('chatDebug.threadShort', 'Thread'), failed: false }, children: [], collapsed: false });
			}
		}
		// An imported capture can already contain a Thread with the bare UUID.
		this.threadIdLabels.clear();
		for (const id of threads.keys()) {
			const label = traceIdLabel(id);
			if (!threads.has(label)) { this.threadIdLabels.set(id, label); }
		}
		const lastTurn = new Map<string, { collapsed: boolean; }>();
		const ordinals = new Map<string, number>();
		const turns = new Map<string, { element: ChatDebugEntry; children: ObjectTreeElement<ChatDebugEntry>[]; collapsed: boolean; }>();
		const add = (threadId: string, raw: AgentTraceEvent | AgentTraceDiagnosticEvent, diagnostic: boolean): void => {
			let entry = this.records.get(raw);
			const metrics = diagnostic ? undefined : performance.get(performanceKey(threadId, raw.eventId));
			if (!entry || entry.performance !== metrics) {
				const turnId = diagnostic ? (raw as AgentTraceDiagnosticEvent).turnId ?? undefined : typeof raw.event.turnId === 'string' ? raw.event.turnId : isRecord(raw.event.run) && typeof raw.event.run.turnId === 'string' ? raw.event.run.turnId : isRecord(raw.event.seed) && typeof raw.event.seed.parentTurnId === 'string' ? raw.event.seed.parentTurnId : undefined;
				const record: AgentTraceEvent = diagnostic ? { ...raw, event: { ...raw.event, threadId, turnId } } : raw as AgentTraceEvent;
				entry = { id: JSON.stringify([diagnostic ? 'diagnostic' : 'durable', threadId, raw.sequence]), kind: 'event', threadId, turnId, key: diagnostic ? `diagnostic:${raw.sequence}` : `${threadId}:${raw.sequence}`, record, diagnostic: diagnostic ? raw as AgentTraceDiagnosticEvent : undefined, performance: metrics, label: compactEventLabel(record, metrics), failed: eventIsError(record) };
				this.records.set(raw, entry);
			}
			this.entries.set(entry.id, entry);
			const keyed = this.entriesByKey.get(entry.key!) ?? [];
			keyed.push(entry);
			this.entriesByKey.set(entry.key!, keyed);
			this.eventCount++;
			const thread = threads.get(threadId)!;
			if (!entry.turnId) { thread.children.push({ element: entry }); return; }
			const id = JSON.stringify(['turn', threadId, entry.turnId]);
			let turn = turns.get(id);
			if (!turn) {
				const ordinal = (ordinals.get(threadId) ?? 0) + 1;
				ordinals.set(threadId, ordinal);
				const previous = lastTurn.get(threadId);
				if (previous) { previous.collapsed = true; }
				turn = { element: { id, kind: 'turn', threadId, turnId: entry.turnId, label: localize('chatDebug.turnOrdinal', 'Turn {0}', ordinal), failed: false }, children: [], collapsed: false };
				lastTurn.set(threadId, turn);
				turns.set(id, turn);
				thread.children.push(turn);
			}
			turn.children.push({ element: entry });
		};
		for (const thread of trace?.threads ?? []) { for (const record of thread.events) { add(thread.threadId, record, false); } }
		for (const record of trace?.diagnostics?.events ?? []) { add(record.threadId, record, true); }
		// An attempt's saved prefix places all its diagnostic phases between durable
		// records. Wall clocks and independent child sequence numbers cannot establish causality.
		const prefixes = new Map<string, number>();
		for (const record of trace?.diagnostics?.events ?? []) {
			if (record.event.type === 'modelAttemptStarted' && Number.isSafeInteger(record.event.sourceThreadSequence) && (record.event.sourceThreadSequence as number) >= 0) { prefixes.set(JSON.stringify([record.threadId, record.turnId, record.event.attemptId]), record.event.sourceThreadSequence as number); }
		}
		const position = (entry: ChatDebugEntry): number => entry.diagnostic ? (prefixes.get(JSON.stringify([entry.threadId, entry.turnId, entry.diagnostic.event.attemptId])) ?? Number.POSITIVE_INFINITY) : entry.record!.sequence;
		for (const turn of turns.values()) {
			turn.children.sort((a, b) => position(a.element) - position(b.element) || Number(!!a.element.diagnostic) - Number(!!b.element.diagnostic) || a.element.record!.sequence - b.element.record!.sequence);
		}
		for (const group of [...threads.values(), ...turns.values()]) { this.entries.set(group.element.id, group.element); }
		const roots = [...threads.values()];
		for (const thread of trace?.threads ?? []) {
			const origin = thread.events.find(record => record.event.type === 'threadCreated')?.event.origin;
			if (!isRecord(origin) || typeof origin.parentThreadId !== 'string' || origin.parentThreadId === thread.threadId) { continue; }
			const parent = threads.get(origin.parentThreadId);
			const child = threads.get(thread.threadId)!;
			// Broken imported ancestry cannot create recursive tree data.
			let cursor: string | undefined = origin.parentThreadId;
			const seen = new Set([thread.threadId]);
			while (cursor && !seen.has(cursor)) {
				seen.add(cursor);
				const ancestor = trace?.threads.find(thread => thread.threadId === cursor)?.events.find(record => record.event.type === 'threadCreated')?.event.origin;
				cursor = isRecord(ancestor) && typeof ancestor.parentThreadId === 'string' ? ancestor.parentThreadId : undefined;
			}
			if (parent && !cursor) { parent.children.push(child); roots.splice(roots.indexOf(child), 1); }
		}
		this.roots = roots;
		this.deriveRelations();
		return true;
	}

	threadIdLabel(id: string): string { return this.threadIdLabels.get(id) ?? id; }

	filter(state: ChatDebugFilterState): void {
		this.matched.clear();
		this.shownCount = 0;
		for (const entry of this.entries.values()) {
			if (!entry.record) { continue; }
			let text = this.searchText.get(entry);
			if (state.hasTextTerms && text === undefined) {
				text = `${entry.threadId} ${entry.turnId ?? ''} ${eventLabel(entry.record, entry.performance)} ${JSON.stringify(entry.record)}`.toLowerCase();
				this.searchText.set(entry, text);
			}
			if (state.matches(entry.record, entry.turnId, entry.failed, text ?? '', this.threadIdLabel(entry.threadId))) {
				this.matched.add(entry.id);
				this.shownCount++;
			}
		}
	}

	findEvent(threadId: string, turnId?: string, eventId?: string): ChatDebugEntry | undefined {
		return [...this.entries.values()].find(entry => entry.record && entry.threadId === threadId && (!turnId || entry.turnId === turnId) && (!eventId || entry.record.eventId === eventId));
	}

	graphTarget(node: AgentTraceNode): ChatDebugEntry | undefined {
		if (node.eventKey === null) { return this.entries.get(JSON.stringify(['thread', node.threadId])); }
		const candidates = this.entriesByKey.get(node.eventKey)?.filter(entry => entry.threadId === node.threadId && (node.turnId === null || entry.turnId === node.turnId)) ?? [];
		// Graph model attempts use the diagnostic namespace; a durable Thread named
		// "diagnostic" can otherwise share the exact external event key.
		return candidates.find(entry => node.kind === 'modelAttempt' ? !!entry.diagnostic : !entry.diagnostic);
	}

	public relations(entry: ChatDebugEntry): readonly ChatDebugRelation[] { return this.savedRelations.get(entry.id) ?? []; }

	private deriveRelations(): void {
		const records = [...this.entries.values()].filter(entry => entry.record);
		const calls = new Map<string, ChatDebugEntry[]>();
		const results = new Map<string, ChatDebugEntry[]>();
		const produced = new Map<string, ChatDebugEntry[]>();
		const received = new Map<string, ChatDebugEntry[]>();
		const joins = new Map<string, ChatDebugEntry[]>();
		const requests = new Map<string, ChatDebugEntry[]>();
		const invocations = new Map<string, ChatDebugEntry[]>();
		const attempts = new Map<string, ChatDebugEntry[]>();
		const receiptsByInvocation = new Map<string, ChatDebugEntry[]>();
		const receiptsByAttempt = new Map<string, ChatDebugEntry[]>();
		const key = (...parts: unknown[]): string => JSON.stringify(parts);
		const index = (map: Map<string, ChatDebugEntry[]>, identity: string, entry: ChatDebugEntry): void => { const values = map.get(identity) ?? []; values.push(entry); map.set(identity, values); };
		const unique = (values: ChatDebugEntry[] | undefined): ChatDebugEntry | undefined => values?.length === 1 ? values[0] : undefined;
		const link = (source: ChatDebugEntry | undefined, target: ChatDebugEntry | undefined, kind: string): void => {
			if (!source || !target || source === target) { return; }
			for (const [owner, other, outgoing] of [[source, target, true], [target, source, false]] as const) {
				const values = this.savedRelations.get(owner.id) ?? [];
				if (!values.some(value => value.target === other && value.kind === kind && value.outgoing === outgoing)) { values.push({ target: other, kind, outgoing }); this.savedRelations.set(owner.id, values); }
			}
		};
		for (const entry of records) {
			const event = entry.record!.event;
			if (!entry.diagnostic && event.type === 'modelInvocationRecorded' && isRecord(event.record) && typeof event.record.invocationId === 'string') { index(invocations, key(entry.threadId, entry.turnId, event.record.invocationId), entry); }
			if (entry.diagnostic && event.type === 'modelAttemptStarted' && typeof event.attemptId === 'string') { index(attempts, key(entry.threadId, entry.turnId, event.attemptId), entry); }
			if (entry.diagnostic && event.type === 'modelAttemptAccounted') {
				index(receiptsByInvocation, key(entry.threadId, entry.turnId, event.invocationId), entry);
				index(receiptsByAttempt, key(entry.threadId, entry.turnId, event.attemptId), entry);
			}
			const item = isRecord(event.item) ? event.item : undefined;
			if (event.type === 'itemCompleted' && typeof item?.toolCallId === 'string') {
				if (item.type === 'toolCall') { index(calls, key(entry.threadId, entry.turnId, item.toolCallId), entry); }
				if (item.type === 'toolResult') { index(results, key(entry.threadId, entry.turnId, item.toolCallId), entry); }
			}
			if (event.type === 'delegationRequested' && isRecord(event.seed) && typeof event.seed.delegationId === 'string') { index(requests, key(entry.threadId, event.seed.delegationId), entry); }
			if (isRecord(event.result)) {
				const result = event.result;
				if (typeof result.delegationId === 'string' && typeof result.childThreadId === 'string' && typeof result.digest === 'string') {
					const identity = key(result.delegationId, result.childThreadId, result.digest);
					if (event.type === 'delegationResultProduced' && entry.threadId === result.childThreadId) { index(produced, identity, entry); }
					if (event.type === 'delegationResultReceived') { index(received, identity, entry); }
				}
			}
			if (event.type === 'agentJoinRequested' && isRecord(event.join) && typeof event.join.joinId === 'string') { index(joins, key(entry.threadId, event.join.joinId), entry); }
		}
		for (const [identity, entries] of results) { link(unique(calls.get(identity)), unique(entries), 'result'); }
		for (const [identity, entries] of received) {
			const source = unique(produced.get(identity));
			const target = unique(entries);
			const origin = source && this.capture?.threads.find(thread => thread.threadId === source.threadId)?.events.find(record => record.event.type === 'threadCreated')?.event.origin;
			const result = target?.record?.event.result;
			if (isRecord(origin) && origin.type === 'agentSpawn' && origin.parentThreadId === target?.threadId && isRecord(result) && origin.delegationId === result.delegationId) { link(source, target, 'returnsResult'); }
		}
		for (const entry of records) {
			const event = entry.record!.event;
			if (entry.diagnostic && event.type === 'modelAttemptAccounted') {
				const target = unique(invocations.get(key(entry.threadId, entry.turnId, event.invocationId)));
				if (unique(receiptsByInvocation.get(key(entry.threadId, entry.turnId, event.invocationId))) === entry && unique(receiptsByAttempt.get(key(entry.threadId, entry.turnId, event.attemptId))) === entry && target?.record?.sequence === event.sourceThreadSequence) { link(entry, target, 'accountsFor'); link(unique(attempts.get(key(entry.threadId, entry.turnId, event.attemptId))), target, 'accountsFor'); }
			}
			if (event.type === 'delegationStarted' && typeof event.delegationId === 'string' && typeof event.childThreadId === 'string') {
				const child = this.entries.get(key('thread', event.childThreadId));
				const origin = this.capture?.threads.find(thread => thread.threadId === event.childThreadId)?.events.find(record => record.event.type === 'threadCreated')?.event.origin;
				if (isRecord(origin) && origin.type === 'agentSpawn' && origin.parentThreadId === entry.threadId && origin.delegationId === event.delegationId) { link(entry, child, 'delegates'); link(unique(requests.get(key(entry.threadId, event.delegationId))), entry, 'startsDelegation'); }
			}
			if (event.type === 'agentJoinSatisfied' && typeof event.joinId === 'string' && Array.isArray(event.satisfiedBy)) {
				const requested = unique(joins.get(key(entry.threadId, event.joinId)));
				if (requested && isRecord(requested.record?.event.join)) {
					const expected = requested.record.event.join.delegations;
					link(requested, entry, 'satisfiesJoin');
					for (const delegationId of event.satisfiedBy) {
						if (typeof delegationId !== 'string' || !Array.isArray(expected) || !expected.includes(delegationId)) { continue; }
						const candidates = [...received.values()].flat().filter(candidate => candidate.threadId === entry.threadId && isRecord(candidate.record?.event.result) && candidate.record.event.result.delegationId === delegationId);
						link(unique(candidates), entry, 'satisfiesJoin');
					}
				}
			}
			const diagnostic = entry.diagnostic;
			const payload = diagnostic && diagnosticPayload(diagnostic);
			const body = payload && this.capture?.diagnostics?.payloads?.[payload.payloadId];
			if (diagnostic?.event.type === 'modelAttemptStarted' && payload?.kind === 'coreRequest' && isRecord(body) && Array.isArray(body.input) && typeof diagnostic.event.sourceThreadSequence === 'number') {
				for (const input of body.input) {
					if (!isRecord(input) || input.type !== 'toolResult' || typeof input.callId !== 'string') { continue; }
					const result = unique(results.get(key(entry.threadId, entry.turnId, input.callId)));
					if (result && result.record!.sequence <= diagnostic.event.sourceThreadSequence) { link(result, entry, 'modelInput'); }
				}
			}
		}
	}

	payload(entry: ChatDebugEntry, output: boolean): { ref?: AgentTracePayloadRef; record?: AgentTraceDiagnosticEvent; } {
		const run = entry.record?.event.run;
		const runId = isRecord(run) ? run.runId : entry.diagnostic?.event.type === 'hookRunRecorded' ? entry.diagnostic.event.runId : undefined;
		if (typeof runId === 'string') {
			const record = this.capture?.diagnostics?.events.find(record => record.threadId === entry.threadId && (record.turnId ?? undefined) === entry.turnId && record.event.type === 'hookRunRecorded' && record.event.runId === runId);
			return { ref: record && diagnosticPayload(record), record };
		}
		const selected = entry.diagnostic;
		if (!selected) { return {}; }
		const candidates = this.capture?.diagnostics?.events.filter(record => record.threadId === selected.threadId && record.turnId === selected.turnId && record.event.attemptId === selected.event.attemptId) ?? [];
		const own = diagnosticPayload(selected);
		if (own && (output ? ['modelResponse', 'partialOutput'].includes(own.kind) : ['coreRequest', 'materializedRequest'].includes(own.kind))) { return { ref: own, record: selected }; }
		const record = candidates.find(record => {
			const ref = diagnosticPayload(record);
			return ref && (output ? ['modelResponse', 'partialOutput'].includes(ref.kind) : ['coreRequest', 'materializedRequest'].includes(ref.kind));
		});
		return { ref: record && diagnosticPayload(record), record };
	}
}

function compactEventLabel(record: AgentTraceEvent, performance?: InvocationPerformance): string {
	const full = eventLabel(record, performance);
	const label = full.slice(full.indexOf(' · ') + 3, full.lastIndexOf(' · ' + new Date(record.recordedAt).toISOString()));
	if (record.event.type.startsWith('modelAttempt') || record.event.type === 'modelRequestPrepared' || (isRecord(record.event.item) && record.event.item.type === 'toolResult')) { return label.split(' · ')[0]; }
	return label;
}

function eventIsError(record: AgentTraceEvent): boolean {
	const event = record.event;
	if (event.type === 'hookRunUpdated' && isRecord(event.run) && isRecord(event.run.status)) { return event.run.status.type === 'denied' || event.run.status.type === 'failed'; }
	return event.type === 'modelAttemptFailed' || event.type === 'modelAttemptAbandoned' || event.type === 'turnFailed' || (event.type === 'modelResponseEvaluated' && isRecord(event.decision) && event.decision.action === 'fail') || (event.type === 'turnInterrupted' && isRecord(event.error)) || (isRecord(event.item) && event.item.isError === true) || (isRecord(event.record) && event.record.outcome === 'failed');
}

export function eventLabel(record: AgentTraceEvent, performance?: InvocationPerformance): string {
	const event = record.event;
	const item = isRecord(event.item) ? event.item : undefined;
	const invocation = isRecord(event.record) ? event.record : undefined;
	let detail: string;
	switch (item?.type ?? event.type) {
		case 'hookRunUpdated': {
			const run = isRecord(event.run) ? event.run : undefined;
			const status = isRecord(run?.status) ? run.status.type : undefined;
			detail = localize('chatDebug.hookRun', 'Hook · {0} · {1} · {2} ms', String(run?.event ?? ''), hookStatusLabel(status), String(run?.durationMs ?? 0));
			break;
		}
		case 'hookRunRecorded': detail = localize('chatDebug.hookEvidence', 'Hook execution evidence · {0}', String(event.runId)); break;
		case 'modelAttemptStarted': detail = localize('chatDebug.attemptStarted', 'Model attempt started · {0}', String(event.attemptId)); break;
		case 'modelRequestPrepared': detail = localize('chatDebug.requestPrepared', 'Model request prepared · {0}', String(event.attemptId)); break;
		case 'modelAttemptCompleted': detail = localize('chatDebug.attemptCompleted', 'Model attempt completed · {0}', String(event.attemptId)); break;
		case 'modelAttemptFailed': detail = localize('chatDebug.attemptFailed', 'Model attempt failed · {0}', String(event.error)); break;
		case 'modelAttemptCancelled': detail = localize('chatDebug.attemptCancelled', 'Model attempt cancelled · {0}', String(event.reason)); break;
		case 'modelAttemptAbandoned': detail = localize('chatDebug.attemptAbandoned', 'Model attempt abandoned'); break;
		case 'modelAttemptAccounted': detail = localize('chatDebug.attemptAccounted', 'Model attempt linked to accounting · {0}', String(event.invocationId)); break;
		case 'threadCreated': detail = localize('chatDebug.created', 'Thread created'); break;
		case 'turnAccepted': detail = localize('chatDebug.accepted', 'Turn accepted · instructions and model selection'); break;
		case 'turnStarted': detail = localize('chatDebug.started', 'Turn started'); break;
		case 'turnCompleted': detail = localize('chatDebug.completed', 'Turn completed'); break;
		case 'turnFailed': detail = localize('chatDebug.turnFailed', 'Turn failed'); break;
		case 'turnCancelling': detail = localize('chatDebug.cancelling', 'Cancelling Turn'); break;
		case 'turnInterrupted': detail = localize('chatDebug.interrupted', 'Turn interrupted'); break;
		case 'userMessage': detail = localize('chatDebug.input', 'User input · {0}', String(item?.text ?? '').slice(0, 100)); break;
		case 'agentMessage': detail = localize('chatDebug.phasedOutput', 'Agent output · {0} · {1}', phaseLabel(item?.phase), String(item?.text ?? '').slice(0, 100)); break;
		case 'modelResponseEvaluated': {
			const decision = isRecord(event.decision) ? event.decision : undefined;
			const phases = Array.isArray(decision?.messagePhases) ? decision.messagePhases.map(phaseLabel).join(', ') : phaseLabel(undefined);
			detail = localize('chatDebug.loopDecision', 'Loop · {0} · {1} · stop: {2} · phases: {3}', loopActionLabel(decision?.action), loopReasonLabel(decision?.reason), stopReasonLabel(decision?.stopReason), phases);
			break;
		}
		case 'delegationRequested': detail = localize('chatDebug.delegationRequested', 'Child task requested'); break;
		case 'delegationStarted': detail = localize('chatDebug.delegationStarted', 'Child task started'); break;
		case 'delegationResultProduced': detail = localize('chatDebug.resultProduced', 'Child result produced · {0}', isRecord(event.result) ? String(event.result.status) : ''); break;
		case 'delegationResultReceived': detail = localize('chatDebug.resultReceived', 'Child result received · {0}', isRecord(event.result) ? String(event.result.status) : ''); break;
		case 'agentJoinRequested': detail = localize('chatDebug.joinRequested', 'Waiting for child tasks'); break;
		case 'agentJoinSatisfied': detail = localize('chatDebug.joinSatisfied', 'Child task wait satisfied'); break;
		case 'toolCall': detail = localize('chatDebug.toolCall', 'Tool call · {0}', String(item?.name ?? '')); break;
		case 'toolResult': detail = item?.isError ? localize('chatDebug.toolFailed', 'Tool failed · {0}', String(item?.toolCallId ?? '')) : localize('chatDebug.toolResult', 'Tool result · {0}', String(item?.toolCallId ?? '')); break;
		case 'toolExecutionStarted': detail = localize('chatDebug.toolStarted', 'Tool execution started'); break;
		case 'contextCheckpointCommitted': detail = localize('chatDebug.compacted', 'Context checkpoint committed'); break;
		case 'contextOverflowRecoveryCommitted': detail = localize('chatDebug.recovery', 'Context overflow recovery'); break;
		case 'modelInvocationRecorded': {
			const model = isRecord(invocation?.requestedModel) ? invocation.requestedModel : undefined;
			const usage = isRecord(invocation?.usage) ? invocation.usage : undefined;
			detail = localize('chatDebug.modelCall', 'Model call · {0} · {1}', String(invocation?.resolvedModel ?? model?.model ?? ''), String(invocation?.outcome ?? ''));
			if (typeof usage?.inputTokens === 'number' && typeof usage.outputTokens === 'number') {
				detail += localize('chatDebug.tokens', ' · {0} input / {1} output tokens', usage.inputTokens, usage.outputTokens);
			}
			detail += ' · ' + invocationTimingLabel(performance);
			break;
		}
		default: detail = typeof item?.type === 'string' ? item.type : event.type;
	}
	return `${record.sequence} · ${detail} · ${new Date(record.recordedAt).toISOString()}`;
}

export function invocationTimingLabel(performance: InvocationPerformance | undefined): string {
	const unknown = (reason: PerformanceUnknownReason | undefined) => localize('chatDebug.performanceUnknown', 'unknown ({0})', performanceUnknownLabel(reason));
	const duration = (metric: PerformanceDuration | undefined): string => {
		if (!metric || metric.type === 'unknown') { return unknown(metric?.reason); }
		// Unit formatting only. All eligibility, intervals and rate rounding belong to rollout-trace.
		const tenths = (BigInt(metric.microseconds) + 50n) / 100n;
		return localize('chatDebug.metricMs', '{0} ms', `${tenths / 10n}.${tenths % 10n}`);
	};
	const rate = performance?.textTps;
	return localize('chatDebug.clientTiming', 'Client timing: first text {0} / generation {1} / total {2} · Text TPS (estimate): {3}', duration(performance?.firstText), duration(performance?.generation), duration(performance?.total), rate?.type === 'estimated' ? localize('chatDebug.metricTps', '{0} tok/s', rate.tokensPerSecond) : unknown(rate?.reason));
}

function performanceUnknownLabel(reason: PerformanceUnknownReason | undefined): string {
	switch (reason) {
		case undefined: return localize('chatDebug.performanceNotIncluded', 'performance not included in capture');
		case 'missingTiming': return localize('chatDebug.performanceMissingTiming', 'timing not recorded');
		case 'noTextDeltas': return localize('chatDebug.performanceNoText', 'no body text deltas');
		case 'inconsistentTiming': return localize('chatDebug.performanceInvalidTiming', 'inconsistent timing');
		case 'requestNotCompleted': return localize('chatDebug.performanceNotCompleted', 'request did not complete');
		case 'singleTextDelta': return localize('chatDebug.performanceSingleDelta', 'only one body text delta');
		case 'toolOutput': return localize('chatDebug.performanceToolOutput', 'output includes tool arguments');
		case 'missingUsage': return localize('chatDebug.performanceMissingUsage', 'usage not reported');
		case 'missingOutputTokens': return localize('chatDebug.performanceMissingOutput', 'output tokens not reported');
		case 'missingReasoningTokens': return localize('chatDebug.performanceMissingReasoning', 'reasoning tokens not reported');
		case 'inconsistentTokenUsage': return localize('chatDebug.performanceInvalidTokens', 'inconsistent token usage');
		case 'noTextOutputTokens': return localize('chatDebug.performanceNoTokens', 'no non-reasoning output tokens');
		case 'zeroGenerationDuration': return localize('chatDebug.performanceZeroDuration', 'zero generation duration');
	}
}

function phaseLabel(phase: unknown): string {
	switch (phase) {
		case 'commentary': return localize('chatDebug.phaseCommentary', 'Commentary');
		case 'partial_answer': return localize('chatDebug.phasePartialAnswer', 'Partial answer');
		case 'final_answer': return localize('chatDebug.phaseFinalAnswer', 'Final answer');
		case null: case undefined: return localize('chatDebug.phaseUnspecified', 'Unspecified');
		default: return typeof phase === 'string' ? phase : isRecord(phase) && typeof phase.other === 'string' ? phase.other : localize('chatDebug.phaseUnspecified', 'Unspecified');
	}
}

function loopActionLabel(action: unknown): string {
	switch (action) {
		case 'executeTools': return localize('chatDebug.loopExecuteTools', 'Execute tools');
		case 'continue': return localize('chatDebug.loopContinue', 'Continue generation');
		case 'complete': return localize('chatDebug.loopComplete', 'Complete Turn');
		case 'fail': return localize('chatDebug.loopFail', 'Fail Turn');
		case 'superseded': return localize('chatDebug.loopSuperseded', 'Superseded by new input');
		default: return String(action ?? '');
	}
}

function loopReasonLabel(reason: unknown): string {
	switch (reason) {
		case 'toolRequests': return localize('chatDebug.reasonToolRequests', 'Pending tool requests');
		case 'finalAnswer': return localize('chatDebug.reasonFinalAnswer', 'Final answer received');
		case 'compatibleCompletion': return localize('chatDebug.reasonCompatibleCompletion', 'Completed without a known phase');
		case 'nonterminalMessage': return localize('chatDebug.reasonNonterminalMessage', 'Nonterminal message received');
		case 'continuationLimit': return localize('chatDebug.reasonContinuationLimit', 'Continuation limit reached');
		case 'truncatedOutput': return localize('chatDebug.reasonTruncatedOutput', 'Output was truncated');
		case 'invalidToolRequest': return localize('chatDebug.reasonInvalidToolRequest', 'Invalid tool request');
		case 'unknownStopReason': return localize('chatDebug.reasonUnknownStopReason', 'Unknown stop reason');
		case 'refusal': return localize('chatDebug.reasonRefusal', 'Model refused the request');
		case 'newInput': return localize('chatDebug.reasonNewInput', 'New input arrived during generation');
		default: return String(reason ?? '');
	}
}

function stopReasonLabel(reason: unknown): string {
	const type = isRecord(reason) ? reason.type : reason;
	switch (type) {
		case 'completed': return localize('chatDebug.stopCompleted', 'Generation completed');
		case 'toolUse': return localize('chatDebug.stopToolUse', 'Tool use');
		case 'maxOutputTokens': return localize('chatDebug.stopMaxOutputTokens', 'Output token limit');
		case 'refusal': return localize('chatDebug.reasonRefusal', 'Model refused the request');
		case 'other': return isRecord(reason) ? String(reason.detail ?? type) : type;
		default: return String(type ?? '');
	}
}

export function recordingLabel(trace: AgentTrace): string {
	switch (trace.diagnostics?.recordingStatus) {
		case 'recording': return localize('chatDebug.recording', 'Local diagnostic evidence enabled.');
		case 'incomplete': return trace.diagnostics.pendingRecords === undefined ? localize('chatDebug.incomplete', 'Diagnostic evidence incomplete · {0} records omitted.', trace.diagnostics.droppedRecords) : localize('chatDebug.incompletePending', 'Diagnostic evidence incomplete · {0} records omitted · {1} records pending.', trace.diagnostics.droppedRecords, trace.diagnostics.pendingRecords);
		case 'unavailable': return localize('chatDebug.unavailable', 'Diagnostic storage unavailable; execution history remains readable.');
		case 'disabled': case undefined: return localize('chatDebug.disabled', 'This trace does not include model request or response bodies.');
	}
}
export function evidenceLabel(kind: string): string {
	switch (kind) {
		case 'hookExecution': return localize('chatDebug.hookExecution', 'Hook command and bounded process input/output');
		case 'coreRequest': return localize('chatDebug.coreRequest', 'Core semantic request · before attachment materialization');
		case 'materializedRequest': return localize('chatDebug.materializedRequest', 'Model service semantic request · after attachment materialization');
		case 'modelResponse': return localize('chatDebug.response', 'Model service response');
		case 'partialOutput': return localize('chatDebug.partialOutput', 'Partial output received before termination');
		default: return kind;
	}
}

export function hookStatusLabel(status: unknown): string {
	switch (status) {
		case 'running': return localize('chatDebug.hookRunning', 'Running');
		case 'continued': return localize('chatDebug.hookContinued', 'Continued');
		case 'denied': return localize('chatDebug.hookDenied', 'Blocked');
		case 'failed': return localize('chatDebug.hookFailed', 'Failed');
		case 'cancelled': return localize('chatDebug.hookCancelled', 'Cancelled');
		default: return String(status ?? '');
	}
}
export function relationLabel(kind: string): string {
	switch (kind) {
		case 'childThread': return localize('chatDebug.childThread', 'Child Thread');
		case 'owns': return localize('chatDebug.owns', 'Owner');
		case 'executes': return localize('chatDebug.executes', 'Execution');
		case 'nestedTool': return localize('chatDebug.nestedTool', 'Nested tool');
		case 'result': return localize('chatDebug.result', 'Tool result');
		case 'deliversMessage': return localize('chatDebug.deliversMessage', 'Message delivery');
		case 'delegates': return localize('chatDebug.delegates', 'Delegation');
		case 'invokes': return localize('chatDebug.invokes', 'Runtime call');
		case 'modelInput': return localize('chatDebug.modelInput', 'Result present in model input');
		case 'returnsResult': return localize('chatDebug.returnsResult', 'Child result returned');
		case 'startsDelegation': return localize('chatDebug.startsDelegation', 'Delegation started');
		case 'satisfiesJoin': return localize('chatDebug.satisfiesJoin', 'Join satisfied');
		case 'requestsTool': return localize('chatDebug.requestsTool', 'Model requested tool');
		case 'accountsFor': return localize('chatDebug.accountsFor', 'Committed model accounting');
		default: return kind;
	}
}
