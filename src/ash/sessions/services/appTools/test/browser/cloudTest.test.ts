import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import type { DeviceClient, DeviceRequest } from '../../../../../platform/cloud/common/cloudDevices.js';
import { executeCloudTest } from '../../browser/cloudTest.js';

suite('Cloud test tool results', () => {
	const result = { type: 'cloudTestResult', deviceId: 'a'.repeat(32), jobId: 'cmd-' + 'b'.repeat(32) } as const;
	const signal = new AbortController().signal;

	test('decodes split UTF-8 and reports an expired prefix without restarting', async () => {
		const cursors: number[] = [];
		const read = async (request: DeviceRequest) => {
			assert.equal(request.op, 'agentLog');
			assert.equal(request.target, result.deviceId);
			assert.equal(request.id, result.jobId);
			cursors.push(request.cursor);
			return request.cursor === 0
				? { start: 12, next: 13, bytes: '4g==', outcome: null }
				: { start: 13, next: 15, bytes: 'nJM=', outcome: { exit: 0 } };
		};
		assert.deepEqual(await executeCloudTest(read as DeviceClient, result, signal), {
			device_id: result.deviceId, job_id: result.jobId, status: 'passed', exit_code: 0, log: '✓', truncated: true,
		});
		assert.deepEqual(cursors, [0, 13]);
	});

	test('keeps the receipt after an interrupted read and never retries the submission', async () => {
		const calls: string[] = [];
		const client = async (request: DeviceRequest) => {
			calls.push(request.op);
			if (request.op === 'agentTest') return { target: result.deviceId, id: result.jobId, includedUntracked: 2, skippedUntracked: 0, syncMode: 'unchanged', uploadedBytes: 0, cacheReused: true };
			throw new Error('offline');
		};
		const reply = await executeCloudTest(client as DeviceClient, { type: 'cloudTest', ticket: 'ticket' }, signal);
		assert.ok(reply && typeof reply === 'object' && 'status' in reply && 'job_id' in reply);
		assert.equal(reply.status, 'read_error');
		assert.equal(reply.job_id, result.jobId);
		assert.ok('included_untracked' in reply && reply.included_untracked === 2);
		assert.ok('sync_mode' in reply && reply.sync_mode === 'unchanged');
		assert.ok('uploaded_bytes' in reply && reply.uploaded_bytes === 0);
		assert.ok('cache_reused' in reply && reply.cache_reused === true);
		assert.ok(!('note' in reply));
		assert.deepEqual(calls, ['agentTest', 'agentLog']);
	});

	test('aborting the observer does not send a cancellation to the execution device', async () => {
		const controller = new AbortController();
		const calls: string[] = [];
		const client = async (request: DeviceRequest) => {
			calls.push(request.op);
			controller.abort();
			return { start: 0, next: 0, bytes: '', outcome: null };
		};
		await assert.rejects(executeCloudTest(client as DeviceClient, result, controller.signal));
		assert.deepEqual(calls, ['agentLog']);
	});
});
