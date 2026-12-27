import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseJsonc } from '../../base/common/jsonc.js';
import { FONT_ALIASING_SETTING, parseFontAliasing } from '../../platform/window/common/fontAliasing.js';

// Chromium snapshots LCD text support before the configuration service is ready.
export function configureWindowsFontSmoothing(commandLine: Pick<Electron.CommandLine, 'hasSwitch' | 'appendSwitch'>, profileRoot: string): void {
	if (commandLine.hasSwitch('disable-lcd-text') || commandLine.hasSwitch('enable-lcd-text')) return;
	let enabled: boolean;
	try {
		const settings = parseJsonc(readFileSync(join(profileRoot, 'settings.json'), 'utf8'));
		if (!settings || typeof settings !== 'object' || !(FONT_ALIASING_SETTING in settings)) return;
		enabled = parseFontAliasing(settings[FONT_ALIASING_SETTING]);
	} catch {
		// Missing or invalid settings use the Windows default. Normal startup reports configuration errors.
		return;
	}
	if (enabled) commandLine.appendSwitch('disable-lcd-text');
}
