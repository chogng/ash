import { KeybindingLabel } from '../../../../../../base/browser/ui/keybindinglabel/keybindinglabel.js';
import type { Event } from '../../../../../../base/common/event.js';
import { getKeybindingLabel, KeybindingLabelStyle } from '../../../../../../base/common/keybindingLabels.js';
import { DisposableStore, MutableDisposable } from '../../../../../../base/common/lifecycle.js';
import type { IContextKeyService } from '../../../../../../platform/contextkey/browser/contextKeyService.js';
import type { IKeybindingService } from '../../../../../../platform/keybinding/common/keybinding.js';

export function bindSidebarShortcut(target: HTMLElement, hint: HTMLElement, command: string, keybindings: IKeybindingService, context?: IContextKeyService, onDidChange?: Event<unknown>, getDescription?: () => string | undefined): DisposableStore {
	const store = new DisposableStore();
	const shortcut = store.add(new MutableDisposable<KeybindingLabel>());
	const update = () => {
		const binding = keybindings.lookupKeybinding(command, context);
		// Keep the shortcut available alongside the row description even when the keycaps are hidden.
		const description = [getDescription?.(), binding && getKeybindingLabel(binding, KeybindingLabelStyle.Aria)].filter(Boolean).join(' ');
		if (description) target.setAttribute('aria-description', description);
		else target.removeAttribute('aria-description');
		if (!binding) {
			shortcut.clear();
			return;
		}
		if (shortcut.value) shortcut.value.keybinding = binding;
		else shortcut.value = new KeybindingLabel(hint, { keybinding: binding, presentation: 'keycap', useArrowSymbols: true });
	};
	store.add(keybindings.onDidUpdateKeybindings(update));
	if (onDidChange) store.add(onDidChange(update));
	update();
	return store;
}
