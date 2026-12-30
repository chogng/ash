import { Emitter } from '../../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { IExtensionHostDebugService, type DevelopmentEvent, type DevelopmentLaunch, type DevelopmentRequest } from '../../../../platform/debug/common/extensionHostDebug.js';
import { DEVELOPMENT_EVENT, DEVELOPMENT_LAUNCH, DEVELOPMENT_PROJECT, DEVELOPMENT_RELOAD, DEVELOPMENT_REPORT, DEVELOPMENT_REQUEST, DEVELOPMENT_STOP, validateDevelopmentEvent, validateDevelopmentLaunch } from '../../../../platform/debug/common/extensionHostDebugIpc.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { invoke, subscribe } from '../../../../platform/ipc/electron-browser/rendererIpc.js';

class ExtensionHostDebugService extends Disposable implements IExtensionHostDebugService {
	declare readonly _serviceBrand: undefined;
	private readonly events = this._register(new Emitter<DevelopmentEvent>());
	readonly onDidReceiveEvent = this.events.event;
	private readonly reloads = this._register(new Emitter<string>());
	readonly onReload = this.reloads.event;

	constructor() {
		super();
		const events = subscribe<unknown>(DEVELOPMENT_EVENT, value => this.events.fire(validateDevelopmentEvent(value)));
		const reloads = subscribe<unknown>(DEVELOPMENT_RELOAD, id => {
			if (typeof id === 'string') this.reloads.fire(id);
		});
		this._register(toDisposable(() => events.dispose()));
		this._register(toDisposable(() => reloads.dispose()));
	}

	openExtensionDevelopmentHostWindow(project: DevelopmentLaunch): Promise<void> {
		return invoke(DEVELOPMENT_LAUNCH, project);
	}

	request(request: DevelopmentRequest): Promise<unknown> {
		return invoke(DEVELOPMENT_REQUEST, request);
	}

	close(sessionId: string): Promise<void> {
		return invoke(DEVELOPMENT_STOP, sessionId);
	}

	async getDevelopmentProject(): Promise<DevelopmentLaunch | undefined> {
		const value = await invoke<unknown>(DEVELOPMENT_PROJECT);
		return value === undefined ? undefined : validateDevelopmentLaunch(value);
	}

	report(event: DevelopmentEvent): Promise<void> {
		return invoke(DEVELOPMENT_REPORT, event);
	}
}

registerSingleton(IExtensionHostDebugService, ExtensionHostDebugService, InstantiationType.Delayed);
