import init, { Worksheet } from '../../../../../../.build/sheet-calc/web/ash_sheet_calc.js';
import { toDisposable } from '../../../../base/common/lifecycle.js';
import { start } from '../../../../editor/editor.worker.start.js';
import type { SheetRequest } from '../common/sheetPacket.js';
import { SheetWasmWorker } from './sheetWasmWorker.js';

let begin!: (module?: WebAssembly.Module) => void;
const compiled = new Promise<WebAssembly.Module | undefined>(resolve => { begin = resolve; });
export const ready = compiled.then(module => module ? init({ module_or_path: module }) : init()).then(() => Worksheet);
// A failed preload is surfaced by the first request and triggers local calculation.
void ready.catch(() => { });

start(({ port, resources }) => {
	const worker = new SheetWasmWorker(ready);
	resources.add(toDisposable(() => worker.dispose()));
	resources.add(port.onMessage(async message => {
		if (message && typeof message === 'object' && 'kind' in message && message.kind === 'start') {
			begin('module' in message ? message.module as WebAssembly.Module : undefined);
			return;
		}
		const request = message as SheetRequest;
		try {
			const reply = request instanceof ArrayBuffer
				? await worker.$calculate(request)
				: await worker.$calculate(request.packet, request.metadata);
			port.send(reply, [reply]);
		} catch {
			// A failed transaction may have changed state. Retire the worker.
			port.send(null);
		}
	}));
});
