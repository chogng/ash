import assert from 'node:assert/strict';
import { test } from 'mocha';
import type { AppServerProtocolClient } from '../../../agentHost/browser/appServerProtocolClient.js';
import { AppServerPdfService } from '../../browser/appServerPdfService.js';

const scan = { kind: 'makeSearchable', language: 'chi_sim+eng', pages: [1], includeMixed: false } as const;

function connection(process: () => Promise<unknown>, supported = true, preparation = false) {
	const calls: { method: string; params: Record<string, unknown>; timeout?: number; }[] = [];
	const client = {
		generation: 1,
		isReady: true,
		capabilities: { contracts: { pdf: { version: 1 }, pdfTools: supported ? { version: 1 } : undefined, pdfPreparation: preparation ? { version: 1 } : undefined } },
		request: async ({ method }: { method: string; }, params: Record<string, unknown>, options?: { timeoutMs?: number; }) => {
			calls.push({ method, params, timeout: options?.timeoutMs });
			if (method === 'pdf/append') { return { nextOffset: 1 }; }
			if (method === 'pdf/process') { return process(); }
			return undefined;
		},
	} as unknown as AppServerProtocolClient;
	return { calls, service: new AppServerPdfService(client) };
}

test('PDF processing keeps its own deadline and releases a copy received after cancellation', async () => {
	const controller = new AbortController();
	const { calls, service } = connection(async () => {
		controller.abort();
		return { kind: 'copy', documentId: 'late' };
	});
	const document = await service.open(new Uint8Array([1]), controller.signal);
	try {
		await assert.rejects(document.process!(scan, [], controller.signal), { name: 'AbortError' });
		assert.deepEqual(calls.map(c => c.method), ['pdf/open', 'pdf/append', 'pdf/process', 'pdf/cancelRender', 'pdf/close']);
		assert.deepEqual(calls.map(c => c.timeout), [undefined, undefined, 660_000, undefined, undefined]);
		assert.ok(calls[2].params.operationId);
		assert.equal(calls[3].params.operationId, calls[2].params.operationId);
		assert.equal(calls[4].params.documentId, 'late');
	} finally { document.dispose(); }
});

test('PDF preparation requires a negotiated contract and keeps original operation data', async () => {
	const signal = new AbortController().signal;
	const older = connection(async () => assert.fail('Requires pdfPreparation'));
	const report = { kind: 'privacy', privacy: { metadata: 1, attachments: 3, links: 0, actions: 0, annotations: 0 }, blockedBy: [] };
	const newer = connection(async () => report, true, true);
	const current = await newer.service.open(new Uint8Array([1]), signal);
	const legacy = await older.service.open(new Uint8Array([1]), signal);
	const bounds = { x: 0, y: 0.3, width: 1, height: 0.1 };
	const operations = [
		{ kind: 'inspectPrivacy' },
		{ kind: 'sanitize', remove: ['metadata', 'actions'] },
		{ kind: 'redact', regions: [{ page: 2, bounds }] },
		{ kind: 'crop', pages: [1, 2], padding: 0, bounds },
		{ kind: 'crop', pages: [], padding: 12, bounds: null },
		{ kind: 'compress', targetBytes: 10240, allowLossy: false },
	] as const;
	try {
		assert.equal(legacy.supportsPreparation, false);
		assert.equal(current.supportsPreparation, true);
		for (const operation of operations) {
			assert.deepEqual(await legacy.process!(operation, [], signal), { kind: 'unavailable' });
			assert.deepEqual(await current.process!(operation, [], signal), report);
		}
		assert.deepEqual(newer.calls.filter(c => c.method === 'pdf/process').map(c => c.params.operation), operations);
		assert.ok(older.calls.every(c => c.method !== 'pdf/process'));
	} finally { legacy.dispose(); current.dispose(); }
});

test('PDF processing rejects documents from another client and does not probe older servers', async () => {
	const signal = new AbortController().signal;
	const first = connection(async () => assert.fail('Unexpected processing request'));
	const second = connection(async () => assert.fail('Older server cannot process files'), false);
	const source = await first.service.open(new Uint8Array([1]), signal);
	const other = await second.service.open(new Uint8Array([2]), signal);
	try {
		assert.equal(other.supportsProcessing, false);
		assert.deepEqual(await other.process!(scan, [], signal), { kind: 'unavailable' });
		await assert.rejects(source.process!({ kind: 'compare', offset: 0 }, [other], signal));
		assert.ok([...first.calls, ...second.calls].every(call => call.method !== 'pdf/process'));
	} finally { other.dispose(); source.dispose(); }
});
