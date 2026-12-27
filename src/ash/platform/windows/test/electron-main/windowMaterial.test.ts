import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'mocha';
import { toDisposable } from '../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLoggerService } from '../../../log/common/log.js';
import { WindowMaterialController, type IWindowMaterialHost } from '../../electron-main/windowMaterial.js';

ensureNoDisposablesAreLeakedInTestSuite();

const light = { sidebarWidth: 300, dark: false };

function createWindow() {
	const changes: unknown[] = [];
	let devToolsOpen = false;
	const webContents = Object.assign(new EventEmitter(), {
		getZoomFactor: () => 1.25,
		isDevToolsOpened: () => devToolsOpen,
	});
	const window: IWindowMaterialHost = {
		setBackgroundColor: color => changes.push(color),
		setBackgroundMaterial: material => changes.push(material),
		setVibrancy: type => changes.push(type),
		getNativeWindowHandle: () => Buffer.alloc(8),
		getContentSize: () => [900, 700],
		webContents,
		isDestroyed: () => false,
	};
	function setDevToolsOpen(open: boolean): void {
		devToolsOpen = open;
		webContents.emit(open ? 'devtools-opened' : 'devtools-closed');
	}
	return { changes, window, webContents, setDevToolsOpen };
}

test('Mica survives splash updates and restores the latest opaque background', () => {
	using log = new NullLoggerService();
	const { window, changes } = createWindow();
	using controller = new WindowMaterialController(window, '#fafafa', log, 'win32', '10.0.22621');
	assert.equal(controller.apply(light), 'mica');
	controller.setBackgroundColor('#1f1f1f');
	assert.equal(controller.apply({ ...light, dark: true }), 'mica');
	assert.deepEqual(changes, ['mica', '#00000000']);
	assert.equal(controller.apply(null), 'none');
	controller.setBackgroundColor('#eeeeee');
	assert.deepEqual(changes.slice(2), ['#1f1f1f', 'none', '#eeeeee']);
});

test('unsupported platforms and older Windows builds retain the theme background', () => {
	using log = new NullLoggerService();
	for (const platform of ['linux', 'win32'] as const) {
		const { window, changes } = createWindow();
		using controller = new WindowMaterialController(window, '#fafafa', log, platform, '10.0.22000');
		assert.equal(controller.apply(light), 'none');
		assert.deepEqual(changes, []);
	}
});

test('AppKit sidebar follows zoom, bounds and appearance without replacing the view', () => {
	using log = new NullLoggerService();
	const { window, changes } = createWindow();
	using controller = new WindowMaterialController(window, '#ffffff', log, 'darwin', '27.0', () => {
		changes.push('create');
		return Object.assign(toDisposable(() => changes.push('release')), { layout: (...args: unknown[]) => changes.push(args) });
	});
	assert.equal(controller.apply(light), 'appkit-sidebar');
	assert.equal(controller.apply({ sidebarWidth: 1000, dark: true }), 'appkit-sidebar');
	controller.dispose();
	assert.deepEqual(changes, ['create', [375, 700, false, 0xfa], '#00000000', [900, 700, true, 0x1f], 'release', '#ffffff']);
});

test('macOS uses the workbench color behind DevTools and restores transparency only for active materials', () => {
	using log = new NullLoggerService();
	const { window, changes, webContents, setDevToolsOpen } = createWindow();
	using controller = new WindowMaterialController(window, '#fafafa', log, 'darwin', '27.0', () =>
		Object.assign(toDisposable(() => { }), { layout() { } }));
	assert.equal(controller.apply(light), 'appkit-sidebar');
	setDevToolsOpen(true);
	controller.setBackgroundColor('#1f1f1f');
	setDevToolsOpen(false);
	assert.deepEqual(changes, ['#00000000', '#fafafa', '#1f1f1f', '#00000000']);

	controller.apply(null);
	setDevToolsOpen(true);
	assert.equal(controller.apply({ ...light, dark: true }), 'appkit-sidebar');
	assert.equal(changes.at(-1), '#1f1f1f');
	controller.apply(null);
	setDevToolsOpen(false);
	assert.equal(changes.at(-1), '#1f1f1f');
	controller.dispose();
	assert.equal(webContents.listenerCount('devtools-opened'), 0);
	assert.equal(webContents.listenerCount('devtools-closed'), 0);
});

test('failed AppKit sidebar layout releases its view before switching to vibrancy', () => {
	using log = new NullLoggerService();
	const { window, changes } = createWindow();
	using controller = new WindowMaterialController(window, '#ffffff', log, 'darwin', '27.0', () =>
		Object.assign(toDisposable(() => changes.push('release')), {
			layout(width: number) { if (width > 400) throw new Error('Layout failed'); },
		}));
	assert.equal(controller.apply(light), 'appkit-sidebar');
	assert.equal(controller.apply({ ...light, sidebarWidth: 400 }), 'sidebar-vibrancy');
	assert.equal(controller.apply(light), 'sidebar-vibrancy');
	controller.dispose();
	assert.deepEqual(changes, ['#00000000', 'release', 'sidebar', '#00000000', '#ffffff', null]);
});

test('older macOS versions use vibrancy without creating a native split view', () => {
	using log = new NullLoggerService();
	const { window, changes } = createWindow();
	using controller = new WindowMaterialController(window, '#fafafa', log, 'darwin', '15.0', () => {
		changes.push('create');
		return undefined;
	});
	assert.equal(controller.apply(light), 'sidebar-vibrancy');
	assert.equal(controller.apply(null), 'none');
	assert.deepEqual(changes, ['sidebar', '#00000000', '#fafafa', null]);
});

test('unavailable native sidebar falls back to opaque when Electron also declines', () => {
	using log = new NullLoggerService();
	const { window, changes } = createWindow();
	using controller = new WindowMaterialController(window, '#fafafa', log, 'darwin', '26.0', () => undefined);
	window.setVibrancy = () => { throw new Error('Not available'); };
	assert.equal(controller.apply(light), 'none');
	assert.deepEqual(changes, []);
});
