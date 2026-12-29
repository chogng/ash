import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { suite, test } from 'mocha';
import { OperatingSystem } from '../../../../base/common/platform.js';
import { collapseTildePath, escapeNonWindowsPath, sanitizeCwd } from '../../common/terminalEnvironment.js';
import { GeneralShellType, PosixShellType } from '../../common/terminal.js';

suite('Terminal launch environment operations', () => {
	test('history labels compare complete path segments with the terminal OS and keep the requested separator', () => {
		const { Linux, Macintosh, Windows } = OperatingSystem;
		assert.equal(collapseTildePath('/home/DEV/Repo', '/home/dev', Linux), '/home/DEV/Repo');
		assert.equal(collapseTildePath('/home/dev2/Repo', '/home/dev', Linux), '/home/dev2/Repo');
		assert.equal(collapseTildePath('/home/dev/', '/home/dev', Linux), '~');
		assert.equal(collapseTildePath('/home/dev/a\\b', '/home/dev/', Linux), '~/a\\b');
		assert.equal(collapseTildePath('/Users/DEV/Repo', '/Users/dev', Macintosh), '~/Repo');
		assert.equal(collapseTildePath('/c:/users/DEV/Code/Repo', 'C:\\Users\\dev', Windows, '/'), '~/Code/Repo');
		assert.equal(collapseTildePath('c:\\users\\DEV\\Code\\Repo', 'C:\\Users\\dev\\', Windows), '~\\Code\\Repo');
		assert.equal(collapseTildePath('C:\\users', 'C:\\', Windows), 'C:\\users');
		assert.equal(collapseTildePath('/home/dev', '/', Linux), '/home/dev');
		assert.equal(collapseTildePath(undefined, '/home/dev', Linux), '');
	});

	test('literal POSIX arguments retain quotes, Unicode and shell expansion characters', function () {
		if (process.platform === 'win32') this.skip();
		const value = '中文🙂 $HOME $(printf injected) a\'";tail\\';
		const output = execFileSync('/bin/sh', ['-c', `printf %s ${escapeNonWindowsPath(value)}`], { encoding: 'utf8' });
		assert.equal(output, value);
	});

	test('PowerShell and Fish use their own single-quote rules', () => {
		assert.equal(escapeNonWindowsPath("one'two", GeneralShellType.PowerShell), "'one''two'");
		assert.equal(escapeNonWindowsPath("one\\two'three", PosixShellType.Fish), "'one\\\\two\\'three'");
	});

	test('cwd normalization follows the execution host and leaves ordinary quoted filename characters intact', () => {
		assert.equal(sanitizeCwd('"c:\\workspace"', OperatingSystem.Windows), 'C:\\workspace');
		assert.equal(sanitizeCwd("'/workspace/中文'", OperatingSystem.Linux), '/workspace/中文');
		assert.equal(sanitizeCwd('c:/workspace', OperatingSystem.Linux), 'c:/workspace');
		assert.equal(sanitizeCwd('"/workspace\'', OperatingSystem.Linux), '"/workspace\'');
	});
});
