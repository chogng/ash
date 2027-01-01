import { canceled } from '../../../base/common/errors.js';
import { IRemoteSocketFactoryService } from '../../remote/common/remoteSocketFactoryService.js';
import { RemoteConnectionType } from '../../remote/common/remoteAuthorityResolver.js';
import type { IAddressProvider } from '../../remote/common/remoteAgentConnection.js';
import { AppServerStreamTransport } from '../common/appServerStreamTransport.js';

interface SocketConnection extends IAddressProvider {
	getMetadata(): unknown;
	prepareDecode?(previousBytes: number, nextBytes: number): void;
}

export class AppServerSocketTransport extends AppServerStreamTransport {
	constructor(connection: SocketConnection, @IRemoteSocketFactoryService factories: IRemoteSocketFactoryService) {
		super({
			open: async active => {
				const address = await connection.getAddress();
				if (!active()) throw canceled();
				const isWebSocket = address.connectTo.type === RemoteConnectionType.WebSocket;
				const query = isWebSocket && address.connectionToken ? 'connectionToken=' + encodeURIComponent(address.connectionToken) : '';
				const socket = await factories.connect(address.connectTo, isWebSocket ? '/ash/app-server' : '', query, 'ash-app-server');
				return { socket, isWebSocket };
			},
			getMetadata: () => connection.getMetadata(),
			prepareDecode: (previous, next) => connection.prepareDecode?.(previous, next),
		});
	}
}
