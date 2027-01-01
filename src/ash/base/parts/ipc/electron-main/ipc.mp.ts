import type { MessagePortMain } from 'electron/main';
import { Client as MessagePortClient } from '../common/ipc.mp.js';

export type ElectronMainMessagePort = Pick<MessagePortMain, 'postMessage' | 'start' | 'close' | 'on' | 'off'>;

/** Adapts Electron's main-process MessagePortMain to the shared MessagePort IPC client. */
export class Client extends MessagePortClient {
	constructor(port: ElectronMainMessagePort, clientId: string) {
		super({
			postMessage: data => port.postMessage(data),
			start: () => port.start(),
			close: () => port.close(),
			addEventListener: (type, listener) => {
				if (type === 'message') port.on('message', listener);
				else port.on('close', listener as () => void);
			},
			removeEventListener: (type, listener) => {
				if (type === 'message') port.off('message', listener);
				else port.off('close', listener as () => void);
			},
		}, clientId);
	}
}
