import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { SessionsProvidersService, type ISessionsProvidersChangeEvent } from '../../browser/sessionsProvidersService.js';
import type { ISessionsProvider } from '../../common/sessionsProvider.js';

function provider(id: string): ISessionsProvider {
	return { id, order: 0 } as ISessionsProvider;
}

suite('SessionsProvidersService', () => {
	test('publishes only the net changes from nested updates', () => {
		using service = new SessionsProvidersService();
		using registrations = new DisposableStore();
		const local = provider('local');
		const remote = provider('remote');
		const events: ISessionsProvidersChangeEvent[] = [];
		using listener = service.onDidChangeProviders(event => events.push(event));

		const result = service.batchProviderChanges(() => {
			registrations.add(service.registerProvider(local));
			return service.batchProviderChanges(() => {
				using transient = service.registerProvider(provider('transient'));
				registrations.add(service.registerProvider(remote));
				assert.equal(events.length, 0);
				return service.getProvider(remote.id);
			});
		});

		assert.equal(result, remote);
		assert.deepEqual(events, [{ added: [local, remote], removed: [] }]);
		assert.deepEqual(service.getProviders(), [local, remote]);
	});

	test('reports same-ID replacements even when the update fails', () => {
		using service = new SessionsProvidersService();
		using registrations = new DisposableStore();
		const original = provider('remote');
		const replacement = provider('remote');
		using registration = service.registerProvider(original);
		const events: ISessionsProvidersChangeEvent[] = [];
		using listener = service.onDidChangeProviders(event => events.push(event));

		assert.throws(() => service.batchProviderChanges(() => {
			registration.dispose();
			registrations.add(service.registerProvider(replacement));
			throw new Error('Inventory update failed');
		}), /Inventory update failed/);
		assert.equal(service.getProvider(original.id), replacement);

		const other = provider('other');
		registrations.add(service.registerProvider(other));
		assert.deepEqual(events, [
			{ added: [replacement], removed: [original] },
			{ added: [other], removed: [] },
		]);
		assert.equal(events[0]?.added[0], replacement);
		assert.equal(events[0]?.removed[0], original);
	});
});
