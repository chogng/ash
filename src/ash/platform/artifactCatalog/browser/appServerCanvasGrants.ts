import type { AppServerProtocolClient } from '../../agentHost/browser/appServerProtocolClient.js';
import { appServerRequest } from '../../agentHost/browser/appServerRequest.js';
import type { ICanvasGrants } from '../common/canvasGrants.js';
import type { CanvasGrantParams } from '../../../../../.build/protocol/typescript/index.js';

export class AppServerCanvasGrants implements ICanvasGrants {
	declare readonly _serviceBrand: undefined;

	constructor(private readonly client: AppServerProtocolClient) { }

	get available(): boolean { return this.client.capabilities?.contracts.artifactStorage?.version === 1; }

	async update(params: CanvasGrantParams): Promise<void> {
		if (!this.available) return;
		await appServerRequest(this.client, 'artifactCatalog/canvasGrant', params);
	}
}
