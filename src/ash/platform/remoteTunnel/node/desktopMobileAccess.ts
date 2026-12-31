import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import { lstat, mkdir } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import * as protocol from '../../../../../.build/protocol/typescript/WebProtocolDecoder.js';
import { Emitter, Event } from '../../../base/common/event.js';
import { Disposable, DisposableStore, toDisposable } from '../../../base/common/lifecycle.js';
import { isRecord } from '../../../base/common/types.js';
import { localize } from '../../../nls.js';
import type { IServerChannel } from '../../../base/parts/ipc/common/ipc.js';
import { parseMobileRelay, type MobileAccessStatus, type MobileRelay } from '../common/mobileAccess.js';
import { connectCloudMobileTunnel } from './cloudMobileTunnel.js';
import type { TunnelProcessCoordinator, TunnelProcessConnectionState } from './tunnelProcessCoordinator.js';
import { createMobileWebGateway, mobileAccessLifetime, mobileWebOrigin, mobileWebSettings } from './mobileWeb.js';

export interface DesktopMobileHost {
	readonly root: string;
	readonly createRoot: boolean;
	attach(assets: string, signal: AbortSignal): Promise<ChildProcessWithoutNullStreams>;
	readonly onDidRetire: Event<unknown>;
	confirm(origin: string, relay?: MobileRelay | 'cloud'): Promise<boolean>;
	selectCertificate(kind: 'cert' | 'key'): Promise<string | undefined>;
}

interface Lease {
	readonly owner: string;
	readonly resources: DisposableStore;
	status: MobileAccessStatus;
}

/** One invitation per application. Only its owning window can read the ticket or retire the lease. */
export class DesktopMobileAccess extends Disposable implements IServerChannel<string> {
	private lease?: Lease;
	private readonly changes = this._register(new Emitter<void>());

	constructor(
		private readonly assets: string,
		private readonly resolveHost: (context: string) => DesktopMobileHost | undefined,
		private readonly settings = process.env,
		private readonly tunnels?: Pick<TunnelProcessCoordinator, 'connectMobileTunnel'>,
		private readonly cloudOrigin?: string,
	) {
		super();
		this._register(toDisposable(() => this.stop()));
	}

	listen<T>(_context: string, event: string): Event<T> {
		if (event !== 'onDidChange') throw new Error('Unknown mobile access event');
		return this.changes.event as Event<T>;
	}

	async call<T>(context: string, command: string, arg?: unknown): Promise<T> {
		this.assertNotDisposed();
		if (command === 'startHttps' || command === 'startTunnel') {
			const relay = command === 'startTunnel' && isRecord(arg) && Object.keys(arg).length === 2 ? parseMobileRelay(arg.relay) : undefined;
			if (command === 'startTunnel' && !relay) throw new TypeError('Expected an SSH relay alias and HTTPS origin');
			const origin = relay && isRecord(arg) ? arg.origin : arg;
			if (typeof origin !== 'string' || origin.length > 512 || mobileWebOrigin(origin).protocol !== 'https:') throw new TypeError('Expected an HTTPS origin');
			if (!this.lease) await this.start(context, origin, relay);
			return this.status(context) as T;
		}
		if (arg !== undefined) throw new TypeError('Mobile access takes no arguments');
		if (command === 'status') return this.status(context) as T;
		if (command === 'stop') {
			if (this.lease?.owner === context) this.stop();
		} else if (command === 'startCloud') {
			if (!this.cloudOrigin || mobileWebOrigin(this.cloudOrigin).protocol !== 'https:') throw new Error('Ash Cloud phone service unavailable');
			if (!this.lease) await this.start(context, this.cloudOrigin, 'cloud');
		} else if (command === 'start') {
			if (!this.lease) {
				const relay = parseMobileRelay(this.settings.ASH_MOBILE_RELAY);
				if (this.settings.ASH_MOBILE_RELAY !== undefined && !relay) throw new TypeError('Invalid ASH_MOBILE_RELAY');
				await this.start(context, undefined, relay);
			}
		} else throw new Error('Unknown mobile access command');
		return this.status(context) as T;
	}

	private status(context: string): MobileAccessStatus {
		if (!this.lease) return { state: 'inactive', ...(this.cloudOrigin && { cloud: true }), configured: !!this.settings.ASH_MOBILE_ORIGIN?.startsWith('https://') || this.settings.ASH_MOBILE_RELAY !== undefined };
		return this.lease.owner === context ? this.lease.status : { state: 'otherWindow' };
	}

	private stop(): void {
		const lease = this.lease;
		if (!lease) return;
		this.lease = undefined;
		lease.resources.dispose();
		this.changes.fire();
	}

	private async start(context: string, httpsOrigin?: string, via?: MobileRelay | 'cloud'): Promise<void> {
		const cloud = via === 'cloud';
		const relay = via === 'cloud' ? undefined : via;
		const host = this.resolveHost(context);
		if (!host) throw new Error(localize({ bundle: 'ash.workbench', key: 'mobileAccess.unavailable' }, 'Open a local Ash window with at most one folder and a running App Server.'));
		const origin = mobileWebOrigin(httpsOrigin ?? this.settings.ASH_MOBILE_ORIGIN ?? 'http://127.0.0.1:5175');
		if (relay && (origin.protocol !== 'https:' || !this.tunnels)) throw new Error(localize({ bundle: 'ash.workbench', key: 'mobileAccess.relayOrigin' }, 'Phone tunnels require a public HTTPS origin.'));
		const resources = new DisposableStore();
		const lease: Lease = this.lease = { owner: context, resources, status: { state: 'starting' } };
		const stop = () => { if (this.lease === lease) this.stop(); };
		resources.add(host.onDidRetire(stop));
		try {
			if (!await host.confirm(origin.origin, via) || resources.isDisposed) { stop(); return; }
			let settings = this.settings;
			if (httpsOrigin && !via) {
				// Only the native file picker can supply TLS paths. Neither the key nor
				// its location crosses into the renderer.
				const cert = await host.selectCertificate('cert');
				if (!cert || resources.isDisposed) { stop(); return; }
				const key = await host.selectCertificate('key');
				if (!key || resources.isDisposed) { stop(); return; }
				settings = { ASH_MOBILE_ORIGIN: httpsOrigin, ASH_MOBILE_CERT: cert, ASH_MOBILE_KEY: key };
			}
			const tls = cloud ? undefined : relay ? 'ssh-relay' : (await mobileWebSettings(settings)).tls;
			if (resources.isDisposed) return;
			// A folderless Agent Window still needs a stable Web workspace. Never
			// discard files the phone creates when its connection ends.
			const root = host.root;
			if (host.createRoot) {
				await mkdir(root, { recursive: true, mode: 0o700 });
				if (!(await lstat(root)).isDirectory()) throw new Error('Invalid phone workspace');
			}
			if (resources.isDisposed) return;
			const abort = new AbortController();
			resources.add(toDisposable(() => abort.abort()));
			const child = await host.attach(this.assets, abort.signal);
			child.stderr.resume();
			child.stdin.on('error', () => { /* The child may have already exited. */ });
			resources.add(toDisposable(() => {
				child.stdin.end();
				if (child.exitCode !== null || child.signalCode !== null) return;
				const kill = setTimeout(() => child.kill(), 5_000);
				kill.unref();
				child.once('close', () => clearTimeout(kill));
			}));
			const lines = createInterface({ input: child.stdout });
			const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(20_000)]);
			const [line] = await Promise.race([
				once(lines, 'line', { signal }),
				once(child, 'close', { signal }).then(() => { throw new Error('Desktop App Server unavailable'); }),
			]);
			lines.close();
			child.stdout.resume();
			signal.throwIfAborted();
			if (child.exitCode !== null || child.signalCode !== null) throw new Error('Desktop App Server unavailable');
			child.once('close', stop);
			if (typeof line !== 'string' || line.length > 16_384) throw new Error('Invalid desktop listener');
			const info = protocol.decodeWebListenInfo(JSON.parse(line));
			const expires = Date.now() + mobileAccessLifetime;
			let paired = false;
			let timeout = setTimeout(stop, 5 * 60_000);
			resources.add(toDisposable(() => clearTimeout(timeout)));
			let link: URL;
			const publish = () => {
				if (resources.isDisposed) return;
				lease.status = paired ? { state: 'paired', ...(cloud && { encrypted: true as const }) } : { state: 'pairing', link: link.href };
				this.changes.fire();
			};
			const onPaired = () => {
				paired = true;
				clearTimeout(timeout);
				timeout = setTimeout(stop, Math.max(0, expires - Date.now()));
				publish();
			};
			const onState = (state: TunnelProcessConnectionState) => {
				if (resources.isDisposed) return;
				if (state === 'disconnected') { stop(); return; }
				if (state === 'connected') { publish(); return; }
				lease.status = { state: 'reconnecting' };
				this.changes.fire();
			};
			if (cloud) {
				link = await connectCloudMobileTunnel(origin, info, abort.signal, onPaired, onState);
			} else {
				const gateway = createMobileWebGateway(protocol, info, origin, tls, onPaired);
				resources.add(toDisposable(() => gateway.close()));
				link = gateway.link;
				const bind = relay ? { port: 0, host: '127.0.0.1' } : { port: Number(origin.port || 443), host: origin.hostname.replace(/^\[|\]$/g, '') };
				gateway.server.listen({ ...bind, signal: abort.signal });
				await once(gateway.server, 'listening', { signal });
				if (relay) {
					const address = gateway.server.address();
					if (!address || typeof address === 'string' || !this.tunnels) throw new Error('No phone gateway');
					await this.tunnels.connectMobileTunnel(relay, address.port, abort.signal, gateway.verifyRelay, onState);
				}
			}
			publish();
		} catch (error) {
			if (resources.isDisposed) return;
			stop();
			if (cloud) throw new Error(localize({ bundle: 'ash.workbench', key: 'mobileAccess.cloudFailed' }, 'Could not connect to the Ash Cloud phone service. Check the network and try again.'));
			if (relay) throw new Error(localize({ bundle: 'ash.workbench', key: 'mobileAccess.relayFailed' }, 'Could not verify the phone tunnel. Check SSH access, the reverse port and the HTTPS proxy settings.'));
			// Node errors can contain certificate paths. Keep them in the main process.
			if ((error as NodeJS.ErrnoException).code === 'EADDRINUSE') {
				throw new Error(localize({ bundle: 'ash.workbench', key: 'mobileAccess.busy' }, 'The phone access port is already in use. Choose another port or stop the other listener.'));
			}
			throw new Error(localize({ bundle: 'ash.workbench', key: 'mobileAccess.failed' }, 'Could not start phone access. Check the desktop connection, address and certificate settings.'));
		}
	}
}
