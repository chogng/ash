import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { PlaywrightApplication } from '../../../automation/playwrightDriver.js';
import { expect } from '../../../automation/test.js';
import type { Workbench } from '../../../automation/workbench.js';
import { APP_SERVER_METHODS } from '../../../../.build/protocol/typescript/index.js';
import { connectProfile } from './sessionProfileFixture.js';

export async function seedNativeChatShare(application: PlaywrightApplication, workbench: Workbench, workspace: string, access: 'profile' | 'workspace' = 'profile') {
	const tag = randomUUID().slice(0, 8).toUpperCase();
	const request = 'Synthetic Ash share request ' + tag;
	const reply = 'Synthetic Ash share response ' + tag;
	const privateContext = 'Unshared fixture context ' + tag;
	const title = 'Ash native sharing acceptance ' + tag;
	const model = { provider: 'custom-native-share-fixture', model: 'share-fixture' };
	await using service = createServer((req, res) => {
		if (req.method === 'GET') { res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ data: [{ id: model.model }] })); return; }
		req.resume();
		res.writeHead(200, { 'Content-Type': 'text/event-stream' }).end(`data: ${JSON.stringify({ id: 'ash-share', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { content: reply }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
	});
	await new Promise<void>(done => service.listen(0, '127.0.0.1', done));
	const address = service.address();
	if (!address || typeof address === 'string') throw new Error('Missing fixture address');
	const { client, close } = await connectProfile(application, undefined, workspace, workbench.page);
	let sessionId: string;
	let threadId: string;
	try {
		const config = await client.request(APP_SERVER_METHODS['config/read'], {});
		await client.request(APP_SERVER_METHODS['provider/configure'], {
			commandId: randomUUID(), expectedRevision: config.revision, config: {
				connection: model.provider, provider: model.provider, baseUrl: `http://127.0.0.1:${address.port}/v1`,
				custom: { name: 'Synthetic share fixture', protocol: 'chatCompletions', order: 0, contextWindow: 272000 },
				modelContext: { [model.model]: { contextWindow: 272000 } },
			}
		});
		await client.request(APP_SERVER_METHODS['provider/apiKey/set'], { connection: model.provider, apiKey: 'isolated-fixture-key' });
		const { session } = await client.request(APP_SERVER_METHODS['session/create'], { commandId: randomUUID(), title, access, executionTarget: { type: 'local', root: workspace }, agent: { type: 'default' } });
		sessionId = session.sessionId;
		threadId = session.threads[0]!.threadId;
		const read = () => client.request(APP_SERVER_METHODS['session/thread/read'], { sessionId, threadId });
		await client.request(APP_SERVER_METHODS['session/request'], {
			commandId: randomUUID(), sessionId, request: {
				type: 'startTurn', threadId, expectedSequence: (await read()).thread.sequence, model, approvalMode: 'manual',
				input: [{ type: 'text', text: request }, { type: 'context', name: 'Fixture context', content: privateContext }],
			}
		});
		await expect.poll(async () => (await read()).thread.turns.at(-1)?.status, { timeout: 20000 }).toBe('completed');
	} finally { await close(); }
	return { sessionId, threadId, title, request, reply, privateContext };
}
