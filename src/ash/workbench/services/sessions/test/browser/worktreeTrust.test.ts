import assert from 'node:assert/strict';
import { test } from 'mocha';
import { Disposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { DEVELOPMENT_DIR_PERMISSIONS, RESTRICTED_DIR_PERMISSIONS, type IWorkspaceTrustApi } from '../../../../../platform/workspace/common/workspaceTrust.js';
import { authorizeSessionFolders, createSessionFolderAllocator } from '../../browser/worktreeTrust.js';

test('Only freshly allocated private folders receive development grants, once per profile revision', async () => {
	const granted: string[] = [];
	const allocated = new Set<string>();
	const ensure = createSessionFolderAllocator(async id => {
		const created = !allocated.has(id);
		allocated.add(id);
		return { path: '/chats/' + id, created };
	}, {
		readDirectory: async path => ({ dir: path, permissions: undefined }),
		createGrant: async (path, permissions) => ({ type: 'user', commandId: path, expectedRevision: granted.length, permissions }),
		persistGrant: async (path, grant) => {
			assert.deepEqual(grant, { type: 'user', commandId: path, expectedRevision: granted.length, permissions: DEVELOPMENT_DIR_PERMISSIONS });
			granted.push(path);
		},
	}, () => Disposable.None);

	assert.deepEqual(await Promise.all([ensure('one'), ensure('two')]), ['/chats/one', '/chats/two']);
	// A missing grant on retry could mean the user revoked it.
	assert.equal(await ensure('one'), '/chats/one');
	assert.deepEqual(granted, ['/chats/one', '/chats/two']);
});

test('Private folder allocation preserves restrictions and rejects a changed directory identity', async () => {
	let moved = false;
	const ensure = createSessionFolderAllocator(async path => ({ path, created: true }), {
		readDirectory: async path => ({
			dir: moved ? '/other' : path,
			permissions: path === '/denied' ? [] : undefined,
			inheritedWorkspacePermissions: path === '/restricted' ? RESTRICTED_DIR_PERMISSIONS : undefined,
		}),
		createGrant: async (path, permissions) => {
			assert.equal(path, '/moved');
			moved = true;
			return { type: 'user', commandId: path, expectedRevision: 1, permissions };
		},
		persistGrant: async () => assert.fail('A restriction or changed identity requires normal authorization'),
	}, () => Disposable.None);
	await ensure('/denied');
	await ensure('/restricted');
	await ensure('/moved');
	assert.equal(moved, true);
});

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
		async folders => { requests.push(folders.map(folder => folder.path)); return true; }, ['/trusted', '/new'], new AbortController().signal);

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
	const accepted = await authorizeSessionFolders(trust, () => Disposable.None, async folders => {
		assert.deepEqual(folders.map(folder => folder.path), ['/inherited']);
		return false;
	}, ['/inherited'], new AbortController().signal, { explicitGrant: true, onTrustDeclined: () => { declined = true; } });

	assert.equal(accepted, false);
	assert.equal(declined, true);
});
