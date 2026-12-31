import { WebWorkerServer, start } from '../../../../sdk/builtin-editor/worker.js';
import { XlsImportWorker } from './xlsImportWorker.js';

start(({ port, resources }) => {
	resources.add(new WebWorkerServer(port, () => new XlsImportWorker()));
});
