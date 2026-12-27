import assert from 'node:assert/strict';
import { mkdtempDisposableSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'mocha';
import { configureWindowsFontSmoothing } from '../../electron-main/fontSmoothing.js';

test('Windows disables LCD text only for an enabled preference without a launch override', () => {
	using profile = mkdtempDisposableSync(join(tmpdir(), 'ash-smoothing-'));
	const switches = new Set<string>();
	const commandLine = {
		hasSwitch: (name: string) => switches.has(name),
		appendSwitch: (name: string) => { switches.add(name); },
	};
	configureWindowsFontSmoothing(commandLine, profile.path);
	assert.equal(switches.size, 0);
	for (const text of ['{', '{}', '{"workbench.fontAliasing":false}', '{"workbench.fontAliasing":"invalid"}']) {
		writeFileSync(join(profile.path, 'settings.json'), text);
		configureWindowsFontSmoothing(commandLine, profile.path);
		assert.equal(switches.size, 0);
	}
	writeFileSync(join(profile.path, 'settings.json'), '{ /* font */ "workbench.fontAliasing": true, }');
	switches.add('enable-lcd-text');
	configureWindowsFontSmoothing(commandLine, profile.path);
	assert.deepEqual([...switches], ['enable-lcd-text']);
	switches.clear();
	configureWindowsFontSmoothing(commandLine, profile.path);
	assert.deepEqual([...switches], ['disable-lcd-text']);
});
