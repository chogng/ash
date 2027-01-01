import type { MessagePortMain } from 'electron/main';
import { Disposable, toDisposable, type DisposableStore, type IDisposable } from '../../../base/common/lifecycle.js';
import { Client as ElectronMainMessagePortClient } from '../../../base/parts/ipc/electron-main/ipc.mp.js';
import { createDecorator } from '../../instantiation/common/instantiation.js';
import { ILifecycleMainService } from '../../lifecycle/electron-main/lifecycleMainService.js';
import { UtilityProcess, type IUtilityProcessConfiguration } from '../../utilityProcess/electron-main/utilityProcess.js';

export interface ISharedProcess {
	readonly _serviceBrand: undefined;
	connect(context: string): MessagePortMain;
	createClient(context: string, disposables: DisposableStore, onClose?: () => void): ElectronMainMessagePortClient;
}

export const ISharedProcess = createDecorator<ISharedProcess>('sharedProcess');

export interface ISharedUtilityProcess extends IDisposable {
	connect(context: string): MessagePortMain;
}

export interface SharedProcessOptions extends IUtilityProcessConfiguration {
	readonly createUtilityProcess?: (configuration: IUtilityProcessConfiguration) => ISharedUtilityProcess;
}

/** Owns the lazily started shared utility process and its main-process MessagePort IPC clients. */
export class SharedProcess extends Disposable implements ISharedProcess {
	declare readonly _serviceBrand: undefined;

	private readonly process: ISharedUtilityProcess;

	constructor(
		options: SharedProcessOptions,
		@ILifecycleMainService lifecycleMainService: ILifecycleMainService,
	) {
		super();
		const { createUtilityProcess, ...configuration } = options;
		this.process = this._register<ISharedUtilityProcess>(createUtilityProcess
			? createUtilityProcess(configuration)
			: new UtilityProcess(configuration));
		this._register(lifecycleMainService.onWillShutdown(event => {
			event.join('sharedProcess', () => this.dispose());
		}));
	}

	public connect(context: string): MessagePortMain {
		this.assertNotDisposed();
		return this.process.connect(context);
	}

	public createClient(context: string, disposables: DisposableStore, onClose?: () => void): ElectronMainMessagePortClient {
		const port = this.connect(context);
		const client = disposables.add(new ElectronMainMessagePortClient(port, context));
		if (onClose) {
			port.once('close', onClose);
			disposables.add(toDisposable(() => port.removeListener('close', onClose)));
		}
		return client;
	}
}
