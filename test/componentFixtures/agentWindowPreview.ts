import { environment } from '../../src/ash/base/common/platform.js';
import { createColorTheme } from '../../src/ash/platform/theme/common/colorTheme.js';
import type { IColorTheme } from '../../src/ash/platform/theme/common/themeService.js';
import '../../src/ash/workbench/common/theme.js';
import { getSessionsWindowColorOverrides } from '../../src/ash/workbench/contrib/sessions/common/theme.js';
import '../../src/ash/workbench/browser/style.js';
import '../../src/ash/sessions/browser/media/style.css';
import '../../src/ash/sessions/browser/media/workbench.css';
import '../../src/ash/sessions/browser/media/notifications.css';

/** Use the same palette for CSS, programmatic colors and the foundation samples. */
export function createAgentWindowPreview(root: HTMLElement, baseTheme: IColorTheme) {
	const theme = createColorTheme({
		id: baseTheme.id, label: baseTheme.label, colorScheme: baseTheme.colorScheme, baseTheme,
		colorOverrides: getSessionsWindowColorOverrides(baseTheme, 'warm'),
		allowUnregisteredColorOverrides: true,
	});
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
	return { host, theme };
}
