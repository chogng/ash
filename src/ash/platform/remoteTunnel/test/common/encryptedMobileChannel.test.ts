import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { suite, test } from 'mocha';
import { DeferredPromise } from '../../../../base/common/async.js';
import { desktopHandshake, MobileRecordQueue, mobileFrameLimit, mobileRoute, phoneHandshake } from '../../common/encryptedMobileChannel.js';

const binding = { client: 'https://phone.example.test', relay: 'https://relay.example.test', action: 'claim' } as const;
const key = () => randomBytes(32).toString('hex');

async function pair(secret = key()) {
	const desktop = await desktopHandshake(binding, secret);
	const phone = await phoneHandshake(binding, secret, desktop.hello);
	const host = await desktop.accept(phone.proof);
	const session = await host.session('private workspace');
	const peer = await phone.accept(session);
	return { desktop, phone, host, session, peer };
}

function tamper(data: ArrayBuffer): ArrayBuffer {
	const copy = data.slice(0);
	new Uint8Array(copy)[copy.byteLength - 1] ^= 1;
	return copy;
}

suite('Encrypted mobile tunnel', () => {
	test('only authenticated endpoints recover session metadata and ordered application frames', async () => {
		const { host, peer, session } = await pair();
		assert.equal(peer.metadata, 'private workspace');
		assert.equal(Buffer.from(session).includes(peer.metadata), false);
		for (const text of ['{"id":1,"method":"session/list"}', 'draft ' + '🛰'.repeat(8192), 'same', 'same']) {
			const request = await peer.channel.seal(text);
			const reply = await host.channel.seal(text);
			assert.notDeepEqual(request, reply);
			assert.equal(Buffer.from(request).includes(text), false);
			assert.equal(await host.channel.open(request), text);
			assert.equal(await peer.channel.open(reply), text);
		}
	});

	test('route knowledge, a different site, a different relay or the wrong phase cannot redeem the invite', async () => {
		const secret = key();
		for (const [scope, other] of [
			[binding, await mobileRoute(secret)],
			[{ ...binding, client: 'https://other.test' }, secret],
			[{ ...binding, relay: 'https://other.test' }, secret],
			[{ ...binding, action: 'renew' }, secret],
		] as const) {
			const desktop = await desktopHandshake(binding, secret);
			const peer = await phoneHandshake(scope, other, desktop.hello);
			await assert.rejects(desktop.accept(peer.proof));
		}
		await assert.rejects(mobileRoute(''));
	});

	test('modified handshakes and responses fail before exposing workspace data', async () => {
		const secret = key();
		const desktop = await desktopHandshake(binding, secret);
		const phone = await phoneHandshake(binding, secret, desktop.hello);
		await assert.rejects(desktop.accept(tamper(phone.proof)));
		const other = await pair(secret);
		await assert.rejects(phone.accept(other.session));
		const valid = await phoneHandshake(binding, secret, desktop.hello);
		const host = await desktop.accept(valid.proof);
		await assert.rejects(valid.accept(tamper(await host.session('private'))));
	});

	test('rejects cross-connection replay, reflection, changed bytes, duplicates and reordering', async () => {
		const secret = key();
		const first = await pair(secret);
		const next = await pair(secret);
		assert.notDeepEqual(first.desktop.hello, next.desktop.hello);
		await assert.rejects(next.desktop.accept(first.phone.proof));
		const record = await first.peer.channel.seal('one');
		await assert.rejects(next.host.channel.open(record));
		await assert.rejects(first.peer.channel.open(record));
		assert.equal(await first.host.channel.open(record), 'one');
		await assert.rejects(first.host.channel.open(record));
		const second = await first.host.channel.seal('two');
		await assert.rejects(first.peer.channel.open(tamper(second)));
		await next.host.channel.seal('skipped');
		await assert.rejects(next.peer.channel.open(await next.host.channel.seal('out of order')));
	});

	test('a failed or oversized record discards pending work', async () => {
		const failed = new DeferredPromise<void>();
		const queue = new MobileRecordQueue(() => void failed.complete());
		let delivered = false;
		queue.push(1, async () => { throw new Error('Invalid record'); });
		queue.push(1, async () => { delivered = true; });
		await failed.p;
		assert.equal(delivered, false);
		let stopped = false;
		new MobileRecordQueue(() => { stopped = true; }).push(mobileFrameLimit + 1, async () => { delivered = true; });
		assert.equal(stopped, true);
		assert.equal(delivered, false);
	});
});
