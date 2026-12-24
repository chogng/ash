import assert from 'node:assert/strict';
import { test } from 'mocha';
import { CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { Event } from '../../../../../base/common/event.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import type { IChatService, StartTurnOptions } from '../../../../services/chat/common/chatService.js';
import type { IChatSessionNavigationService } from '../../../../services/chat/common/chatSessionNavigationService.js';
import type { ISessionsManagementService } from '../../../sessions/common/sessionsManagement.js';
import { InlineChatSessionService } from '../../browser/inlineChatSessionServiceImpl.js';

for (const cancel of [false, true]) {
	test(cancel ? 'Inline Chat interrupts its own turn and releases the subscription' : 'Inline Chat reads only the new final answer and releases the subscription', async () => {
		using source = new CancellationTokenSource();
		const calls: string[] = [];
		const thread = { sessionId: 's', threadId: 't' };
		const chat = {
			onDidUpdateThread: Event.None, onDidUpdateThreadTranscript: Event.None, onDidBecomeReady: Event.None,
			async subscribeThread() { return { thread: { sequence: 12, turns: [{ turnId: 'previous' }] } }; },
			async startTurn(options: StartTurnOptions) {
				assert.equal(options.expectedSequence, 12);
				assert.deepEqual(options.toolScope, { allowed: [] });
				calls.push('start');
				if (cancel) source.cancel();
			},
			async readThread() {
				return {
					thread: { sequence: 16, turns: [{ turnId: 'previous', status: 'completed' }, { turnId: 'new', status: cancel ? 'running' : 'completed' }] },
					transcript: {
						entries: [
							{ type: 'item', turnId: 'new', item: { type: 'agentMessage', phase: 'final_answer', text: '{"replacement":"x"}' } },
							{ type: 'item', turnId: 'new', item: { type: 'agentMessage', phase: 'commentary', text: 'comment' } },
						]
					},
				};
			},
			async interruptTurn(target: { turnId: string; }) { calls.push('interrupt ' + target.turnId); },
			async unsubscribeThread() { calls.push('unsubscribe'); },
		} as unknown as IChatService;
		const service = new InlineChatSessionService(chat, {
			async initialize() { },
			async resolveNewSessionTarget() { return { providerId: 'local', workspace: { type: 'current' } }; },
			async startNewSession() { return { session: { sessionId: 's' }, threadId: 't' }; },
		} as unknown as ISessionsManagementService, {
			captureConnection: () => Object.assign(toDisposable(() => calls.push('released')), { generation: 1, async assertCurrent() { } }),
		} as unknown as IChatSessionNavigationService, { _serviceBrand: undefined, sentiment: {}, onDidChangeSentiment: Event.None });
		const request = service.request({ file: 'a', before: '', selection: 'y', after: '', prompt: 'change' }, undefined, source.token, value => assert.deepEqual(value, thread));
		if (cancel) await assert.rejects(request);
		else assert.deepEqual(await request, { replacement: 'x' });
		assert.deepEqual(calls, ['start', ...cancel ? ['interrupt new'] : [], 'unsubscribe', 'released']);
	});
}
