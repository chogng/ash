#!/usr/bin/env node
// Offline fixture. No external account, files or network are accessed.
const sessions = new Map([['intro', {
	title: 'Connected conversation', projectId: 'demo',
	messages: [{ id: 'welcome', role: 'assistant', text: 'History from the connected MCP service.' }],
}]]);
const tool = {
	name: 'chat_session',
	description: 'Read and reply to local example conversations.',
	inputSchema: {
		type: 'object', required: ['action'], additionalProperties: false,
		properties: {
			action: { type: 'string', enum: ['list', 'read', 'respond'] },
			sessionId: { type: 'string' }, modelId: { type: 'string' }, projectId: { type: 'string' }, text: { type: 'string' },
		},
	},
	_meta: { ui: { visibility: ['app'] } },
};

function chat(input) {
	if (input.action === 'list') {
		return {
			projects: [{ id: 'demo', title: 'Connected project' }], models: [{ id: 'echo', title: 'Echo' }],
			sessions: Array.from(sessions, ([id, session]) => ({ id, title: session.title, projectId: session.projectId })),
		};
	}
	const sessionId = input.sessionId ?? String(sessions.size);
	const session = sessions.get(sessionId);
	if (input.action === 'read' && session) return session.messages;
	if (input.action !== 'respond' || typeof input.text !== 'string' || !input.text.trim() || (input.sessionId && !session)) throw new Error();
	const data = session ?? { title: input.text.slice(0, 80), projectId: input.projectId, messages: [] };
	const text = 'Connected reply — ' + input.text;
	const index = data.messages.length;
	data.messages.push({ id: 'q' + index, role: 'user', text: input.text }, { id: 'a' + index, role: 'assistant', text });
	sessions.set(sessionId, data);
	return { sessionId, text };
}

function handle({ method, params }) {
	if (method === 'initialize') return {
		protocolVersion: params.protocolVersion, capabilities: { tools: {} },
		serverInfo: { name: 'connected-chat-example', version: '0.1.0' },
	};
	if (method === 'tools/list') return { tools: [tool] };
	if (method === 'tools/call' && params.name === tool.name) {
		return { content: [{ type: 'text', text: JSON.stringify(chat(params.arguments)) }] };
	}
	if (method === 'ping') return {};
	throw new Error();
}

require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
	let id = null;
	try {
		const message = JSON.parse(line);
		if (message.id === undefined) return;
		id = message.id;
		process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: handle(message) }) + '\n');
	} catch {
		process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32602, message: 'Invalid example request' } }) + '\n');
	}
});
