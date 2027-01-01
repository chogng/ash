import { createRequire } from 'node:module';
import { disposableTimeout } from '../../../base/common/async.js';
import { Disposable, toDisposable } from '../../../base/common/lifecycle.js';
import { isWindows } from '../../../base/common/platform.js';
import { IEnvironmentMainService } from '../../environment/electron-main/environmentMainService.js';
import { ILogService } from '../../log/common/log.js';
import { IURLService } from '../common/url.js';
import { parseProtocolUrl, type IProtocolUrl } from './url.js';

export interface IElectronURLAppHost {
	on(event: 'open-url', listener: (event: { preventDefault(): void; }, url: string) => void): unknown;
	removeListener(event: 'open-url', listener: (event: { preventDefault(): void; }, url: string) => void): unknown;
	setAsDefaultProtocolClient?(protocol: string, path?: string, args?: string[]): boolean;
}

export interface ElectronURLListenerOptions {
	readonly initialProtocolUrls?: readonly IProtocolUrl[];
	readonly onError?: (error: unknown) => void;
	readonly appHost?: IElectronURLAppHost;
	readonly retryDelayMs?: number;
	readonly maxRetries?: number;
}

function loadElectronApp(): IElectronURLAppHost {
	return (createRequire(import.meta.url)('electron') as typeof import('electron')).app;
}

/** Listens for OS protocol URLs, buffers startup URLs until flushed, and routes them through IURLService. */
export class ElectronURLListener extends Disposable {
	private uris: IProtocolUrl[];
	private ready = false;
	private retryCount = 0;
	private readonly retryDelayMs: number;
	private readonly maxRetries: number;
	private readonly onError: (error: unknown) => void;

	constructor(
		options: ElectronURLListenerOptions,
		@IURLService private readonly urlService: IURLService,
		@IEnvironmentMainService environmentMainService: IEnvironmentMainService,
		@ILogService private readonly logService: ILogService,
	) {
		super();
		this.uris = [...(options.initialProtocolUrls ?? [])];
		this.retryDelayMs = options.retryDelayMs ?? 500;
		this.maxRetries = options.maxRetries ?? 10;
		this.onError = options.onError ?? (error => this.logService.error('url', 'Failed to handle protocol URL', error));

		const appHost = options.appHost ?? loadElectronApp();
		// Packaged non-portable Windows installs register the protocol handler for OS callbacks.
		if (isWindows && environmentMainService.isBuilt && !environmentMainService.isPortable) {
			appHost.setAsDefaultProtocolClient?.(environmentMainService.urlProtocol, process.execPath, ['--open-url', '--']);
		}

		const onOpenUrl = (event: { preventDefault(): void; }, rawUrl: string): void => {
			event.preventDefault();
			const parsed = parseProtocolUrl(rawUrl);
			if (!parsed) return;
			if (!this.ready) {
				this.uris.push(parsed);
				return;
			}
			void this.urlService.open(parsed.uri, { originalUrl: parsed.originalUrl }).catch(this.onError);
		};
		appHost.on('open-url', onOpenUrl);
		this._register(toDisposable(() => appHost.removeListener('open-url', onOpenUrl)));
	}

	public async flush(): Promise<void> {
		this.ready = true;
		if (this.isDisposed || this.uris.length === 0) return;
		if (this.retryCount++ > this.maxRetries) {
			this.logService.trace('url', 'ElectronURLListener gave up flushing initial URLs after max retries');
			this.uris = [];
			return;
		}
		const pending = this.uris.splice(0);
		const unhandled: IProtocolUrl[] = [];
		for (const item of pending) {
			if (this.isDisposed) return;
			try {
				const handled = await this.urlService.open(item.uri, { originalUrl: item.originalUrl });
				if (!handled) {
					unhandled.push(item);
				}
			} catch (error) {
				this.onError(error);
			}
		}
		if (unhandled.length === 0 || this.isDisposed) return;
		this.uris.unshift(...unhandled);
		disposableTimeout(() => { void this.flush(); }, this.retryDelayMs, this._store);
	}
}
