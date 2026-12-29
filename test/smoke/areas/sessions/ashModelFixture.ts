import { createServer } from 'node:http';
import type { ElectronApplication } from '@playwright/test';
import type { Workbench } from '../../../automation/workbench.js';
import { readUserSettings, writeUserSettings } from '../../../automation/settings.js';
import { APP_SERVER_METHODS } from '../../../../.build/protocol/typescript/index.js';
import { connectProfile } from './sessionProfileFixture.js';

export const ashFixtureModel = { provider: 'custom-chat-routing-fixture', model: 'ash-routing-fixture' };

export function createAshModelServer(ashRequests: string[], replySuffix: string | ((body: string) => { name: string; args: object; } | string | undefined) = '', codeMatch?: { url: string; license: string; snippet: string; }, firstReply?: Promise<void>) {
	return createServer(async (request, response) => {
		if (request.method === 'GET') {
			response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ data: [{ id: ashFixtureModel.model }] }));
			return;
		}
		const chunks: Buffer[] = [];
		for await (const chunk of request) chunks.push(Buffer.from(chunk));
		const body = Buffer.concat(chunks).toString('utf8');
		ashRequests.push((JSON.parse(body) as { model: string; }).model);
		if (ashRequests.length === 1) await firstReply;
		const reply = typeof replySuffix === 'function' ? replySuffix(body) : undefined;
		const call = typeof reply === 'object' ? reply : undefined;
		const delta = call ? { tool_calls: [{ index: 0, id: 'fixture-' + call.name + '-' + ashRequests.length, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.args) } }] }
			: { content: typeof reply === 'string' ? reply : 'Answer from Ash' + (typeof replySuffix === 'string' ? replySuffix : '') };
		const annotations = codeMatch ? `data: ${JSON.stringify({ choices: [{ index: 0, delta: { copilot_annotations: { IPCodeCitations: [{ citations: codeMatch }] } } }] })}\n\n` : '';
		response.writeHead(200, { 'Content-Type': 'text/event-stream' }).end(`data: {"id":"ash-chat","object":"chat.completion.chunk","choices":[{"index":0,"delta":${JSON.stringify(delta)},"finish_reason":null}]}\n\n${annotations}data: {"id":"ash-chat","object":"chat.completion.chunk","choices":[{"index":0,"delta":{},"finish_reason":"${call ? 'tool_calls' : 'stop'}"}]}\n\ndata: [DONE]\n\n`);
	});
}

export async function configureAshModel(catalog: ReturnType<typeof createAshModelServer>, application: ElectronApplication, workbench: Workbench, workspace: string): Promise<void> {
	await new Promise<void>(resolve => catalog.listen(0, '127.0.0.1', resolve));
	const address = catalog.address();
	if (!address || typeof address === 'string') throw new Error('Ash model fixture has no port');
	const connection = await connectProfile(application, undefined, workspace, workbench.page);
	try {
		const config = await connection.client.request(APP_SERVER_METHODS['config/read'], {});
		await connection.client.request(APP_SERVER_METHODS['provider/configure'], {
			commandId: 'chat-routing-fixture', expectedRevision: config.revision, config: {
				connection: ashFixtureModel.provider, provider: ashFixtureModel.provider, baseUrl: `http://127.0.0.1:${address.port}/v1`,
				custom: { name: 'Ash routing fixture', protocol: 'chatCompletions', order: 0, contextWindow: 272_000 },
				modelContext: { [ashFixtureModel.model]: { contextWindow: 272_000 } },
			},
		});
		await connection.client.request(APP_SERVER_METHODS['provider/apiKey/set'], { connection: ashFixtureModel.provider, apiKey: 'isolated-fixture-key' });
	} finally { await connection.close(); }
	const settings = await readUserSettings(workbench.page);
	await writeUserSettings(workbench.page, JSON.stringify({ ...JSON.parse(settings.content), 'models.hidden': [{ ...ashFixtureModel, visible: true }] }), settings.revision);
}
