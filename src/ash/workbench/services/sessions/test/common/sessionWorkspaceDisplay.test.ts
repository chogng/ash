import assert from 'node:assert/strict';
import { test } from 'mocha';
import { createSshRemoteAuthority } from '../../../../../platform/remote/common/remote.js';
import { getSessionWorkspaceDisplayInfo } from '../../common/sessionWorkspaceDisplay.js';

test('Session workspace display keeps a short label and the original execution path', () => {
	assert.deepEqual(getSessionWorkspaceDisplayInfo({ authorityId: createSshRemoteAuthority('build').authority, root: '/remote/project' }), {
		label: 'project',
		workingDirectoryPath: '/remote/project',
	});
	assert.deepEqual(getSessionWorkspaceDisplayInfo({ authorityId: 'local', root: '/' }), {
		label: '/',
		workingDirectoryPath: '/',
	});
	assert.equal(getSessionWorkspaceDisplayInfo(null), undefined);
});
