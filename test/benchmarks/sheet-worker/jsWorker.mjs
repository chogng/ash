import { WebWorkerServer } from '../../../src/ash/base/common/worker/webWorker.ts';
import { start } from '../../../src/ash/base/common/worker/workerBootstrap.ts';
import { SheetCalculationWorker } from '../../../src/ash/sessions/contrib/sheets/test/browser/sheetJsWorker.ts';
import { loadSheetRuntime } from '../../../src/ash/sessions/contrib/sheets/common/sheetRuntime.ts';

const runtime = loadSheetRuntime();
start(({ port, resources }) => {
	const worker = new SheetCalculationWorker();
	resources.add(new WebWorkerServer(port, () => ({
		async $calculate(update) {
			await runtime;
			return worker.$calculate(update);
		},
	})));
});
