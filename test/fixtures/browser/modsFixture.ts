import { DeferredPromise } from '../../../src/ash/base/common/async.js';
import { DisposableStore, toDisposable } from '../../../src/ash/base/common/lifecycle.js';
import { URI } from '../../../src/ash/base/common/uri.js';
import type { ExtensionHostInvocationRequest, IExtensionHostApi, JsonValue } from '../../../src/ash/platform/extensions/common/extensionHostApi.js';
import type { ILogService } from '../../../src/ash/platform/log/common/log.js';
import { MainThreadMods } from '../../../src/ash/workbench/api/browser/mainThreadMods.js';
import { ChatSlashCommandService } from '../../../src/ash/workbench/contrib/chat/common/participants/chatSlashCommands.js';
import type { IModSurfaceService } from '../../../src/ash/workbench/services/extensions/browser/modSurface.js';
import type { IExtensionService } from '../../../src/ash/workbench/services/extensions/common/extensionService.js';

/** Two workers share a local Mod ID. Only the worker and its catalog are simulated. */
export function createModsFixture(service: IModSurfaceService, log: ILogService) {
	const lifetime = new DisposableStore();
	lifetime.add(service.registerSlot('host.inspector', (card, pane) => {
		const host = pane.ownerDocument.createElement('aside');
		host.className = 'test-mod-inspector';
		host.append(card);
		pane.prepend(host);
		return toDisposable(() => host.remove());
	}));
	const slash = lifetime.add(new ChatSlashCommandService());
	const owners = ['first', 'second'];
	const dismissed: string[] = [];
	const actions: string[] = [];
	const slots = new Map<string, string>();
	let buttons = [{ id: 'one', label: 'One' }, { id: 'two', label: 'Two' }];
	type Step = 'worker' | 'projects';
	let pause: { step: Step; waiting: DeferredPromise<void>; release: DeferredPromise<void>; } | undefined;
	const wait = async (step: Step) => {
		if (pause?.step !== step) return;
		void pause.waiting.complete();
		await pause.release.p;
	};
	const invoke = async (request: ExtensionHostInvocationRequest): Promise<JsonValue> => {
		const { data } = request.payload as { data: Record<string, string>; };
		const command = request.extensionId.slice('test.'.length);
		if (data.type === 'activate') return [{ kind: 'register', command: { name: command, description: 'Fixture' } }];
		if (data.type === 'ui.dismiss') {
			dismissed.push(command);
			return [];
		}
		if (data.type === 'command.run') slots.set(command, data.args);
		if (data.type === 'ui.action') actions.push(data.action);
		const slot = slots.get(command)!;
		await wait('worker');
		if (slot === 'scenes') return [{ kind: 'place', view: { kind: 'scenes', id: 'gallery', source: 'all', title: 'Fixture' } }];
		return [{ kind: 'place', view: {
			kind: 'band', id: 'example', slot, title: 'Fixture', text: 'Count ' + actions.length,
			actions: slot === 'abovePrompt' || slot === 'statusLine' ? buttons : [],
		} }];
	};
	const bridge = lifetime.add(new MainThreadMods(10000, { invoke } as unknown as IExtensionHostApi, {
		getExtensionPointContributions: () => owners.map(name => ({
			description: { id: 'test.' + name, sourceKind: 'builtIn', packageSha256: 'digest' },
			value: [{ id: 'fixture', commands: [name] }],
		})),
	} as unknown as IExtensionService, slash, service, log));
	const update = (names: string[]) => bridge.update({
		generation: 1,
		extensions: names.map(name => ({
			id: 'test.' + name, packageDigest: 'digest', version: '1', runtimeApiVersion: 1, lifecycle: 'ready',
			incarnation: 1, activationGeneration: 1, failure: undefined, stderr: '', outputEvents: [],
			registrations: [{ kind: 'dataChannel', channelId: 'mod.ui.v1', registrationId: 'ash.mod.fixture' }],
		})),
	});
	const ready = update(owners);
	return Object.assign(lifetime, {
		actions, dismissed,
		setButtons(next: typeof buttons) { buttons = next; },
		async show(slot: string, owner = 'first') {
			await ready;
			await slash.executeCommand(owner, slot, URI.parse('fixture:/session'));
		},
		hold(step: Step = 'worker') {
			pause = { step, waiting: new DeferredPromise<void>(), release: new DeferredPromise<void>() };
		},
		whenWaiting: () => pause!.waiting.p,
		beforeList: () => wait('projects'),
		release() { void pause!.release.complete(); pause = undefined; },
		unloadFirst: () => update(['second']),
	});
}
