import assert from 'node:assert/strict';
import { test } from 'mocha';
import { Disposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { DEVELOPMENT_DIR_PERMISSIONS, type IWorkspaceTrustApi } from '../../../../../platform/workspace/common/workspaceTrust.js';
import { authorizeSessionFolders } from '../../browser/worktreeTrust.js';

test('Session folder authorization prompts once and grants only folders that lack development permissions', async () => {
	const requests: (readonly string[])[] = [];
	const grants: string[] = [];
	let unsubscribed = false;
	const trust: Pick<IWorkspaceTrustApi, 'readDirectory' | 'createGrant' | 'persistGrant'> = {
		readDirectory: async path => ({
			dir: path,
			permissions: undefined,
			inheritedWorkspacePermissions: path === '/trusted' ? DEVELOPMENT_DIR_PERMISSIONS : undefined,
		}),
		createGrant: async (_path, permissions) => ({ type: 'user', commandId: 'approval', expectedRevision: 1, permissions }),
		persistGrant: async path => { grants.push(path); },
	};
	const accepted = await authorizeSessionFolders(trust, () => toDisposable(() => { unsubscribed = true; }),
		async paths => { requests.push(paths); return true; }, ['/trusted', '/new'], new AbortController().signal);

	assert.equal(accepted, true);
	assert.deepEqual(requests, [['/new']]);
	assert.deepEqual(grants, ['/new']);
	assert.equal(unsubscribed, true);
});

test('Declining explicit session folder authorization leaves inherited permissions unchanged', async () => {
	let declined = false;
	const trust: Pick<IWorkspaceTrustApi, 'readDirectory' | 'createGrant' | 'persistGrant'> = {
		readDirectory: async path => ({ dir: path, permissions: undefined, inheritedWorkspacePermissions: DEVELOPMENT_DIR_PERMISSIONS }),
		createGrant: async () => { throw new Error('A decline must not create a grant'); },
		persistGrant: async () => { throw new Error('A decline must not persist a grant'); },
	};
	const accepted = await authorizeSessionFolders(trust, () => Disposable.None, async paths => {
		assert.deepEqual(paths, ['/inherited']);
		return false;
	}, ['/inherited'], new AbortController().signal, { explicitGrant: true, onTrustDeclined: () => { declined = true; } });

	assert.equal(accepted, false);
	assert.equal(declined, true);
});
