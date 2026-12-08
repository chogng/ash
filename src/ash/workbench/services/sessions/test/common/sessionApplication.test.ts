import assert from 'node:assert/strict';
import { test } from 'mocha';
import { getSessionApplication } from '../../common/sessionApplication.js';

test('application labels preserve unknown identities and explicit names', () => {
	assert.deepEqual(getSessionApplication('ash'), { id: 'ash', label: 'Ash' });
	assert.deepEqual(getSessionApplication('__proto__'), { id: '__proto__', label: '__proto__' });
	assert.deepEqual(getSessionApplication('other', ' My Editor '), { id: 'other', label: 'My Editor' });
});
