import { constants } from 'node:fs';
import { lstat, open, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { isRecord } from '../../../base/common/types.js';
import type { CloudDirectory, CloudPeer } from '../common/cloudDevices.js';

interface TestPlan {
	readonly repo: string;
	readonly command: string[];
	readonly includeUntracked: boolean;
	readonly os: CloudPeer['os'];
	readonly device: string | null;
}

// The local App Server holds this private, single-use request until app/request
// finishes. The renderer may only relay its opaque name, never a checkout path.
export async function consumeTestTicket(ticket: string): Promise<TestPlan> {
	if (typeof ticket !== 'string' || !/^ash-cloud-test-[a-zA-Z0-9]{32}$/u.test(ticket)) throw new Error('Invalid Cloud test ticket.');
	const path = join(tmpdir(), ticket);
	const stat = await lstat(path);
	if (!stat.isFile() || stat.nlink !== 1 || stat.size > 65536 || Math.abs(Date.now() - stat.mtimeMs) > 30000
		|| (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0))) throw new Error('Expired or invalid Cloud test ticket.');
	const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
	let value: unknown;
	try {
		const actual = await file.stat();
		if (actual.ino !== stat.ino || actual.dev !== stat.dev) throw new Error('Cloud test ticket changed.');
		// Only the first consumer can unlink it. Never replay a start on reconnect.
		await unlink(path);
		value = JSON.parse(await file.readFile('utf8'));
	} finally { await file.close(); }
	if (!isRecord(value) || typeof value.repo !== 'string' || !isAbsolute(value.repo)
		|| !Array.isArray(value.command) || !value.command.length || value.command.length > 256
		|| !value.command.every(arg => typeof arg === 'string' && !arg.includes('\0')) || !value.command[0].trim()
		|| !(value.os === null || value.os === 'windows' || value.os === 'macos' || value.os === 'linux')
		|| !(value.device === null || (typeof value.device === 'string' && value.device.trim()))) {
		throw new Error('Invalid Cloud test plan.');
	}
	// A ticket issued before new files were part of the approval stays tracked-only.
	return { repo: value.repo, command: value.command, os: value.os, device: value.device, includeUntracked: value.includeUntracked === true };
}

export function resolveTestTarget(directory: CloudDirectory, selected: CloudPeer | undefined, request: Pick<TestPlan, 'os' | 'device'>): CloudPeer {
	const { os, device } = request;
	const matches = directory.peers.filter(peer => peer.id !== directory.me.id && peer.account === directory.me.account
		&& peer.os && (!os || peer.os === os)
		&& (!device || peer.id === device || peer.name.toLowerCase() === device.toLowerCase()));
	const pinned = !device && selected && (!os || os === selected.os) ? selected : undefined;
	const peer = pinned ? matches.find(p => p.id === pinned.id && p.os === pinned.os) : matches.length === 1 && (device || os) ? matches[0] : undefined;
	if (!peer) {
		if (pinned) throw new Error('The selected Cloud device is unavailable or its OS changed. Check its connection and authorization.');
		if (matches.length > 1) throw new Error('Ask which authorized device to use: ' + JSON.stringify(matches.map(({ name, id, os }) => ({ name, id, os }))));
		throw new Error('No matching authorized Cloud device. Check the requested OS, device name, connection and one-time access in Ash Cloud settings.');
	}
	if (peer.busy) throw new Error('The requested Cloud device is busy. No new job was submitted.');
	return peer;
}
