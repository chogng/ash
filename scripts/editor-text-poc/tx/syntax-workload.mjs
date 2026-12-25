// The two Desktop drivers share fixtures, key sequences and the accuracy window.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export const rounds = Number(process.argv[2] ?? 20);
export const keys = Number(process.argv[3] ?? 9);
export const scenario = process.argv[4] ?? 'toggle';
assert.ok(Number.isSafeInteger(rounds) && rounds > 0 && Number.isSafeInteger(keys) && keys > 0);
assert.ok(['toggle', 'identifier', 'function'].includes(scenario));
export const sizes = [6343, 201040];
export const visibleLines = 24;

export function fixtures(workspace) {
	for (const n of sizes) {
		const lines = Array.from({ length: n }, (_, i) => 'const value' + i + ' = ' + (i || n) + ';');
		if (scenario === 'function') lines.splice(0, 3, 'function compute(input) {', '  return input.value0 + ' + n + ';', '}');
		const source = lines.join('\n');
		writeFileSync(join(workspace, 'test' + n + '.js'), source);
	}
}

export async function position(page, n) {
	await page.keyboard.press('Home');
	if (scenario === 'function') {
		await page.keyboard.press('ArrowDown');
		await page.keyboard.press('End');
		for (const _ of '0 + ' + n + ';') await page.keyboard.press('ArrowLeft');
	} else if (scenario === 'identifier') {
		for (const _ of 'const value') await page.keyboard.press('ArrowRight');
	}
}

export async function burst(page, signal, n, round, version, check) {
	for (let i = 0; i < keys + (round ? 0 : 2); i++) {
		signal.throwIfAborted();
		const step = round * keys + (round ? 2 : 0) + i;
		const insert = scenario !== 'toggle' || step % 2 === 0;
		const prefix = scenario === 'identifier' ? 'const value' + 'x'.repeat(step + 1) : (insert ? 'x' : '') + 'const value';
		await page.keyboard.press(insert ? 'x' : 'Backspace');
		const expected = scenario === 'function' ? '  return input.value' + 'x'.repeat(step + 1) + '0 + ' + n + ';' : prefix + '0 = ' + n + ';';
		await page.waitForFunction(check, [++version, expected, scenario === 'function' ? 2 : 1]);
		await delay(32);
	}
	return version;
}
