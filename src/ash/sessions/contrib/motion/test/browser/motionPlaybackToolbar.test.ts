import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { suite, test } from 'mocha';
import { Event } from '../../../../../base/common/event.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { MenuService } from '../../../../../platform/actions/common/menuService.js';
import { createTestMenuToolbarServices } from '../../../../../platform/actions/test/browser/testMenuToolbarServices.js';
import { ContextKeyService, IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { MotionPlaybackToolbar } from '../../browser/motionPlaybackToolbar.js';

suite('Motion playback toolbar', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('runs in a plain footer without a canvas, document or artifact service', () => {
		const { window } = new JSDOM('<footer></footer>');
		try {
			const host = window.document.querySelector('footer')!;
			using context = new ContextKeyService();
			const menus = new MenuService({
				_serviceBrand: undefined, onWillExecuteCommand: Event.None, onDidExecuteCommand: Event.None,
				async executeCommand() { throw new Error('Unexpected command'); },
			}, context);
			using services = createTestMenuToolbarServices(menus, { showContextMenu() { } });
			services.registerInstance(IContextKeyService, context);
			let plays = 0;
			using controls = services.createInstance(MotionPlaybackToolbar, host, {
				togglePlay() { plays++; }, restart() { }, updateVolume() { }, present() { },
				tweaks() { }, comment() { }, chat() { }, addActions: () => [],
			});
			controls.update(false, true, false);
			const play = host.querySelector<HTMLButtonElement>('.ash-floating-toolbar button[aria-label="Play"]')!;
			play.click();
			assert.equal(plays, 1);
			controls.playing = true;
			controls.position = 3200;
			controls.duration = 15000;
			controls.setPresenting(true);
			assert.equal(play.getAttribute('aria-label'), 'Pause');
			assert.equal(host.querySelector('.ash-motion-time')?.textContent, '0:03 / 0:15');
			controls.update(true, true, false);
			assert.ok(play.disabled);
			controls.dispose();
			assert.equal(host.childElementCount, 0);
		} finally {
			window.close();
		}
	});
});
