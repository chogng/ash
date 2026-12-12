import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

export const chatGPTWebAdapterPath = 'src/ash/sessions/contrib/chatgptweb';

export async function hasChatGPTWebAdapter(root: string): Promise<boolean> {
	try {
		return (await stat(resolve(root, chatGPTWebAdapterPath))).isDirectory();
	} catch (error) {
		if (error.code === 'ENOENT') return false;
		throw error;
	}
}

/** Emit a real import only for an installed adapter so packaging can bundle the same graph as development. */
export async function generateAgentsWindowAdapter(root: string): Promise<boolean> {
	const output = resolve(root, '.build/desktop/agentsWindowAdapter.ts');
	const installed = await hasChatGPTWebAdapter(root);
	const source = [
		'import type { AgentsWindowMainContributionFactory } from "../../src/ash/sessions/electron-main/agentsWindowMainContribution.js";',
		'export async function loadAgentsWindowAdapter(): Promise<AgentsWindowMainContributionFactory | undefined> {',
		installed ? `\treturn (await import("../../${chatGPTWebAdapterPath}/electron-main/chatGPTMain.js")).createAgentsWindowContribution;` : '\treturn undefined;',
		'}',
		'',
	].join('\n');
	const previous = await readFile(output, 'utf8').catch(error => {
		if (error.code !== 'ENOENT') throw error;
		return undefined;
	});
	if (previous === source) return false;
	await mkdir(dirname(output), { recursive: true });
	await writeFile(output, source);
	return true;
}
