import { Event } from '../../../base/common/event.js';
import type { JsonValue } from '../../../base/common/jsonValue.js';
import type { JsonValue as ProtocolJsonValue, ServerNotification } from '../../../../../.build/protocol/typescript/index.js';
import { generateUuid } from '../../../base/common/uuid.js';
import type { AppServerProtocolClient } from '../../agentHost/browser/appServerProtocolClient.js';
import { appServerRequest } from '../../agentHost/browser/appServerRequest.js';
import type { UnavailableOperation } from '../../agentHost/browser/disconnectedAppServer.js';
import type { ILanguageServerService } from '../common/languageServerService.js';

export function createAppServerLanguageServerService(connection: AppServerProtocolClient): ILanguageServerService {
	const changes = (matches: (event: ServerNotification) => boolean): Event<void> =>
		(listener, thisArgs, disposables) => {
			const subscription = connection.onNotification(event => {
				if (matches(event)) { listener.call(thisArgs); }
			});
			if (Array.isArray(disposables)) { disposables.push(subscription); }
			else { disposables?.add(subscription); }
			return subscription;
		};
	return {
		_serviceBrand: undefined,
		onDidChangeInventory: changes(event => event.method === 'extensions/changed' || event.method === 'language/serverState'
			|| event.method === 'language/serverProgress' && event.params.token === 'ash.language-server.download' && event.params.done),
		onDidChangeConfig: changes(event => event.method === 'config/changed'),
		readEnablement: async () => {
			const config = await appServerRequest(connection, 'config/read', {});
			return config.languageServersEnabled === undefined ? undefined : {
				revision: config.revision,
				enabled: config.languageServersEnabled,
				worktreesEnabled: config.worktreeLanguageServersEnabled,
			};
		},
		setEnabled: async (enabled, expectedRevision, scope) => {
			await appServerRequest(connection, 'languageServer/setEnabled', { commandId: generateUuid(), expectedRevision, enabled, ...(typeof scope === 'object' ? { scope: 'project', ...scope } : { scope }) });
		},
		read: async (dirId, inventory) => {
			const [config, result] = await Promise.all([appServerRequest(connection, 'config/read', {}), appServerRequest(connection, 'language/servers', { dirId, inventory })]);
			return { revision: config.revision, inventory: result.inventory, configurations: Object.fromEntries(Object.entries(config.languageServers).map(([id, value]) => [id, { ...value, executable: value.executable ?? undefined, initializationOptions: value.initializationOptions ?? undefined }])), servers: result.servers.map(server => ({ id: server.id, languageIds: server.languageIds, state: server.state ?? undefined })) };
		},
		control: async request => { await appServerRequest(connection, 'language/serverControl', request); },
		configure: async (serverId, configuration, expectedRevision) => {
			await appServerRequest(connection, 'languageServer/configure', { commandId: generateUuid(), expectedRevision, serverId, config: { ...configuration, languageIds: configuration.languageIds ? [...configuration.languageIds] : undefined, args: configuration.args ? [...configuration.args] : undefined, initializationOptions: configuration.initializationOptions === undefined ? undefined : protocolJsonValue(configuration.initializationOptions), settings: configuration.settings ? Object.fromEntries(Object.entries(configuration.settings).map(([key, value]) => [key, protocolJsonValue(value)])) : undefined } });
		},
		removeConfiguration: async (serverId, expectedRevision) => {
			await appServerRequest(connection, 'languageServer/remove', { commandId: generateUuid(), expectedRevision, serverId });
		},
	};
}

export function createDisconnectedLanguageServerService(unavailable: UnavailableOperation): ILanguageServerService {
	return {
		_serviceBrand: undefined,
		onDidChangeConfig: Event.None,
		readEnablement: () => unavailable('languageServers.readEnablement'),
		setEnabled: () => unavailable('languageServers.setEnabled'),
		read: () => unavailable('languageServers.read'),
		control: () => unavailable('languageServers.control'),
		configure: () => unavailable('languageServers.configure'),
		removeConfiguration: () => unavailable('languageServers.removeConfiguration'),
	};
}

function protocolJsonValue(value: JsonValue): ProtocolJsonValue {
	if (value === null || typeof value !== 'object') return value;
	if (Array.isArray(value)) return value.map(protocolJsonValue);
	return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, protocolJsonValue(entry)]));
}
