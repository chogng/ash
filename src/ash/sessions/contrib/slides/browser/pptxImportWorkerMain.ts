import { WebWorkerServer } from '../../../../base/common/worker/webWorker.js';
import { start } from '../../../../editor/editor.worker.start.js';
import { PptxImportWorker } from './pptxImportWorker.js';

start(({ port, resources }) => {
	resources.add(new WebWorkerServer(port, () => new PptxImportWorker()));
});
