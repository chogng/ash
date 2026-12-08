import assert from 'node:assert/strict';
import { test } from 'mocha';
import { parseEnvFile } from '../../common/envfile.js';

test('Environment files preserve literal and multiline values without expansion', () => {
	const result = parseEnvFile('# ignored\r\nexport ROOT=$HOME # comment\r\nTEXT="line one\r\nline two"\r\n__proto__=literal');
	assert.ok('variables' in result);
	assert.equal(Object.getPrototypeOf(result.variables), null);
	assert.deepEqual(Object.entries(result.variables), [
		['ROOT', '$HOME'],
		['TEXT', 'line one\nline two'],
		['__proto__', 'literal'],
	]);
});

test('An invalid environment assignment reports its line instead of returning partial variables', () => {
	assert.deepEqual(parseEnvFile('VALID=yes\r\ninvalid assignment\r\nNEXT=skip'), { invalidLine: 2 });
	assert.deepEqual(parseEnvFile('VALID=yes\nTEXT="unclosed\nstill unclosed'), { invalidLine: 2 });
});
