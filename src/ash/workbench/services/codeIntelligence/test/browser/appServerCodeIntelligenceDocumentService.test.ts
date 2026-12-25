import assert from 'node:assert/strict';
import { test } from 'mocha';
import { AppServerCodeIntelligenceDocumentService } from '../../browser/appServerCodeIntelligenceDocumentService.js';

test('code intelligence clears stale overlays above the UTF-8 byte limit and accepts smaller revisions again', async () => {
	const calls: string[] = [];
	const status = { generation: 1, dirtyDocumentCount: 0 };
	const service = new AppServerCodeIntelligenceDocumentService({
		async synchronize({ document }) { calls.push('sync ' + document.revision); return status; },
		async close({ path }) { calls.push('close ' + path); return status; },
	});
	const limit = 4 * 1024 * 1024;
	const atLimit = '😀'.repeat(limit / 4);
	const sync = (revision: number, text: string) => service.synchronize({ path: 'main.js', languageId: 'javascript', revision, text });
	await sync(1, atLimit);
	await sync(2, atLimit + 'a');
	await sync(3, 'b'.repeat(limit + 1));
	await sync(4, 'const n = 0;');
	assert.deepEqual(calls, ['sync 1', 'close main.js', 'close main.js', 'sync 4']);
});
