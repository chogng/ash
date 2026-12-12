import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { chatGPTWebAdapterPath, generateAgentsWindowAdapter } from './chatAdapters.ts';

test('desktop Main composition follows the presence of the ChatGPT adapter source', async t => {
	const root = await mkdtemp(join(tmpdir(), 'ash-chat-adapters-'));
	t.after(() => rm(root, { recursive: true, force: true }));
	const adapter = join(root, chatGPTWebAdapterPath);
	const generated = join(root, '.build/desktop/agentsWindowAdapter.ts');

	await mkdir(adapter, { recursive: true });
	assert.equal(await generateAgentsWindowAdapter(root), true);
	assert.match(await readFile(generated, 'utf8'), /import\(".*\/chatGPTMain\.js"\)/u);
	assert.equal(await generateAgentsWindowAdapter(root), false);

	await rm(adapter, { recursive: true });
	assert.equal(await generateAgentsWindowAdapter(root), true);
	const standalone = await readFile(generated, 'utf8');
	assert.match(standalone, /return undefined/u);
	assert.doesNotMatch(standalone, /chatgptweb/u);
});
