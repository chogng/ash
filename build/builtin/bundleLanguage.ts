// The publisher supplies the exact declaration it read before starting the bundle.
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { bundleLanguageServers } from './extensions.ts';

const [root, output, declaration] = process.argv.slice(2);
const { resources } = await bundleLanguageServers(root, [JSON.parse(declaration)]);
for (const [path, bytes] of Object.entries(resources)) {
	const file = resolve(output, path);
	await mkdir(dirname(file), { recursive: true });
	await writeFile(file, bytes);
}
