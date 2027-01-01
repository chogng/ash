import type { AppHostOperation } from '../../../../../../.build/protocol/typescript/index.js';
import { raceCancellationError, timeout } from '../../../../base/common/async.js';
import { decodeBase64 } from '../../../../base/common/buffer.js';
import { throwIfCancelled } from '../../../../base/common/cancellation.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import type { CloudOutcome, DeviceClient } from '../../../../platform/cloud/common/cloudDevices.js';

type TestOperation = Extract<AppHostOperation, { type: 'cloudTest' | 'cloudTestResult'; }>;
const logLimit = 16384;

function outcome(value: CloudOutcome) {
	if (typeof value === 'string') return { status: value };
	if ('error' in value) return { status: 'error', error: value.error };
	return { status: value.exit === 0 ? 'passed' : 'failed', exit_code: value.exit };
}

/** Detaching the observer must never terminate or resubmit the remote process. */
export async function executeCloudTest(client: DeviceClient, operation: TestOperation, signal: AbortSignal): Promise<unknown> {
	throwIfCancelled(signal);
	let job;
	if (operation.type === 'cloudTest') {
		try {
			const started = await client({ op: 'agentTest', ticket: operation.ticket });
			job = {
				device_id: started.target, job_id: started.id, device: started.name, os: started.os, command: started.command,
				tree: started.tree, included_untracked: started.includedUntracked, skipped_untracked: started.skippedUntracked,
				sync_mode: started.syncMode, uploaded_bytes: started.uploadedBytes, cache_reused: started.cacheReused,
				...(started.skippedUntracked ? { note: 'This older request covered tracked files only. Report the skipped files.' } : {}),
			};
		} catch (error) {
			throwIfCancelled(signal);
			return { status: 'start_error', error: toErrorMessage(error), advice: 'Check Recent jobs before any retry. Do not fall back to local execution.' };
		}
	} else {
		job = { device_id: operation.deviceId, job_id: operation.jobId };
	}

	// Give short runs one round trip. Return the ID early for a long test so
	// the next call (or a reconnected conversation) can observe it by ID.
	const deadline = Date.now() + (operation.type === 'cloudTest' ? 1800 : 90000);
	let cursor = 0, log = '', truncated = false;
	let decoder = new TextDecoder();
	for (; ;) {
		throwIfCancelled(signal);
		try {
			const page = await client({ op: 'agentLog', target: job.device_id, id: job.job_id, cursor });
			throwIfCancelled(signal);
			if (page.start > cursor) {
				truncated = true;
				decoder = new TextDecoder();
			}
			log += decoder.decode(decodeBase64(page.bytes).buffer, { stream: page.outcome === null });
			if (log.length > logLimit) {
				truncated = true;
				log = log.slice(-logLimit);
				if (/^[\uDC00-\uDFFF]/u.test(log)) log = log.slice(1);
			}
			if (page.outcome !== null) return { ...job, ...outcome(page.outcome), log, truncated };
			if (Date.now() >= deadline) return { ...job, status: 'running', log, truncated, next: 'cloud_test_result' };
			if (page.next === cursor) await raceCancellationError(timeout(operation.type === 'cloudTest' ? 350 : 1500), signal);
			cursor = page.next;
		} catch (error) {
			throwIfCancelled(signal);
			return { ...job, status: 'read_error', error: toErrorMessage(error), log, truncated, advice: 'Reconnect and resume with cloud_test_result. Do not start a second job.' };
		}
	}
}
