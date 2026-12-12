#!/usr/bin/env node
// A single-page, offline MCP reader for the desktop installation test.
const { createInterface } = require('node:readline');
const reader = {
	name: 'chat_archive', description: 'Open an exported note',
	inputSchema: { type: 'object', required: ['action'], properties: { action: { type: 'string' } } },
	_meta: { ui: { visibility: ['app'] } },
};

let transfer;
function archive(request) {
	if (request.action === 'describe') return { version: 1, homepage: 'https://example.org/' };
	if (request.action === 'append' && request.index === 0 && request.final) {
		const { text } = JSON.parse(Buffer.from(request.data, 'base64').toString('utf8'));
		const output = Buffer.from(JSON.stringify({
			projects: [{ id: 'book', title: 'Imported notebook' }],
			sessions: [{
				id: 'entry', projectId: 'book', title: 'Imported note', path: '/notes/entry',
				messages: [{ id: 'line', role: 'assistant', text }],
			}],
		}));
		transfer = { id: request.transferId, output };
		return { bytes: output.length };
	}
	if (transfer?.id === request.transferId) {
		const { output } = transfer;
		transfer = undefined;
		if (request.action === 'read' && request.index === 0) return { data: output.toString('base64') };
		if (request.action === 'discard') return {};
	}
	throw new Error('Unexpected archive request');
}

createInterface({ input: process.stdin }).on('line', line => {
	const { id, method, params } = JSON.parse(line);
	if (id === undefined) return;
	let result;
	if (method === 'initialize') result = { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'reader', version: '1.0.0' } };
	else if (method === 'tools/list') result = { tools: [reader] };
	else if (method === 'tools/call' && params.name === reader.name) result = { content: [{ type: 'text', text: JSON.stringify(archive(params.arguments)) }] };
	else throw new Error('Unexpected MCP method');
	process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
});
