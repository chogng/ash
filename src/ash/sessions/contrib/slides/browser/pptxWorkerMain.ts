import { WebWorkerServer } from '../../../../base/common/worker/webWorker.js';
import { start } from '../../../../editor/editor.worker.start.js';
import { PptxWorker, type PptxHost } from './pptxWorker.js';

start(({ port, resources }) => {
	resources.add(new WebWorkerServer(port, server => new PptxWorker(server.getChannel<PptxHost>('host'))));
});
