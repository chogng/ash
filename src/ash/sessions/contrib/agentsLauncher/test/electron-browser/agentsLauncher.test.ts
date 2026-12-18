import assert from 'node:assert/strict';
import { test } from 'mocha';
import { NullLoggerService } from '../../../../../platform/log/common/log.js';
import { canUseTransparentLauncher } from '../../electron-browser/agentsLauncher.js';

test('only Windows queries the GPU before opening a transparent launcher', async () => {
	using log = new NullLoggerService();
	let reads = 0;
	const host = { isGPUCompositingEnabled: async () => ++reads === 1 };
	assert.equal(await canUseTransparentLauncher('mac', host, log), true);
	assert.equal(await canUseTransparentLauncher('linux', host, log), false);
	assert.equal(reads, 0);
	assert.equal(await canUseTransparentLauncher('windows', host, log), true);
	assert.equal(await canUseTransparentLauncher('windows', host, log), false);
	assert.equal(await canUseTransparentLauncher('windows', { isGPUCompositingEnabled: async () => { throw new Error(); } }, log), false);
});
