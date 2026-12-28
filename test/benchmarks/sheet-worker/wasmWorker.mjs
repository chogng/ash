import { ready } from '../../../src/ash/sessions/contrib/sheets/browser/sheetCalculationWorkerMain.ts';

void ready.then(() => self.postMessage({ ready: performance.timeOrigin + performance.now() }));
