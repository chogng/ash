import type { DeviceClient } from '../common/cloudDevices.js';
import type { IChannel } from '../../../base/parts/ipc/common/ipc.js';
import { InstantiationType, registerSingleton } from '../../instantiation/common/extensions.js';
import { IMainProcessService } from '../../ipc/common/mainProcessService.js';
import { cloudChannelName, ICloudHostService, type PersonalSession, type AccountRequest, type AccountResult } from '../common/cloudHost.js';

class ElectronCloudHostService implements ICloudHostService {
	declare readonly _serviceBrand: undefined;
	readonly supportsPairing = true;
	private readonly channel: IChannel;

	constructor(@IMainProcessService mainProcess: IMainProcessService) {
		this.channel = mainProcess.getChannel(cloudChannelName);
	}

	readonly device: DeviceClient = request => this.channel.call('device', request);
	accountDirectory(): Promise<string | undefined> { return this.channel.call('accountDirectory'); }
	account(request: AccountRequest): Promise<AccountResult> { return this.channel.call('account', request); }
	personal(refresh = false): Promise<PersonalSession | undefined> { return this.channel.call('personal', refresh); }
	discover(): Promise<string[]> { return this.channel.call('discover'); }
	pair(origin: string, code: string): Promise<boolean> { return this.channel.call('pair', { origin, code }); }
	load(origin: string): Promise<string | undefined> { return this.channel.call('load', { origin }); }
	save(origin: string, token: string): Promise<boolean> { return this.channel.call('save', { origin, token }); }
	forget(): Promise<void> { return this.channel.call('forget'); }
}

registerSingleton(ICloudHostService, ElectronCloudHostService, InstantiationType.Delayed);
