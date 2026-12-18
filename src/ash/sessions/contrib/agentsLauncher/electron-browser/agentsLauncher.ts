import type { INativeHostApi } from '../../../../platform/native/common/nativeHost.js';
import type { ILogService } from '../../../../platform/log/common/log.js';

export async function canUseTransparentLauncher(
	platform: 'mac' | 'windows' | 'linux', host: Pick<INativeHostApi, 'isGPUCompositingEnabled'>, log: ILogService,
): Promise<boolean> {
	if (platform === 'mac') return true;
	// Software compositing cannot reliably repaint a transparent layered window on Windows.
	if (platform !== 'windows') return false;
	try { return await host.isGPUCompositingEnabled(); }
	catch (error) {
		log.warn('Unable to check GPU compositing for Agents Launcher', error);
		return false;
	}
}
