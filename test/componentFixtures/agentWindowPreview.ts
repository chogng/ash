import { environment } from '../../src/ash/base/common/platform.js';
import type { IColorTheme } from '../../src/ash/platform/theme/common/themeService.js';
import '../../src/ash/workbench/browser/style.js';
import '../../src/ash/sessions/browser/media/style.css';
import '../../src/ash/sessions/browser/media/workbench.css';
import '../../src/ash/sessions/browser/media/notifications.css';

/** Apply the desktop window's CSS scope and default preferences inside the preview iframe. */
export function createAgentWindowPreview(root: HTMLElement, theme: IColorTheme): HTMLElement {
	root.classList.add('ash-workbench');
	root.dataset.os = environment.os;
	root.dataset.runtime = 'electron';
	root.dataset.colorTheme = theme.id;
	root.dataset.colorScheme = theme.colorScheme;
	const host = root.ownerDocument.createElement('main');
	host.className = 'ash-sessions-window ash-code-sessions-window modern-ui-tabs';
	host.dataset.interfaceFont = 'ash-sans';
	host.dataset.pageTitleFont = 'ash-serif';
	root.append(host);
	return host;
}
