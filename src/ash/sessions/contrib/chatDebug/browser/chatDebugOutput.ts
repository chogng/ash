import { RunOnceScheduler } from '../../../../base/common/async.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { autorun, observableFromEvent } from '../../../../base/common/observable.js';
import { isRecord } from '../../../../base/common/types.js';
import { URI } from '../../../../base/common/uri.js';
import { Range } from '../../../../editor/common/core/range.js';
import { ILanguageFeaturesService } from '../../../../editor/common/services/languageFeatures.js';
import { localize } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { eventLabel } from '../../../../workbench/contrib/chat/browser/chatDebug/chatDebugViewModel.js';
import { createChatDebugResource, readChatDebugLocation } from '../../../../workbench/contrib/chat/browser/chatDebug/chatDebugEditorInput.js';
import { IOutputService, OUTPUT_VIEW_ID, type IOutputChannel, type IOutputEntryInput } from '../../../../workbench/services/output/common/output.js';
import { OpenChatDebugForSessionCommandId } from '../../../../workbench/contrib/chat/common/chatDebug.js';
import { IChatDebugService } from '../../../../workbench/contrib/chat/common/chatDebugService.js';
import type { AgentTraceDiagnosticEvent, AgentTraceEvent } from '../../../../workbench/contrib/chat/common/chatDebugEvents.js';
import { IViewsService } from '../../../../workbench/services/views/common/viewsService.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { getChatDebugSession, usesChatSelection } from './chatDebugSession.js';

/** A bounded text reader of saved execution facts. Clearing Output never rewinds its read cursors. */
export class ChatDebugOutput extends Disposable {
	private readonly channel: IOutputChannel;
	private readonly poll = this._register(new RunOnceScheduler(() => { void this.refresh(); }, 1000));
	private sessionId: string | undefined;
	private cursors: Readonly<Record<string, number>> = {};
	private diagnosticCursor = 0;
	private pending: object | undefined;
	private pendingRead: 'trace' | 'diagnostics' | undefined;
	private traceCaughtUp = false;
	private diagnosticsCaughtUp = false;
	private suppressTrace = false;
	private suppressDiagnostics = false;
	private failed = false;

	constructor(
		@ISessionsService sessions: ISessionsService,
		@IOutputService private readonly output: IOutputService,
		@IChatDebugService private readonly traces: IChatDebugService,
		@IViewsService private readonly views: IViewsService,
		@ILanguageFeaturesService languages: ILanguageFeaturesService,
		@IOpenerService openers: IOpenerService,
		@ICommandService commands: ICommandService,
		@IContextKeyService contexts: IContextKeyService,
	) {
		super();
		this.channel = this._register(output.createChannel({ id: 'agent', label: localize('agentOutput.channel', 'Agent'), kind: 'log', source: 'core' }));
		this.channel.appendLine({ text: localize('agentOutput.selectSession', 'Select an Agent session to show its output.') });
		this._register(this.channel.onDidChange(change => {
			if (change.kind !== 'clear') return;
			// Skip an unfinished history snapshot after clear while still advancing its cursors.
			this.suppressTrace ||= this.pendingRead === 'trace' || !this.traceCaughtUp;
			this.suppressDiagnostics ||= this.pendingRead === 'diagnostics' || !this.diagnosticsCaughtUp;
		}));
		const chat = observableFromEvent(this, contexts.onDidChangeContext, () => usesChatSelection(contexts));
		this._register(autorun(reader => {
			const selected = getChatDebugSession(sessions, chat.read(reader), reader);
			this.select(selected && { sessionId: selected.session.sessionId, title: selected.session.title.read(reader) });
		}));
		this._register(output.onDidChangeActiveChannel(() => this.updatePolling()));
		this._register(views.onDidChangeViewVisibility(event => { if (event.id === OUTPUT_VIEW_ID) this.updatePolling(); }));
		this._register(languages.linkProvider.register({ scheme: 'output' }, {
			provideLinks: (document, token) => {
				if (token.isCancellationRequested || document.uri?.toString() !== this.channel.uri.toString()) return { links: [] };
				return {
					links: document.createVersionedSnapshot().getText().split('\n').flatMap((line, index) => [...line.matchAll(/ash-agent-trace:\/[^\s]+/g)].flatMap(match => {
						try {
							const uri = URI.parse(match[0]);
							if (!readChatDebugLocation(uri)) return [];
							return [{ range: new Range(index + 1, match.index + 1, index + 1, match.index + match[0].length + 1), url: uri.toString(), tooltip: localize('chatDebug.openViewer', 'Open Agent Debug Logs') }];
						} catch { return []; }
					}))
				};
			},
		}));
		this._register(openers.registerOpener({
			open: async target => {
				const uri = typeof target === 'string' ? URI.parse(target) : target;
				if (uri.scheme !== 'ash-agent-trace') return false;
				const location = readChatDebugLocation(uri);
				if (!location) return false;
				await commands.executeCommand(OpenChatDebugForSessionCommandId, location);
				return true;
			}
		}));
	}

	private select(target: { readonly sessionId: string; readonly title: string; } | undefined): void {
		if (target?.sessionId === this.sessionId) return;
		this.poll.cancel();
		this.pending = undefined;
		this.sessionId = target?.sessionId;
		this.cursors = {};
		this.diagnosticCursor = 0;
		this.traceCaughtUp = this.diagnosticsCaughtUp = false;
		this.suppressTrace = this.suppressDiagnostics = false;
		this.pendingRead = undefined;
		this.failed = false;
		const header = target
			? localize('agentOutput.context', 'Session: {0} ({1})', target.title, target.sessionId) + '\n' + createChatDebugResource(target.sessionId).toString()
			: localize('agentOutput.selectSession', 'Select an Agent session to show its output.');
		this.channel.replace({ text: header + '\n' });
		this.updatePolling();
	}

	private get reading(): boolean {
		return !this.isDisposed && !!this.sessionId && this.output.activeChannel === this.channel && this.views.isViewVisible(OUTPUT_VIEW_ID);
	}

	private updatePolling(): void {
		if (this.reading) { if (!this.pending) this.poll.schedule(0); }
		else { this.poll.cancel(); this.pending = undefined; this.pendingRead = undefined; }
	}

	private async refresh(): Promise<void> {
		if (!this.reading || this.pending) return;
		const operation = {};
		this.pending = operation;
		const current = (): boolean => this.pending === operation && this.reading;
		const sessionId = this.sessionId!;
		let more = false;
		try {
			this.pendingRead = 'trace';
			const page = await this.traces.readTrace(sessionId, this.cursors);
			if (!current()) return;
			for (const thread of page.trace.threads) {
				for (const record of thread.events) {
					if (this.suppressTrace || record.sequence <= (this.cursors[thread.threadId] ?? 0)) continue;
					const summary = outputSummary(sessionId, record);
					if (summary) this.channel.appendLine(summary);
				}
			}
			this.cursors = page.cursors;
			this.traceCaughtUp = !page.hasMore;
			if (this.traceCaughtUp) this.suppressTrace = false;
			more = page.hasMore;
			this.pendingRead = 'diagnostics';
			const diagnostics = await this.traces.readTraceDiagnostics(sessionId, this.diagnosticCursor);
			if (!current()) return;
			for (const record of diagnostics.diagnostics.events) {
				if (this.suppressDiagnostics || record.sequence <= this.diagnosticCursor) continue;
				const summary = outputSummary(sessionId, diagnosticRecord(record));
				if (summary) this.channel.appendLine(summary);
			}
			this.diagnosticCursor = diagnostics.cursor;
			this.diagnosticsCaughtUp = !diagnostics.hasMore;
			if (this.diagnosticsCaughtUp) this.suppressDiagnostics = false;
			more ||= diagnostics.hasMore;
			this.failed = false;
		} catch (error) {
			if (current() && !this.failed) {
				this.channel.appendLine({ severity: 'error', text: localize('agentOutput.readFailed', 'Could not read Agent output: {0}', String(error).replace(/[\r\n]+/g, ' ').slice(0, 500)) });
				this.failed = true;
			}
		} finally {
			if (this.pending === operation) {
				this.pending = undefined;
				this.pendingRead = undefined;
				if (this.reading) this.poll.schedule(this.failed ? 5000 : more ? 0 : 1000);
			}
		}
	}
}

function diagnosticRecord(record: AgentTraceDiagnosticEvent): AgentTraceEvent {
	return { ...record, event: { ...record.event, threadId: record.threadId, turnId: record.turnId } };
}

function outputSummary(sessionId: string, record: AgentTraceEvent): IOutputEntryInput | undefined {
	const event = record.event;
	const item = isRecord(event.item) ? event.item : undefined;
	const tool = event.type === 'toolExecutionStarted' || (event.type === 'itemCompleted' && (item?.type === 'toolCall' || item?.type === 'toolResult'));
	const model = ['modelAttemptStarted', 'modelAttemptCompleted', 'modelAttemptFailed', 'modelAttemptCancelled', 'modelAttemptAbandoned', 'modelInvocationRecorded', 'modelResponseEvaluated'].includes(event.type);
	const agent = ['threadCreated', 'turnAccepted', 'turnStarted', 'turnCompleted', 'turnFailed', 'turnCancelling', 'turnInterrupted', 'delegationRequested', 'delegationStarted', 'delegationResultProduced', 'delegationResultReceived', 'agentJoinRequested', 'agentJoinSatisfied', 'contextOverflowRecoveryCommitted', 'contextCheckpointCommitted'].includes(event.type);
	if (!tool && !model && !agent) return undefined;
	const failed = event.type === 'turnFailed' || event.type === 'modelAttemptFailed' || event.type === 'modelAttemptAbandoned' || item?.isError === true || (isRecord(event.record) && event.record.outcome === 'failed') || (isRecord(event.decision) && event.decision.action === 'fail');
	const cancelled = event.type === 'turnInterrupted' || event.type === 'turnCancelling' || event.type === 'modelAttemptCancelled';
	const location = createChatDebugResource({ sessionId, threadId: event.threadId, ...(typeof event.turnId === 'string' ? { turnId: event.turnId } : {}), eventId: record.eventId });
	return {
		timestamp: record.recordedAt, severity: failed ? 'error' : cancelled ? 'warning' : 'information', category: tool ? 'tool' : model ? 'model' : 'agent',
		text: `${event.threadId} · ${eventLabel(record).replace(/[\r\n\t]+/g, ' ').slice(0, 500)}\n${location.toString()}`
	};
}
