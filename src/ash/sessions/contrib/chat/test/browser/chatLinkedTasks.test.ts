import { createSession } from '../../../../../workbench/contrib/sessions/common/sessionModel.js';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { ChatLinkedTasks } from '../../browser/chatLinkedTasks.js';

test('A linked task checks cancellation after directory loading and uses the indexed session', async () => {
	using services = new InstantiationService();
	const session = createSession({ title: 'Session', status: 'active', nextApprovalMode: 'manual', sessionId: 'one', chats: [{ origin: { type: 'root' }, status: 'active', threadId: 'thread' }] });
	let lookups = 0;
	services.registerInstance(ISessionsManagementService, {
		whenDirectoriesReady: async () => { },
		getSession: (id: string) => { lookups++; return id === session.sessionId ? session : undefined; },
		get sessions() { throw new Error('Unexpected full catalog read'); },
	} as unknown as ISessionsManagementService);
	const tasks = services.createInstance(ChatLinkedTasks);
	const controller = new AbortController();
	const pending = tasks.resolve('one', 'thread', controller.signal);
	controller.abort();
	await assert.rejects(pending, { name: 'AbortError' });
	assert.equal(lookups, 0);
	const signal = new AbortController().signal;
	assert.equal((await tasks.resolve('one', 'thread', signal)).session, session);
	await assert.rejects(tasks.resolve('missing', 'thread', signal), /could not be opened/);
	await assert.rejects(tasks.resolve('one', 'missing', signal), /could not be opened/);
});
