// The two Desktop drivers share fixtures, key sequences and the accuracy window.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export const rounds = Number(process.argv[2] ?? 20);
export const keys = Number(process.argv[3] ?? 9);
export const scenario = process.argv[4] ?? 'toggle';
assert.ok(Number.isSafeInteger(rounds) && rounds > 0 && Number.isSafeInteger(keys) && keys > 0);
const commentEdit = ['comment', 'commentCode', 'commentBody', 'commentFar', 'commentLong'].includes(scenario);
assert.ok(commentEdit || ['toggle', 'prefix', 'identifier', 'function', 'append', 'expression', 'literal'].includes(scenario));
export const memberEdit = scenario === 'function' || scenario === 'append';
export const editedLine = memberEdit || scenario === 'literal' || scenario === 'expression' || scenario === 'commentBody' ? 2 : 1;
export const sizes = [6343, 201040];
export const visibleLines = 24;

export function fixtures(workspace) {
	for (const n of sizes) {
		const lines = Array.from({ length: n }, (_, i) => 'const value' + i + ' = ' + (i || n) + ';');
		if (memberEdit) lines.splice(0, 3, 'function compute(input) {', '  return input.value0 + ' + n + ';', '}');
		if (scenario === 'expression') lines.splice(0, 3, 'function compute(input, count) {', '  return input.price * count + ' + n + ';', '}');
		if (scenario === 'literal') lines[1] = "const value1 = 'hello';";
		if (scenario === 'commentBody') lines.splice(0, 3, '/* 说明🦀', ' * 内容', 'end */ const n = 1;');
		else if (scenario === 'commentFar') lines.splice(0, 17, '/* note', ...Array(15).fill(' * text'), 'end */');
		else if (scenario === 'commentLong') lines.splice(0, 2049, '/* note', ...Array(2047).fill(' * text'), 'end */ const n = 1;');
		else if (commentEdit) lines.splice(0, 2, '/* note', scenario === 'comment' ? 'end */' : 'end */ const n = 1;');
		const source = lines.join('\n');
		writeFileSync(join(workspace, 'test' + n + '.js'), source);
	}
}

export async function position(page, n) {
	await page.keyboard.press('Home');
	if (memberEdit || scenario === 'expression') {
		await page.keyboard.press('ArrowDown');
		await page.keyboard.press('End');
		for (const _ of ' + ' + n + ';') await page.keyboard.press('ArrowLeft');
		if (scenario === 'function') await page.keyboard.press('ArrowLeft');
	} else if (scenario === 'literal') {
		await page.keyboard.press('ArrowDown');
		await page.keyboard.press('End');
		await page.keyboard.press('ArrowLeft');
		await page.keyboard.press('ArrowLeft');
	} else if (commentEdit) {
		if (scenario === 'commentBody') await page.keyboard.press('ArrowDown');
		await page.keyboard.press('End');
	} else if (scenario === 'identifier') {
		for (const _ of 'const value') await page.keyboard.press('ArrowRight');
	}
}

export async function burst(page, signal, n, round, version, check) {
	for (let i = 0; i < keys + (round ? 0 : 2); i++) {
		signal.throwIfAborted();
		const step = round * keys + (round ? 2 : 0) + i;
		const insert = scenario !== 'toggle' || step % 2 === 0;
		const prefix = scenario === 'identifier' ? 'const value' + 'x'.repeat(step + 1)
			: scenario === 'prefix' ? 'x'.repeat(step + 1) + 'const value'
			: (insert ? 'x' : '') + 'const value';
		await page.keyboard.press(insert ? 'x' : 'Backspace');
		const member = scenario === 'append' ? 'value0' + 'x'.repeat(step + 1) : 'value' + 'x'.repeat(step + 1) + '0';
		const expected = scenario === 'literal' ? "const value1 = 'hello" + 'x'.repeat(step + 1) + "';"
			: scenario === 'expression' ? '  return input.price * count' + 'x'.repeat(step + 1) + ' + ' + n + ';'
			: commentEdit ? (scenario === 'commentBody' ? ' * 内容' : '/* note') + 'x'.repeat(step + 1)
			: memberEdit ? '  return input.' + member + ' + ' + n + ';' : prefix + '0 = ' + n + ';';
		await page.waitForFunction(check, [++version, expected, editedLine]);
		await delay(32);
	}
	return version;
}
