/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { browserEnvironment } from '../../../../../editor/test/browser/testEditorDom.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { ChatWidgetService } from '../../../chat/browser/widget/chatWidgetService.js';
import { sessionResource } from '../../../../services/sessions/common/session.js';
import { SessionHostService } from '../../browser/sessionHostService.js';
import type { ISessionHost } from '../../../../services/sessions/browser/sessionHost.js';
import type { ISession } from '../../../../services/sessions/common/session.js';
import { Emitter } from '../../../../../base/common/event.js';
import { constObservable, observableValue } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import type { IChatWidget } from '../../../chat/browser/chat.js';
import { MainWindowSessionPortsService, FocusedChatSessionPortsService, SessionPortsService } from '../../browser/sessionPorts/sessionPortsService.js';
import { supportsSessionDesktopPreview, type ISessionPortItem, type ISessionPorts, type ISessionPortsProvider, type SessionPortOperationResult, type SessionPortsState, type SessionDesktopSupport } from '../../../../services/sessions/common/sessionPorts.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { WorkbenchViewRegistry } from '../../../../common/views.js';
import { registerSessionPortsView } from '../../browser/sessionPorts/sessionPorts.contribution.js';
import { parseSessionPort, SESSION_PORTS_VIEW_ID, SessionPortsCommandId } from '../../common/sessionPorts.js';

class TestSessionPorts implements ISessionPorts {
	readonly state = observableValue<SessionPortsState>(this, { kind: 'loading' });
	readonly busy = constObservable(false);

	constructor(readonly id: string, private readonly _calls: string[]) { }

	refresh(): void {
		this._calls.push(`refresh ${this.id}`);
	}

	forwardPort(): Promise<SessionPortOperationResult<ISessionPortItem>> {
		throw new Error('Not implemented');
	}

	stopForwardingPort(): Promise<SessionPortOperationResult<void>> {
		throw new Error('Not implemented');
	}
}

/** A provider that knows the ports of the sessions in its map. */
function testProvider(portsBySession: ReadonlyMap<URI, ISessionPorts>): ISessionPortsProvider {
	const byResource = new Map([...portsBySession].map(([resource, ports]) => [resource.toString(), ports]));
	return { getPorts: (resource: URI) => byResource.get(resource.toString()) };
}

suite('SessionPortsService', () => {
	test('reads the ports once each time a session opens, from the first provider that has them', () => {
		using store = new DisposableStore();
		const calls: string[] = [];
		const machineA = new TestSessionPorts('machine-a', calls);
		const machineB = new TestSessionPorts('machine-b', calls);
		const [first, second, third] = ['first', 'second', 'third'].map(name => URI.from({ scheme: 'test-session', path: `/${name}` }));
		const current = observableValue<URI | undefined>('current', undefined);
		const service = store.add(new SessionPortsService(current));
		const preferred = service.registerProvider(testProvider(new Map([[first, machineA], [second, machineA]])));
		store.add(service.registerProvider(testProvider(new Map([[first, machineB], [third, machineB]]))));
		const step = (resource: URI | undefined) => {
			current.set(resource, undefined);
			return { calls: calls.splice(0), current: service.current.get()?.id };
		};

		const noSession = step(undefined);
		const opened = step(first);
		const unchanged = step(URI.parse(first.toString()));
		const sameMachine = step(second);
		const otherMachine = step(third);
		const reopened = step(first);
		preferred.dispose();
		const fallback = { calls: calls.splice(0), current: service.current.get()?.id };
		const noPorts = step(second);
		const closed = step(undefined);

		assert.deepStrictEqual({ noSession, opened, unchanged, sameMachine, otherMachine, reopened, fallback, noPorts, closed }, {
			noSession: { calls: [], current: undefined },
			opened: { calls: ['refresh machine-a'], current: 'machine-a' },
			unchanged: { calls: [], current: 'machine-a' },
			sameMachine: { calls: ['refresh machine-a'], current: 'machine-a' },
			otherMachine: { calls: ['refresh machine-b'], current: 'machine-b' },
			reopened: { calls: ['refresh machine-a'], current: 'machine-a' },
			fallback: { calls: ['refresh machine-b'], current: 'machine-b' },
			noPorts: { calls: [], current: undefined },
			closed: { calls: [], current: undefined },
		});
	});

	test('the main window follows the grid across host registration and removal', () => {
		using store = new DisposableStore();
		const hosts = new SessionHostService();
		const service = store.add(new MainWindowSessionPortsService(hosts));
		const calls: string[] = [];
		const resource = sessionResource('session', 'one');
		const ports = new TestSessionPorts('machine', calls);
		store.add(service.registerProvider(testProvider(new Map([[resource, ports]]))));
		const session = observableValue<ISession | undefined>('session', { resource } as ISession);
		const host: ISessionHost = {
			_serviceBrand: undefined,
			id: 'editor', kind: 'editor', session, content: constObservable({ kind: 'empty' }),
			selection: constObservable(undefined), chat: constObservable(undefined), chatResource: constObservable(undefined),
		};
		store.add(hosts.registerHost(host));
		assert.equal(service.current.get(), undefined);
		const grid = store.add(hosts.registerHost({ ...host, id: 'grid', kind: 'mainWindow' }));
		assert.equal(service.current.get(), ports);
		session.set(undefined, undefined);
		assert.equal(service.current.get(), undefined);
		session.set({ resource } as ISession, undefined);
		grid.dispose();
		assert.equal(service.current.get(), undefined);
		assert.deepEqual(calls, ['refresh machine', 'refresh machine']);
	});

	test('editor follows focus, session changes, visibility and removal without refreshing on composer updates', () => {
		using store = new DisposableStore();
		const widgets = store.add(new ChatWidgetService(store.add(new ContextKeyService())));
		const service = store.add(new FocusedChatSessionPortsService(widgets));
		const calls: string[] = [];
		const ports = new TestSessionPorts('sandbox', calls);
		const resource = sessionResource('session', 'remote/one');
		store.add(service.registerProvider(testProvider(new Map([[resource, ports]]))));
		const { window } = browserEnvironment;
		const createWidget = (sessionId: string) => {
			const changed = store.add(new Emitter<void>());
			const visibility = store.add(new Emitter<void>());
			const domNode = window.document.createElement('div');
			const widget = { sessionId, visible: true, domNode, input: {}, onDidChangeVisibility: visibility.event, onDidChangeViewModel: changed.event };
			const registration = store.add(widgets.register(widget as unknown as IChatWidget));
			return { widget, changed, visibility, registration, focus: () => domNode.dispatchEvent(new window.Event('focusin')) };
		};
		const remote = createWidget('remote/one');
		const local = createWidget('local');
		assert.equal(service.current.get(), undefined);
		remote.focus();
		assert.equal(service.current.get(), ports);
		remote.changed.fire();
		local.changed.fire();
		assert.deepEqual(calls, ['refresh sandbox']);
		local.focus();
		assert.equal(service.current.get(), undefined);
		assert.equal(service.getPorts(resource, undefined), ports);
		local.widget.sessionId = 'remote/one';
		local.changed.fire();
		assert.equal(service.current.get(), ports);
		local.widget.visible = false;
		local.visibility.fire();
		assert.equal(service.current.get(), undefined);
		local.widget.visible = true;
		local.visibility.fire();
		assert.equal(service.current.get(), ports);
		local.registration.dispose();
		assert.equal(service.current.get(), undefined);
		assert.deepEqual(calls, ['refresh sandbox', 'refresh sandbox', 'refresh sandbox']);
	});

	test('desktop preview requires a capable provider and available forwarding', () => {
		const desktopSupport = observableValue<SessionDesktopSupport | undefined>('support', undefined);
		const ports = Object.assign(new TestSessionPorts('sandbox', []), { desktopSupport });
		assert.equal(supportsSessionDesktopPreview(undefined, undefined), false);
		for (const support of [undefined, 'loading', 'error', 'preview', 'control'] as const) {
			desktopSupport.set(support, undefined);
			assert.equal(supportsSessionDesktopPreview(ports, undefined), support === 'preview' || support === 'control');
		}
		ports.state.set({ kind: 'unavailable' }, undefined);
		assert.equal(supportsSessionDesktopPreview(ports, undefined), false);
	});

	test('registers the session Ports view and all row commands', () => {
		using registry = new WorkbenchViewRegistry();
		registerSessionPortsView(registry);
		assert.ok(registry.getView(SESSION_PORTS_VIEW_ID)?.when);
		for (const command of [SessionPortsCommandId.Forward, SessionPortsCommandId.Refresh, SessionPortsCommandId.OpenInBrowser,
		SessionPortsCommandId.CopyAddress, SessionPortsCommandId.StopForwarding]) {
			assert.ok(CommandsRegistry.getCommand(command), command);
		}
	});

	test('parses a port that can be forwarded', () => {
		const values = ['3030', ' 80 ', '1', '65535', '0', '65536', '-1', '30.5', '1e3', '080x', ''];
		assert.deepStrictEqual(values.map(value => parseSessionPort(value)), [3030, 80, 1, 65535, undefined, undefined, undefined, undefined, undefined, undefined, undefined]);
	});
});
