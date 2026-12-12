import { readFile } from 'node:fs/promises';
import { CODEX_CREDENTIAL_SERVICE, WEB_CREDENTIAL_SERVICE } from '../../../../../../.build/protocol/typescript/chatgpt-web/HostCredentials.js';
import { join } from 'node:path';
import { app, session } from 'electron/main';
import { Disposable, toDisposable, type DisposableStore } from '../../../../base/common/lifecycle.js';
import type { IChannelServer, IServerChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { createAppServerDaemonLauncher } from '../../../../platform/app-server-daemon/electron-main/appServerDaemonLauncher.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import type { AgentsWindowMainContext, AgentsWindowMainContribution, AgentsWindowMainContributionFactory } from '../../../electron-main/agentsWindowMainContribution.js';
import { chatGPTNativeTransportChannel, chatGPTTransportChannel } from '../common/chatGPTTransport.js';
import { ChatGPTRecentHistoryGate } from './chatGPTRecentHistoryGate.js';
import { ChatGPTAuthentication } from './chatGPTAuthentication.js';
import { ChatGPTTransport, type ChatGPTTransportOptions } from './chatGPTTransport.js';
import { ChatGPTVerificationRuntime } from './chatGPTVerificationRuntime.js';

/** Registers the desktop adapter and binds its transport to each Agents window's lifetime. */
class ChatGPTMain extends Disposable implements AgentsWindowMainContribution {
	private recentHistoryGate: ChatGPTRecentHistoryGate | undefined;
	private readonly channels = new Map<string, ReadonlyMap<string, IServerChannel<string>>>();

	constructor(
		ipc: IChannelServer<string>,
		private readonly options: AgentsWindowMainContext,
		@IInstantiationService private readonly instantiation: IInstantiationService,
	) {
		super();
		for (const channel of [chatGPTTransportChannel, chatGPTNativeTransportChannel]) {
			ipc.registerChannel(channel, {
				call: (context, command, arg) => this.getWindowChannel(context, channel).call(context, command, arg),
				listen: (context, event, arg) => this.getWindowChannel(context, channel).listen(context, event, arg),
			});
		}
	}

	attachWindow(windowId: number, resources: DisposableStore): void {
		const context = `window:${windowId}`;
		this.channels.set(context, new Map([
			[chatGPTTransportChannel, this.createChannel(resources, 'web')],
			[chatGPTNativeTransportChannel, this.createChannel(resources, 'codex')],
		]));
		resources.add(toDisposable(() => this.channels.delete(context)));
	}

	private createChannel(resources: DisposableStore, source: 'web' | 'codex'): IServerChannel<string> {
		const connection = this.options.appServerEnabled ? createAppServerDaemonLauncher({
			packageLocation: { appPath: app.getAppPath(), expectedVersion: app.getVersion(), isPackaged: app.isPackaged, platform: process.platform, resourcesPath: process.resourcesPath },
			sourceEnvironment: process.env, profileRoot: this.options.profileRoot, electronExecutable: process.execPath, role: 'native-service',
			nativeServiceId: source === 'codex' ? CODEX_CREDENTIAL_SERVICE : WEB_CREDENTIAL_SERVICE,
		}) : undefined;
		if (connection) resources.add(connection.launcher);
		const authentication = resources.add(new ChatGPTAuthentication(connection ? { enabled: true, launcher: connection.launcher } : { enabled: false }));
		if (connection?.generationFile) {
			resources.add(this.options.registerDevelopmentConnection(connection.generationFile, connection.launcher, authentication));
		}
		const transport = resources.add(this.instantiation.createInstance(ChatGPTTransport, {
			authentication,
			native: source === 'codex',
			recentHistoryGate: this.recentHistoryGate ??= this._register(this.instantiation.createInstance(ChatGPTRecentHistoryGate)),
			readVerificationScript: signal => this.readVerificationScript(signal),
			createRuntime: prepareRequestHeaders => new ChatGPTVerificationRuntime(prepareRequestHeaders),
		} satisfies ChatGPTTransportOptions));
		return transport.getChannel();
	}

	private getWindowChannel(context: string, name: string): IServerChannel<string> {
		const channel = this.channels.get(context)?.get(name);
		if (!channel) throw new Error('ChatGPT is unavailable in this window');
		return channel;
	}

	private async readVerificationScript(signal: AbortSignal): Promise<string> {
		const devURL = process.env.ASH_RENDERER_URL;
		if (devURL) {
			const response = await session.defaultSession.fetch(new URL('browser/chatgpt/verification.js', devURL).href, { signal });
			if (!response.ok) throw new Error('ChatGPT verification script is unavailable');
			return response.text();
		}
		return readFile(join(this.options.rendererRoot, 'browser/chatgpt/verification.js'), { encoding: 'utf8', signal });
	}
}

export const createAgentsWindowContribution: AgentsWindowMainContributionFactory = (instantiation, ipc, context) =>
	instantiation.createInstance(ChatGPTMain, ipc, context);
