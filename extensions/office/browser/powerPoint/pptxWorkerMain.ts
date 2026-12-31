import { WebWorkerServer, start } from '../../../../sdk/builtin-editor/worker.js';
import { PptxWorker, type PptxHost } from './pptxWorker.js';

start(({ port, resources }) => {
	resources.add(new WebWorkerServer(port, server => new PptxWorker(server.getChannel<PptxHost>('host'))));
});
