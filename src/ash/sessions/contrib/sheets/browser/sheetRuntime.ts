import initialize, { compiledModule } from '../../../../../../.build/sheet-calc/web/ash_sheet_calc.js';

let loading: Promise<WebAssembly.Module> | undefined;

// Load on sheet open or share, never during workbench registration. The
// compiled module is cloneable. The renderer and each worker own their memory.
export function loadSheetRuntime(module?: WebAssembly.Module): Promise<WebAssembly.Module> {
	return loading ??= initialize(module ? { module_or_path: module } : undefined).then(() => compiledModule() as WebAssembly.Module).catch(error => {
		loading = undefined;
		throw error;
	});
}
