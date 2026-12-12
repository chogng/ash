import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { generateTreeSitterRegistry } from './treeSitterRegistry.ts';
import { generateLanguageRegistry } from './languageRegistry.ts';
import { generateProtocol, prepareProtocol } from './protocol/generate.ts';
import { generateAgentsWindowAdapter } from './desktop/chatAdapters.ts';

const root = resolve(import.meta.dirname, '..');

/** One preparation owner for direct builds and pnpm lifecycle entrypoints. */
export async function prepareGenerated({ buildProtocol = false }: { buildProtocol?: boolean; } = {}): Promise<void> {
	await generateAgentsWindowAdapter(root);
	const { prepareArkdown } = await import('./arkdown.ts');
	await prepareArkdown();
	await generateLanguageRegistry();
	await generateTreeSitterRegistry();
	if (buildProtocol) {
		await generateProtocol();
	} else {
		await prepareProtocol();
	}
	const { generateLocalization } = await import('./resources/localization.ts');
	await generateLocalization();
	await runBun(['check', '-p', 'tsconfig.common.json', '--all']);
	const { prepareTreeSitterGrammars } = await import('./treeSitter.ts');
	await prepareTreeSitterGrammars();
	const { prepareBuiltinExtensions } = await import('./builtin/extensions.ts');
	await prepareBuiltinExtensions();
	await runBun(['build/resources/icons/generate.ts', '--check']);
}

async function runBun(args: string[]): Promise<void> {
	await new Promise<void>((done, fail) => {
		const child = spawn(resolve(root, 'node_modules/bun', process.platform === 'win32' ? 'bun.exe' : 'bun'), args, { cwd: root, stdio: 'inherit', windowsHide: true });
		child.once('error', fail);
		child.once('close', (code, signal) => code === 0 ? done() : fail(new Error(`Preparation ${signal ? `stopped by ${signal}` : `exited with status ${code}`}`)));
	});
}

if (import.meta.main) {
	const { values } = parseArgs({ options: { 'build-protocol': { type: 'boolean' } } });
	await prepareGenerated({ buildProtocol: values['build-protocol'] });
}
