import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { suite, test } from 'mocha';
import { EnvironmentMainService } from '../../electron-main/environmentMainService.js';

suite('EnvironmentMainService', () => {
	test('resolves development paths, shell arguments, renderer URLs, and sandbox preload', () => {
		const service = new EnvironmentMainService({
			appRoot: '/repo/ash',
			isBuilt: false,
			userDataPath: '/tmp/ash-user-data',
			profileRoot: '/tmp/ash-profile',
			rendererRoot: '/repo/ash/.build/desktop/renderer/ash',
			developmentLauncher: true,
			rendererUrl: 'http://127.0.0.1:5183',
		});

		assert.equal(service.userHome, join('/tmp/ash-user-data', 'User'));
		assert.equal(service.globalStorageHome, join('/tmp/ash-user-data', 'User', 'globalStorage'));
		assert.equal(service.stateResource.fsPath, join('/tmp/ash-user-data', 'User', 'globalStorage', 'storage.json'));
		assert.equal(service.argvResource.fsPath, join('/tmp/ash-profile', 'argv.json'));
		assert.equal(service.themesHome, join('/tmp/ash-profile', 'themes'));
		assert.equal(service.logsHome, join('/tmp/ash-user-data', 'logs'));
		assert.equal(service.sessionDataPath, join('/tmp/ash-user-data', 'session-data'));
		assert.equal(service.codeCachePath, join('/tmp/ash-user-data', 'compile-cache'));
		assert.equal(service.remoteRuntimeDownloadsPath, join('/tmp/ash-user-data', 'remote-runtime-downloads'));
		assert.equal(service.shellCommandInstallerDirectory, join('/repo/ash', 'build', 'code'));
		assert.match(service.utilityOutputPath, /electron-utility$/);
		assert.equal(service.urlProtocol, 'ash');
		assert.deepEqual(service.shellLaunchArguments(), ['/repo/ash', '--user-data-dir=/tmp/ash-user-data']);
		assert.deepEqual(service.parseMainProcessArguments(['/electron', '/repo/ash', '--new-window']), ['--new-window']);
		assert.match(service.resolvePreloadPath('src/ash/platform/browserView/electron-browser/preload-browserView.js'), /preload-browserView\.js$/);

		const workbench = service.resolveRendererEntry('workbench');
		assert.deepEqual(workbench, {
			file: join('/repo/ash/.build/desktop/renderer/ash', 'electron-browser/workbench/workbench.html'),
			url: 'http://127.0.0.1:5183/electron-browser/workbench/workbench.html',
			useDevelopmentUrl: true,
		});
		const sessions = service.resolveRendererEntry('sessions');
		assert.equal(sessions.url, 'http://127.0.0.1:5183/sessions/electron-browser/sessions.html');
		const preferences = service.createSandboxWebPreferences();
		assert.equal(preferences.additionalArguments.length, 1);
		assert.match(preferences.additionalArguments[0]!, /^--ash-os-release=.+/u);
		assert.match(preferences.preload, /preload\.cjs$/);
	});

	test('resolves packaged paths, file entry URLs, and built sandbox arguments', () => {
		const service = new EnvironmentMainService({
			appRoot: '/Applications/Ash.app/Contents/Resources/app',
			isBuilt: true,
			userDataPath: '/Users/test/Library/Application Support/Ash',
			profileRoot: '/Users/test/.ash',
			rendererRoot: '/Applications/Ash.app/Contents/Resources/app/dist/renderer/ash',
			developmentLauncher: false,
			rendererUrl: 'http://127.0.0.1:5183',
		});

		assert.deepEqual(service.shellLaunchArguments(), ['--user-data-dir=/Users/test/Library/Application Support/Ash']);
		assert.deepEqual(service.parseMainProcessArguments(['/Applications/Ash.app/Contents/MacOS/Ash', '--agents-window']), ['--agents-window']);
		assert.equal(service.mainOutputPath, join('/Applications/Ash.app/Contents/Resources/app', 'dist', 'main'));
		assert.equal(service.shellCommandInstallerDirectory, join('/Applications/Ash.app/Contents/Resources/app', 'resources', 'cli'));
		const remoteInstall = service.resolveRendererEntry('remoteRuntimeInstall');
		const expectedFile = join('/Applications/Ash.app/Contents/Resources/app/dist/renderer/ash', 'electron-browser/remote-runtime-install/remoteRuntimeInstall.html');
		assert.deepEqual(remoteInstall, {
			file: expectedFile,
			url: pathToFileURL(expectedFile).href,
			useDevelopmentUrl: false,
		});
		const preferences = service.createSandboxWebPreferences();
		assert.equal(preferences.additionalArguments.length, 2);
		assert.match(preferences.additionalArguments[0]!, /^--ash-os-release=.+/u);
		assert.equal(preferences.additionalArguments[1], '--ash-is-built');
		assert.equal(preferences.preload, join('/Applications/Ash.app/Contents/Resources/app', 'dist/preload/src/ash/base/parts/sandbox/electron-browser/preload.cjs'));
	});
});
