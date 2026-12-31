import { WebWorkerServer } from '../../../base/common/worker/webWorker.js';
import { start } from '../../../base/common/worker/workerBootstrap.js';
import { diffWorkerChannel } from '../../common/diff/diffComputationService.js';
import { createDiffWorkerHandler } from '../../common/diff/diffWorker.js';

start(({ port, resources }) => {
	const diffWorkerHandler = createDiffWorkerHandler(async () => {
		const bindings = await import('../../../../../.build/diff/web/ash_diff.js');
		await bindings.default();
		return bindings.editorLineSpans;
	});
	resources.add(new WebWorkerServer(port, diffWorkerChannel, diffWorkerHandler));
});
