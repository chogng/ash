import type { GPUFeatureStatus } from 'electron';
import { Disposable } from '../../../base/common/lifecycle.js';
import type { IGPULogMessage } from '../../diagnostics/common/diagnostics.js';
import { ITelemetryService } from '../../telemetry/common/telemetry.js';
import { IGPUProcessMainService } from './gpuProcessMainService.js';

type FallbackEvent = { gpuFeatureStatus: string; gpuLogMessages: string; };
type FallbackClassification = {
	owner: 'ash';
	comment: 'Detect software rasterization after a Graphite crash.';
	gpuFeatureStatus: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; comment: 'Electron feature flags after recovery.'; };
	gpuLogMessages: { classification: 'SystemMetaData'; purpose: 'PerformanceAndHealth'; comment: 'Up to ten recent GPU diagnostics.'; };
};

function usesGraphite(status: GPUFeatureStatus | undefined): boolean {
	const mode = (status as GPUFeatureStatus & { skia_graphite?: string; } | undefined)?.skia_graphite;
	return mode === 'enabled' || mode === 'enabled_on';
}

export class GPUProcessTelemetry extends Disposable {
	constructor(
		getLogs: () => readonly IGPULogMessage[],
		@IGPUProcessMainService gpu: IGPUProcessMainService,
		@ITelemetryService telemetry: ITelemetryService,
	) {
		super();
		let graphite = usesGraphite(gpu.featureStatus);
		let awaitingRecovery = false;
		this._register(gpu.onDidExitProcess(exit => {
			if (graphite && exit.reason === 'crashed') awaitingRecovery = true;
		}));
		this._register(gpu.onDidUpdateFeatureStatus(status => {
			if (!status) return;
			graphite ||= usesGraphite(status);
			if (!awaitingRecovery) return;
			awaitingRecovery = false;
			if (status.rasterization === 'enabled') return;

			let messages: string[] = [];
			try { messages = getLogs().slice(-10).map(entry => entry.message); }
			catch { /* GPU logs are optional during recovery. */ }
			telemetry.publicLog2<FallbackEvent, FallbackClassification>('gpu.crash.fallback', {
				gpuFeatureStatus: JSON.stringify(status),
				gpuLogMessages: JSON.stringify(messages),
			});
		}));
	}
}
