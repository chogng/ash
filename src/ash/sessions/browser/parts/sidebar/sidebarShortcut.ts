import { KeybindingLabel } from '../../../../base/browser/ui/keybindinglabel/keybindinglabel.js';
import type { Event } from '../../../../base/common/event.js';
import { getKeybindingLabel, KeybindingLabelStyle } from '../../../../base/common/keybindingLabels.js';
import { DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import type { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import type { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';

export function bindSidebarShortcut(target: HTMLElement, hint: HTMLElement, command: string, keybindings: IKeybindingService, context?: IContextKeyService, onDidChange?: Event<unknown>): DisposableStore {
	const store = new DisposableStore();
	const shortcut = store.add(new MutableDisposable<KeybindingLabel>());
	const update = () => {
		const binding = keybindings.lookupKeybinding(command, context);
		if (!binding) {
			target.removeAttribute('aria-description');
			shortcut.clear();
			return;
		}
		// Keep the shortcut available to assistive technology even when the keycaps are hidden.
		target.setAttribute('aria-description', getKeybindingLabel(binding, KeybindingLabelStyle.Aria));
		if (shortcut.value) shortcut.value.keybinding = binding;
		else shortcut.value = new KeybindingLabel(hint, { keybinding: binding, presentation: 'keycap', useArrowSymbols: true });
	};
	store.add(keybindings.onDidUpdateKeybindings(update));
	if (onDidChange) store.add(onDidChange(update));
	update();
	return store;
}
