import assert from 'node:assert/strict';
import { test } from 'mocha';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Event } from '../../../../../base/common/event.js';
import { observableValue } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { CloudSandboxPortForwardingEnabledSettingId, CloudSandboxRequestError, type ICloudSandboxApiService } from '../../../../../platform/agentHost/common/cloudSandboxAgentHost.js';
import { type ICloudSandboxPortRelayService, parseCloudSandboxPortRelayTarget } from '../../../../../platform/agentHost/common/cloudSandboxPortRelay.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { InMemoryConfigurationService } from '../../../../../platform/configuration/common/inMemoryConfigurationService.js';
import { createDisconnectedGitHubService } from '../../../../../platform/github/browser/appServerGitHubService.js';
import { IGitHubService } from '../../../../../platform/github/common/githubService.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { ConsoleLogger, ILogService } from '../../../../../platform/log/common/log.js';
import { SessionPortsService } from '../../browser/sessionPorts/sessionPortsService.js';
import { SessionsProvidersService } from '../../browser/sessionsProvidersService.js';
import type { ISessionsProvider } from '../../common/sessionsProvider.js';
import { CloudSandboxPortsContribution } from '../../providers/remoteAgentHost/browser/cloudSandboxPorts.contribution.js';
import { CloudSandboxPortsProvider } from '../../providers/remoteAgentHost/browser/cloudSandboxPorts.js';
import '../../browser/sessionPorts/sessionDesktop.contribution.js';

const resource = URI.parse('ash-agent-session:/session/test');
const address = (port: number) => 'https://de305d54-75b4-431b-adb2-eb6b9e546014--' + port + '.west.adcproxy.io';
const tick = () => new Promise<void>(resolve => setTimeout(resolve, 0));

function backend(overrides: Partial<ICloudSandboxApiService> = {}): ICloudSandboxApiService {
	return {
		_serviceBrand: undefined,
		async getEnvironment(id) { return { id, capabilities: { features: ['desktop-control', 'desktop-preview'] } }; },
		async listPorts() { return [6081, 6080].map(port => ({ port, url: address(port) })); },
		async forwardPort(_, port) { return { port, url: address(port) }; },
		async stopForwardingPort() { },
		...overrides,
	};
}

test('sandbox registration tracks the provider lifetime and forwarding switch', async () => {
	using configuration = new InMemoryConfigurationService();
	using services = new InstantiationService();
	services.registerInstance(IConfigurationService, configuration);
	services.registerInstance(ILogService, new ConsoleLogger());
	services.registerInstance(IGitHubService, {
		...createDisconnectedGitHubService(), createCloudSandbox: (id: string) => {
			assert.equal(id, 'account');
			return { api: backend() };
		}
	});
	using providers = new SessionsProvidersService();
	using ports = new SessionPortsService(observableValue('session', resource));
	using contribution = new CloudSandboxPortsContribution(providers, ports, services);
	const provider = {
		id: 'sandbox', onDidChangeSessions: Event.None,
		getSession: () => ({ providerId: 'sandbox' }),
		cloudSandbox: { accountId: 'account', getEnvironmentId: () => 'environment' },
	} as unknown as ISessionsProvider;
	using registration = providers.registerProvider(provider);
	assert.equal(ports.current.get(), undefined);
	await configuration.updateValue(CloudSandboxPortForwardingEnabledSettingId, true);
	await tick();
	const machine = ports.current.get();
	assert.ok(machine);
	assert.equal(machine, ports.getPorts(URI.parse('ash-agent-session:/session/other'), undefined));
	assert.equal(machine.desktopSupport, undefined);
	const state = machine.state.get();
	assert.equal(state.kind, 'loaded');
	assert.deepEqual(state.ports.map(item => item.port), [6080, 6081]);
	await configuration.updateValue(CloudSandboxPortForwardingEnabledSettingId, false);
	assert.equal(ports.current.get(), undefined);
	assert.equal((await machine.forwardPort(3000)).kind, 'cancelled');
	await configuration.updateValue(CloudSandboxPortForwardingEnabledSettingId, true);
	assert.notEqual(ports.current.get(), machine);
	registration.dispose();
	assert.equal(ports.current.get(), undefined);
});

test('mutations serialize per port and uncertain results cause a fresh read', async () => {
	using configuration = new InMemoryConfigurationService();
	await configuration.updateValue(CloudSandboxPortForwardingEnabledSettingId, true);
	const calls: string[] = [];
	let release!: () => void;
	const pending = new Promise<void>(resolve => { release = resolve; });
	const api = backend({
		async listPorts() { calls.push('list'); return []; },
		async forwardPort(_, port) {
			calls.push('start ' + port);
			if (port === 3000) await pending;
			return { port, url: address(port) };
		},
		async stopForwardingPort(_, port) {
			calls.push('stop ' + port);
			throw new CloudSandboxRequestError(503, 'unconfirmed', undefined, undefined, 'indeterminate');
		},
	});
	using adapter = new CloudSandboxPortsProvider(undefined, api, () => 'one', configuration, new ConsoleLogger());
	const machine = adapter.getPorts(resource, undefined)!;
	machine.refresh();
	await tick();
	const start = machine.forwardPort(3000);
	const stop = machine.stopForwardingPort(3000);
	await machine.forwardPort(3001);
	assert.deepEqual(calls, ['list', 'start 3000', 'start 3001']);
	assert.equal(machine.busy.get(), true);
	release();
	assert.equal((await start).kind, 'done');
	assert.equal((await stop).kind, 'uncertain');
	await tick();
	assert.deepEqual(calls.slice(-2), ['stop 3000', 'list']);
	assert.equal(machine.busy.get(), false);
});

test('only the expected sandbox origin can receive relay credentials and control must match preview', async () => {
	using configuration = new InMemoryConfigurationService();
	await configuration.updateValue(CloudSandboxPortForwardingEnabledSettingId, true);
	const opened: string[] = [];
	const closed: string[] = [];
	const relay: ICloudSandboxPortRelayService = {
		_serviceBrand: undefined,
		async open(request) {
			const id = 'test-relay';
			opened.push(id);
			assert.deepEqual(request, { environmentId: 'one', port: 6081, machine: 'de305d54-75b4-431b-adb2-eb6b9e546014.west' });
			return { kind: 'opened', id, url: 'ws://127.0.0.1:1234/once' };
		},
		async close(_, id) { closed.push(id); },
	};
	using adapter = new CloudSandboxPortsProvider(relay, backend(), () => 'one', configuration, new ConsoleLogger());
	const machine = adapter.getPorts(resource, undefined)!;
	machine.refresh();
	await tick();
	assert.equal(machine.desktopSupport?.get(), 'control');
	const preview = { portsId: 'one', port: 6080, url: address(6080) };
	const control = { portsId: 'one', port: 6081, url: address(6081) };
	for (const url of [address(6081) + '?token=x', address(6080), address(6081) + '.example.com', 'https://example.com']) {
		assert.equal(parseCloudSandboxPortRelayTarget(url, 6081), undefined);
	}
	const open = (url: string) => machine.openWebSocket!({ ...control, url }, ['binary'], CancellationToken.None, preview);
	assert.equal((await open(address(6081).replace('west', 'east'))).kind, 'failed');
	assert.equal(opened.length, 0);
	const result = await open(control.url);
	assert.equal(result.kind, 'done');
	result.value.dispose();
	result.value.dispose();
	assert.deepEqual(closed, opened);
	assert.equal(closed.length, 1);
});
