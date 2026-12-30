import { randomBytes } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { isIPv4 } from 'node:net';
import { networkInterfaces } from 'node:os';

const group = '239.255.77.76';
const port = 48876;

function privateAddress(address: string): boolean {
	return isIPv4(address) && /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/u.test(address);
}

export function discoveredOrigin(message: string, nonce: string, peer: string, address: string, netmask: string): string | undefined {
	const match = /^ASH-CLOUD\/1 ([a-f0-9]{32}) ([1-9]\d{3,4})$/u.exec(message);
	if (!match || match[1] !== nonce || +match[2] < 1024 || +match[2] >= 65535 || !privateAddress(peer)) return undefined;
	const mask = netmask.split('.').map(Number);
	const local = address.split('.').map(Number);
	if (!peer.split('.').every((part, i) => ((Number(part) ^ local[i]) & mask[i]) === 0)) return undefined;
	return 'https://' + peer + ':' + match[2];
}

export async function discoverAshCloud(): Promise<string[]> {
	const results = new Set<string>();
	const interfaces = Object.values(networkInterfaces()).flatMap(entries => entries ?? [])
		.filter(item => item.family === 'IPv4' && !item.internal && privateAddress(item.address));
	await Promise.all(interfaces.map(({ address, netmask }) => new Promise<void>(resolve => {
		const nonce = randomBytes(16).toString('hex');
		const socket = createSocket('udp4');
		let closed = false;
		let retry: ReturnType<typeof setTimeout> | undefined;
		const finish = () => {
			if (closed) return;
			closed = true;
			clearTimeout(timeout);
			clearTimeout(retry);
			socket.close();
			resolve();
		};
		const timeout = setTimeout(finish, 1400);
		socket.on('error', finish);
		socket.on('message', (bytes, remote) => {
			if (bytes.length > 64) return;
			const origin = discoveredOrigin(bytes.toString(), nonce, remote.address, address, netmask);
			if (origin && results.size < 32) results.add(origin);
		});
		socket.bind(0, address, () => {
			try {
				socket.setMulticastInterface(address);
				socket.setMulticastTTL(1);
				const send = () => socket.send('ASH-CLOUD/1 DISCOVER ' + nonce, port, group);
				send();
				retry = setTimeout(send, 550);
			} catch { finish(); }
		});
	})));
	return [...results].sort();
}
