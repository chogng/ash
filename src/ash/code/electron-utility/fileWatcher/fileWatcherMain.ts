import { parentPort, MessagePort } from 'node:worker_threads';
import { isAbsolute } from 'node:path';
import { Client, type IMessagePort } from '../../../base/parts/ipc/common/ipc.mp.js';
import { DisposableStore } from '../../../base/common/lifecycle.js';
import { isRecord } from '../../../base/common/types.js';
import { URI } from '../../../base/common/uri.js';
import type { Event } from '../../../base/common/event.js';
import { LOCAL_FILE_SYSTEM_CHANNEL_NAME } from '../../../platform/files/common/diskFileSystemProviderClient.js';
import { DiskFileSystemProvider } from '../../../platform/files/node/diskFileSystemProvider.js';
import { AbstractDiskFileSystemProviderChannel } from '../../../platform/files/node/diskFileSystemProviderServer.js';

// Main grants one profile root at launch.
const [profileRoot, ...extra] = process.argv.slice(2);
if (!profileRoot || !isAbsolute(profileRoot) || profileRoot.includes('\0') || extra.length) {
	throw new TypeError('Invalid file watcher profile root');
}
const resources = new DisposableStore();
// Keep native notifications active until the owning connection closes.
const provider = resources.add(new DiskFileSystemProvider([URI.file(profileRoot)], undefined, { persistent: true }));

class FileWatcherChannel extends AbstractDiskFileSystemProviderChannel<string> {
	public override listen<T>(context: string, event: string, value?: unknown): Event<T> {
		this.assertNotDisposed();
		if (event === 'watchError' && value === undefined) return provider.onDidWatchError as Event<T>;
		if (event !== 'watch' && event !== 'fileChange') throw new Error(`Unknown file watcher event: ${event}`);
		return super.listen(context, event, value);
	}

	public override async call<T>(): Promise<T> {
		// Main owns file mutations. This channel only delivers notifications.
		throw new Error('File watcher does not accept file operations');
	}
}

let connected = false;
function connect(context: unknown, port: IMessagePort): void {
	if (connected || !isRecord(context) || context.context !== 'profile') throw new TypeError('Invalid file watcher connection');
	connected = true;
	const client = resources.add(new Client(port, 'profile'));
	client.registerChannel(LOCAL_FILE_SYSTEM_CHANNEL_NAME, resources.add(new FileWatcherChannel(provider)));
}

if (parentPort) {
	parentPort.on('message', (value: unknown) => {
		if (!isRecord(value) || !(value.port instanceof MessagePort)) throw new TypeError('Invalid file watcher port');
		const port = value.port;
		connect(value, {
			postMessage: data => port.postMessage(data), start: () => port.start(), close: () => port.close(),
			addEventListener: (type, listener) => port.addEventListener(type, listener as unknown as Parameters<typeof port.addEventListener>[1]),
			removeEventListener: (type, listener) => port.removeEventListener(type, listener as unknown as Parameters<typeof port.removeEventListener>[1]),
		});
		port.once('close', () => resources.dispose());
	});
} else {
	process.parentPort.on('message', (event: Electron.MessageEvent) => {
		if (event.ports.length !== 1) throw new TypeError('Invalid file watcher port');
		const [port] = event.ports;
		connect(event.data, {
			postMessage: data => port.postMessage(data), start: () => port.start(), close: () => port.close(),
			addEventListener: (type, listener) => type === 'message' ? port.on('message', listener) : port.on('close', listener as () => void),
			removeEventListener: (type, listener) => type === 'message' ? port.off('message', listener) : port.off('close', listener as () => void),
		});
		port.once('close', () => resources.dispose());
	});
}
process.once('exit', () => resources.dispose());
