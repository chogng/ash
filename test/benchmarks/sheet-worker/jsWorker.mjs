import { WebWorkerServer } from '../../../src/ash/base/common/worker/webWorker.ts';
import { start } from '../../../src/ash/editor/editor.worker.start.ts';
import { SheetCalculationWorker } from '../../../src/ash/sessions/contrib/sheets/test/browser/sheetJsWorker.ts';

start(({ port, resources }) => {
	resources.add(new WebWorkerServer(port, () => new SheetCalculationWorker()));
});
