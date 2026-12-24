import setiDocument from '../../../extensions/theme-seti/icons/vs-seti-icon-theme.json' with { type: 'json' };
import setiFontUrl from '../../../extensions/theme-seti/icons/seti.woff?url';
import type { IDisposable } from '../../../src/ash/base/common/lifecycle.js';
import { FileIconThemeData } from '../../../src/ash/workbench/services/themes/browser/fileIconThemeData.js';
import { WorkbenchFileIconThemesRegistry } from '../../../src/ash/workbench/services/themes/common/themeExtensionPoints.js';

export async function registerTestSetiTheme(): Promise<IDisposable> {
	const seti = await FileIconThemeData.load('vs-seti', 'Seti', setiDocument, async () => new Uint8Array(await (await fetch(setiFontUrl)).arrayBuffer()));
	const registration = WorkbenchFileIconThemesRegistry.registerThemes();
	registration.replace([seti]);
	return registration;
}
