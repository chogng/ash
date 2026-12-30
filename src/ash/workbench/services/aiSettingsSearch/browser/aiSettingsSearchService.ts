import { APP_SERVER_METHODS } from '../../../../../../.build/protocol/typescript/index.js';
import { combinedDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import type { AppServerProtocolClient } from '../../../../platform/agentHost/browser/appServerProtocolClient.js';
import type { IAiSettingsSearchService, SettingsSearchDocument } from '../common/aiSettingsSearch.js';

export class AiSettingsSearchService implements IAiSettingsSearchService {
	declare readonly _serviceBrand: undefined;
	constructor(private readonly connection: AppServerProtocolClient) { }

	onDidChange(listener: () => void): IDisposable {
		return combinedDisposable(
			this.connection.onStateChange(listener),
			this.connection.onNotification(event => {
				if (event.method === 'config/changed') listener();
			}),
		);
	}

	async isEnabled(): Promise<boolean> {
		const config = await this.connection.request(APP_SERVER_METHODS['config/read'], {}, { timeoutBehavior: 'rejectRequest' });
		return config.settingsSearchEnabled === true;
	}

	async search(query: string, documents: SettingsSearchDocument[], signal: AbortSignal): Promise<readonly string[]> {
		const result = await this.connection.request(APP_SERVER_METHODS['settings/search'], { query, documents }, {
			signal, timeoutMs: 18000, timeoutBehavior: 'rejectRequest',
		});
		return result.ids;
	}
}
