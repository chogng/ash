import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { Separator, SubmenuAction } from '../../../../../base/common/actions.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { observableValue } from '../../../../../base/common/observable.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { type ISessionChangesetOperation, SessionChangesetOperationScope as Scope, SessionChangesetOperationStatus as Status } from '../../../../services/sessions/common/session.js';
import { ChangesActionModel, getChangesToolbarDropdownActions } from '../../browser/changesActionBar.js';

suite('Changes action bar', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	function operation(id: string, group?: string, status = Status.Idle): ISessionChangesetOperation {
		return { id, label: id, group, scopes: [Scope.Changeset], status };
	}

	test('groups changeset actions, promotes running operations and observes availability', () => {
		using model = new ChangesActionModel();
		const operations = observableValue('operations', [
			operation('preview', 'review'), operation('disabled', 'git', Status.Disabled),
			operation('retry', 'review', Status.Error), { ...operation('file'), scopes: [Scope.Resource] },
		]);
		const isEnabled = observableValue('enabled', true);
		model.setSource({ operations, isEnabled, invokeOperation: async () => { } });
		const actions = model.state.get().actions;
		assert.deepEqual(actions.map(item => item.id), ['preview', 'retry', Separator.ID, 'disabled']);
		assert.equal(actions[1].enabled, true);
		assert.equal(actions[3].enabled, false);
		assert.deepEqual(getChangesToolbarDropdownActions([actions[0], new SubmenuAction('menu', 'Menu', actions)]).map(item => item.id), ['preview', 'retry', 'disabled']);
		operations.set([...operations.get(), operation('push', 'git', Status.Running)]);
		assert.equal(model.state.get().actions[0].id, 'push');
		assert.ok(model.state.get().actions.every(action => !action.enabled));
		isEnabled.set(false);
		assert.deepEqual(model.state.get().actions, []);
	});

	test('rejects duplicate and stale invocations and releases busy state on failure', async () => {
		using model = new ChangesActionModel();
		const operations = observableValue('operations', [operation('preview')]);
		const pending = new DeferredPromise<void>();
		let count = 0;
		model.setSource({ operations, invokeOperation: () => { count++; return pending.p; } });
		const old = model.state.get().actions[0];
		const request = old.run();
		await old.run();
		assert.equal(count, 1);
		assert.equal(model.state.get().busy, true);
		model.clear();
		model.setSource({ operations, invokeOperation: async () => { throw new Error('rejected'); } });
		await old.run();
		await pending.complete();
		await request;
		assert.equal(count, 1);
		await assert.rejects(async () => model.state.get().actions[0].run(), /rejected/);
		assert.equal(model.state.get().busy, false);
		assert.equal(model.state.get().actions[0].enabled, true);
	});
});
