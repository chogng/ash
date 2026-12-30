import type { IChannel } from '../../../base/parts/ipc/common/ipc.js';
import { InstantiationType, registerSingleton } from '../../instantiation/common/extensions.js';
import { IMainProcessService } from '../../ipc/common/mainProcessService.js';
import { ashCloudChannel } from '../common/ashCloud.js';
import { IAshCloudHost } from '../common/ashCloudHost.js';

class ElectronAshCloudHost implements IAshCloudHost {
	declare readonly _serviceBrand: undefined;
	private readonly channel: IChannel;

	constructor(@IMainProcessService mainProcess: IMainProcessService) {
		this.channel = mainProcess.getChannel(ashCloudChannel);
	}

	discover(): Promise<string[]> { return this.channel.call('discover'); }
	pair(origin: string, code: string): Promise<boolean> { return this.channel.call('pair', { origin, code }); }
	load(origin: string): Promise<string | undefined> { return this.channel.call('load', { origin }); }
	save(origin: string, token: string): Promise<boolean> { return this.channel.call('save', { origin, token }); }
	forget(): Promise<void> { return this.channel.call('forget'); }
}

registerSingleton(IAshCloudHost, ElectronAshCloudHost, InstantiationType.Delayed);
