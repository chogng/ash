import { start } from '../../../base/common/worker/workerBootstrap.js';
import { EditorWorker, editorWorkerWireCodec } from './editorWebWorker.js';
import { WorkerTextModelSyncServer } from './textModelSync/textModelSync.impl.js';

start(({ port, resources }) => {
	resources.add(new WorkerTextModelSyncServer(port, editorWorkerWireCodec, new EditorWorker()));
});
