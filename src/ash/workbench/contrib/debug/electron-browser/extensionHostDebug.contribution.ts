import { CancellationError, isCancellationError } from '../../../../base/common/errors.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import type { IDebugAdapterProcessMessage, IDebugAdapterProcessReadResult } from '../../../../platform/debug/common/debugAdapterProcessService.js';
import { IExtensionHostDebugService, type DevelopmentLaunch } from '../../../../platform/debug/common/extensionHostDebug.js';
import { isPackagePath } from '../../../../platform/extensions/common/extensionValidator.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IWorkspaceTrustManagementService } from '../../../../platform/workspace/common/workspaceTrust.js';
import { registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IAdapterManager, IDebugService, type InlineDebugAdapter } from '../common/debug.js';

// A first Cargo build can outlive the extension command's 30 s deadline.
// Let the normal debug service own its task, cancellation and launch just as
// for F5. The caller only selects a target in a trusted local launch file.
CommandsRegistry.register('ash.extensions.runDevelopmentBuild', async (accessor, uri, target) => {
	const workspace = accessor.get(IWorkspaceContextService);
	const trust = accessor.get(IWorkspaceTrustManagementService);
	const folder = workspace.getWorkspace().folders.find(folder => folder.uri.toString() === uri);
	if (!folder || folder.uri.scheme !== 'file' || folder.uri.authority || !trust.isWorkspaceTrusted()) {
		throw new Error(localize('extensionDevelopment.folder', 'Open a trusted local folder to run an extension.'));
	}
	const debug = accessor.get(IDebugService);
	const notifications = accessor.get(INotificationService);
	const configurations = await debug.refresh();
	if (!trust.isWorkspaceTrusted() || workspace.getWorkspaceFolder(folder.uri)?.id !== folder.id) throw new CancellationError();
	const launch = configurations.find(config => config.dirId === folder.id && config.type === 'ashExtension' && config.request === 'launch'
		&& config.arguments.extensionPath === 'extension' && config.arguments.target === target && config.preLaunchTask && !config.adapterExplicit);
	if (!launch || (target !== 'ide' && target !== 'agents' && target !== 'both')) {
		throw new Error(localize('extensionDevelopment.missingBuild', 'Check the Ash extension target and preLaunchTask in .vscode/launch.json.'));
	}
	await debug.getConfigurationManager().selectConfiguration(launch);
	void debug.start(launch).catch(error => {
		if (!isCancellationError(error)) notifications.error(error instanceof Error ? error.message : String(error));
	});
});

class DevelopmentDebugContribution extends Disposable {
	constructor(
		@IInstantiationService instantiation: IInstantiationService,
		@IAdapterManager adapters: IAdapterManager,
		@IWorkspaceContextService workspace: IWorkspaceContextService,
		@IWorkspaceTrustManagementService trust: IWorkspaceTrustManagementService,
		@IFileService files: IFileService,
	) {
		super();
		this._register(adapters.registerFactories([{
			type: 'ashExtension',
			label: localize('extensionDevelopment.debug', 'Ash Extension'),
			sourceId: 'ash.extension-development',
			async createDebugAdapterDescriptor(configuration, signal, session) {
				const folder = workspace.getWorkspace().folders.find(entry => entry.id === configuration.dirId);
				const { target = 'agents', extensionPath = '.' } = configuration.arguments;
				if (configuration.request !== 'launch' || !folder || folder.uri.scheme !== 'file' || folder.uri.authority || !trust.isWorkspaceTrusted()) {
					throw new Error(localize('extensionDevelopment.folder', 'Open a trusted local folder to run an extension.'));
				}
				if (typeof extensionPath !== 'string' || !isPackagePath(extensionPath) || (target !== 'ide' && target !== 'agents' && target !== 'both')) {
					throw new Error(localize('extensionDevelopment.target', 'Use a relative extensionPath and select ide, agents or both as the target.'));
				}
				const manifest = URI.joinPath(folder.uri, extensionPath, '.ash-plugin', 'plugin.json');
				try {
					await files.stat(manifest);
				} catch {
					throw new Error(localize('extensionDevelopment.manifest', 'Cannot read the extension manifest at {0}.', manifest.fsPath));
				}
				if (signal.aborted || !trust.isWorkspaceTrusted()) throw new CancellationError();
				const launch: DevelopmentLaunch = { id: session.id, root: folder.uri.fsPath, path: extensionPath, target };
				return { inline: instantiation.createInstance(DevelopmentAdapter, launch), arguments: [] };
			},
		}]));
	}
}

registerWorkbenchContribution2('workbench.contrib.extensionDevelopment', DevelopmentDebugContribution, WorkbenchPhase.BlockRestore);

/** Inline DAP transport. The existing debug service owns F5, restart,
 * console output, pre-launch tasks and cancellation for all window targets. */
class DevelopmentAdapter extends Disposable implements InlineDebugAdapter {
	private readonly pending: IDebugAdapterProcessMessage[] = [];
	private nextSequence = 0;
	private attached = false;
	private launchPromise?: Promise<void>;
	private closing?: Promise<void>;

	constructor(
		private readonly project: DevelopmentLaunch,
		@IWorkspaceTrustManagementService private readonly trust: IWorkspaceTrustManagementService,
		@IExtensionHostDebugService private readonly debug: IExtensionHostDebugService,
	) {
		super();
		this._register(debug.onDidReceiveEvent(event => {
			if (event.id !== project.id) return;
			if (event.kind === 'exit') {
				this.event('terminated', {});
			} else if (event.kind === 'stopped') {
				this.attached = true;
				this.event('stopped', { reason: event.message, threadId: 1, allThreadsStopped: true });
			} else if (event.kind === 'continued') {
				this.event('continued', { threadId: 1, allThreadsContinued: true });
			} else if (event.kind === 'attached' || event.kind === 'detached') {
				this.attached = event.kind === 'attached';
				this.event('thread', { reason: this.attached ? 'started' : 'exited', threadId: 1 });
			} else {
				this.event('output', { category: event.kind === 'error' ? 'stderr' : 'console', output: event.message + '\n' });
			}
		}));
		this._register(trust.onDidChangeTrust(trusted => {
			if (!trusted) void this.stop();
		}));
	}

	private event(event: string, body: unknown): void {
		this.enqueue({ type: 'event', event, body });
	}

	private enqueue(message: Record<string, unknown>): void {
		const sequence = this.nextSequence++;
		this.pending.push({ sequence, message: { ...message, seq: sequence + 1 } });
	}

	async send(value: unknown): Promise<void> {
		const request = value as { type: string; command: string; seq: number; arguments?: { source?: { path?: string; }; breakpoints?: { line: number; }[]; frameId?: number; variablesReference?: number; }; };
		if (request.type !== 'request') return;
		const reply = (body: unknown) => this.enqueue({ type: 'response', command: request.command, request_seq: request.seq, success: true, body });
		const forward = async (result: Promise<unknown>, fallback?: unknown) => {
			try { reply(await result ?? fallback); }
			catch (error) {
				this.enqueue({ type: 'response', command: request.command, request_seq: request.seq, success: false, message: String(error) });
			}
		};
		const id = this.project.id;
		switch (request.command) {
			case 'initialize':
				reply({ supportsConfigurationDoneRequest: true, supportsTerminateRequest: true });
				break;
			case 'launch':
				if (this.launchPromise || this.closing || !this.trust.isWorkspaceTrusted()) throw new CancellationError();
				this.launchPromise = this.debug.openExtensionDevelopmentHostWindow(this.project);
				await this.launchPromise;
				reply({});
				this.event('initialized', {});
				this.event('output', { category: 'console', output: localize('extensionDevelopment.starting', 'Starting Ash in a temporary profile. Open the development window to review folder and plugin permissions.') + '\n' });
				break;
			case 'threads':
				reply({ threads: this.attached ? [{ id: 1, name: localize('extensionDevelopment.thread', 'Extension Host') }] : [] });
				break;
			case 'setBreakpoints': {
				const points = request.arguments?.breakpoints ?? [];
				const root = URI.joinPath(URI.file(this.project.root), this.project.path).path.replace(/\/$/, '') + '/';
				const source = URI.file(request.arguments?.source?.path ?? '').path;
				const path = source.slice(root.length);
				if (!source.startsWith(root) || !isPackagePath(path) || !/\.[cm]?[jt]s$/iu.test(path)) {
					const message = localize('extensionDevelopment.breakpoints', 'Choose a JavaScript or TypeScript file in the development package.');
					reply({ breakpoints: points.map(point => ({ verified: false, line: point.line, message })) });
					break;
				}
				await forward(this.debug.request({ id, command: 'setBreakpoints', path, lines: points.map(point => point.line) }),
					{ breakpoints: points.map(point => ({ verified: true, line: point.line })) });
				break;
			}
			case 'scopes': case 'variables':
				await forward(this.debug.request({ id, command: request.command, reference: request.arguments?.frameId ?? request.arguments?.variablesReference ?? 0 }));
				break;
			case 'stackTrace': case 'pause': case 'continue': case 'next': case 'stepIn': case 'stepOut':
				await forward(this.debug.request({ id, command: request.command }));
				break;
			case 'terminate':
			case 'disconnect':
				reply({});
				void this.stop();
				break;
			case 'configurationDone':
			case 'setExceptionBreakpoints':
			case 'cancel':
				reply({});
				break;
			default:
				this.enqueue({ type: 'response', command: request.command, request_seq: request.seq, success: false, message: localize('extensionDevelopment.unsupported', 'The development window does not support {0}.', request.command) });
		}
	}

	async read(afterSequence: number, maxMessages: number): Promise<IDebugAdapterProcessReadResult> {
		const messages = this.pending.splice(0, maxMessages);
		return { messages, nextSequence: afterSequence + messages.length, outputGap: false, stderr: '', exited: false, exitCode: null, protocolError: null };
	}

	private stop(): Promise<void> {
		return this.closing ??= (async () => {
			if (!this.launchPromise) return;
			await this.launchPromise.catch(() => undefined);
			await this.debug.close(this.project.id);
		})();
	}

	async close(): Promise<void> {
		this.dispose();
		await this.stop();
	}
}
