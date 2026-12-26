import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

// Keep stdout machine-readable, even when the search has no matches.
const term = process.argv.slice(2).join(' ').trim().toLowerCase();
const path = resolve(import.meta.dirname, '../../.build/component-fixtures/site/catalog.json');
const data = await readFile(path, 'utf8').catch((error: NodeJS.ErrnoException) => {
	if (error.code === 'ENOENT') throw new Error('Build the catalog with node test/componentFixtures/build.mts first.');
	throw error;
});
const catalog: Window['componentExplorer']['catalog'] = JSON.parse(data);
const matches = new Map<string, (typeof catalog)[number]>();
for (const entry of catalog) {
	if (![entry.id, entry.source, entry.exampleSource, entry.description, JSON.stringify(entry.controls)].some(value => value?.toLowerCase().includes(term))) continue;
	const scenario = entry.id.slice(0, entry.id.lastIndexOf('/'));
	if (!matches.has(scenario) || entry.theme === 'ash-light') matches.set(scenario, entry);
}
console.log(JSON.stringify([...matches.values()], null, 2));
