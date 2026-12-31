import { loadSheetRuntime } from './sheetRuntime.js';
import { Worksheet } from '../../../../../../.build/sheet-calc/web/ash_sheet_calc.js';
import { promiseWithResolvers } from '../../../../base/common/async.js';
import { toDisposable } from '../../../../base/common/lifecycle.js';
import { WebWorkerServer } from '../../../../base/common/worker/webWorker.js';
import { start } from '../../../../base/common/worker/workerBootstrap.js';
import { SheetWasmWorker } from './sheetWasmWorker.js';

const compiled = promiseWithResolvers<WebAssembly.Module | undefined>();
export const ready = compiled.promise.then(loadSheetRuntime).then(() => Worksheet);
// A failed preload is surfaced by the first request and triggers local calculation.
void ready.catch(() => { });

const worker = new SheetWasmWorker(ready);
const api = {
	$start(module?: WebAssembly.Module) { compiled.resolve(module); },
	$calculate: worker.$calculate.bind(worker),
};
export type SheetCalculationWorker = typeof api;

start(({ port, resources }) => {
	resources.add(toDisposable(() => worker.dispose()));
	resources.add(new WebWorkerServer(port, () => api));
});
