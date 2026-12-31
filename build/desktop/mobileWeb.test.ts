import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, request } from 'node:http';
import test from 'node:test';
import { createMobileWebGateway, mobileWebOrigin } from './mobileWeb.ts';

const ticket = 'a'.repeat(64);
const token = 'b'.repeat(64);
const origin = mobileWebOrigin('http://127.0.0.1:5175');
const info = { endpoint: 'http://127.0.0.1:5174', ticket, pid: 1 };

test('Mobile pairing requires an explicit HTTPS host or a loopback forward', () => {
	for (const invalid of [
		'http://192.168.1.8:5175', 'http://127.0.0.1', 'http://127.0.0.1:0',
		'https://0.0.0.0:5175', 'https://[::]', 'https://user:secret@host', 'https://host/path', 'https://host?token',
	]) assert.throws(() => mobileWebOrigin(invalid));
	assert.throws(() => createMobileWebGateway(info, mobileWebOrigin('https://phone.example')));
	assert.throws(() => createMobileWebGateway({ ...info, endpoint: 'http://192.168.1.8:5174' }, origin));
});

test('The gateway rejects foreign credentials and drops an in-flight exchange after revocation', async t => {
	const started = Promise.withResolvers<void>();
	const finish = Promise.withResolvers<void>();
	const upstream = createServer(async (_req, res) => {
		started.resolve();
		await finish.promise;
		res.end(JSON.stringify({ token, workspaceId: 'test', workspaceRoot: '/workspace', workspace: { id: 'test', configuration: null, folders: [] } }));
	});
	t.after(() => { finish.resolve(); upstream.close(); upstream.closeAllConnections(); });
	upstream.listen(0, '127.0.0.1');
	await once(upstream, 'listening');
	const address = upstream.address();
	assert.ok(address && typeof address !== 'string');
	const gateway = createMobileWebGateway({ ...info, endpoint: 'http://127.0.0.1:' + address.port }, origin);
	t.after(() => gateway.close());
	gateway.server.listen(0, '127.0.0.1');
	await once(gateway.server, 'listening');
	const listener = gateway.server.address();
	assert.ok(listener && typeof listener !== 'string');
	const post = (body: string, headers: Record<string, string> = {}) => new Promise<number | undefined>((resolve, reject) => {
		const req = request({
			host: '127.0.0.1', port: listener.port, path: '/ash/session', method: 'POST',
			headers: { Host: origin.host, Origin: origin.origin, ...headers },
		}, res => { res.resume(); resolve(res.statusCode); });
		req.on('error', reject).end(body);
	});
	assert.equal(gateway.link.search, '');
	assert.equal(new URLSearchParams(gateway.link.hash.slice(1)).get('ash-ticket'), ticket);
	assert.equal(await post(ticket, { Host: 'other.example' }), 403);
	assert.equal(await post(ticket, { Origin: 'https://other.example' }), 403);
	assert.equal(await post('x'.repeat(65)), 400);
	assert.equal(await post(token), 401);
	assert.equal(await post('', { Authorization: 'Bearer ' + token }), 401);
	const exchanging = post(ticket);
	await started.promise;
	gateway.revoke();
	finish.resolve();
	assert.equal(await exchanging, 401);
	assert.equal(await post(ticket), 401);
	assert.equal(await post('', { Authorization: 'Bearer ' + token }), 401);
});

test('Tunnel gateways require the original HTTPS origin and the trusted proxy header', async t => {
	const publicUrl = mobileWebOrigin('https://phone.example.test');
	assert.throws(() => createMobileWebGateway(info, origin, 'ssh-relay'));
	const gateway = createMobileWebGateway(info, publicUrl, 'ssh-relay');
	t.after(() => gateway.close());
	gateway.server.listen(0, '127.0.0.1');
	await once(gateway.server, 'listening');
	const address = gateway.server.address();
	assert.ok(address && typeof address !== 'string');
	assert.equal(gateway.link.origin, publicUrl.origin);
	assert.equal(gateway.link.search, '');
	const send = (headers: Record<string, string>) => new Promise<number | undefined>((resolve, reject) => {
		const req = request({
			host: '127.0.0.1', port: address.port, path: '/ash/session', method: 'POST',
			headers: { Host: publicUrl.host, Origin: publicUrl.origin, ...headers },
		}, response => { response.resume(); resolve(response.statusCode); });
		req.on('error', reject).end('invalid');
	});
	assert.equal(await send({}), 403);
	assert.equal(await send({ 'X-Forwarded-Proto': 'http' }), 403);
	assert.equal(await send({ 'X-Forwarded-Proto': 'https', Origin: 'https://other.test' }), 403);
	assert.equal(await send({ 'X-Forwarded-Proto': 'https', Host: 'other.test' }), 403);
	assert.equal(await send({ 'X-Forwarded-Proto': 'https' }), 401);
});
