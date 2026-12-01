import type { DisposableStore } from '../../../../base/common/lifecycle.js';
import { AccessibilityVerbositySettingId, type IAccessibleViewService } from '../../../../platform/accessibility/browser/accessibleView.js';
import type { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import type { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';

export const botsFocusContext = 'sessionsBotsFocused';

export function bindBotAccessibility(
	root: HTMLElement, owner: DisposableStore, contexts: IContextKeyService,
	accessibleViews: IAccessibleViewService, configuration: IConfigurationService,
): void {
	owner.add(contexts.createScoped(root)).createKey(botsFocusContext, true);
	const update = () => {
		const hint = accessibleViews.getOpenAriaHint(AccessibilityVerbositySettingId.Bots);
		if (hint) root.setAttribute('aria-description', hint);
		else root.removeAttribute('aria-description');
	};
	owner.add(configuration.onDidChangeConfiguration(event => {
		if (event.affectsConfiguration(AccessibilityVerbositySettingId.Bots)) update();
	}));
	update();
}
