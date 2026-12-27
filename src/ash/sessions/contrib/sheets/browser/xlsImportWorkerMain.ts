import { WebWorkerServer } from '../../../../base/common/worker/webWorker.js';
import { start } from '../../../../editor/editor.worker.start.js';
import { XlsImportWorker } from './xlsImportWorker.js';

start(({ port, resources }) => {
	resources.add(new WebWorkerServer(port, () => new XlsImportWorker()));
});
