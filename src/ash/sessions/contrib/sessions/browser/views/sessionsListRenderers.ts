import { h } from '../../../../../base/browser/dom.js';
import { KeybindingLabel } from '../../../../../base/browser/ui/keybindinglabel/keybindinglabel.js';
import type { IListRenderer, IListVirtualDelegate } from '../../../../../base/browser/ui/list/list.js';
import { appendIcon } from '../../../../../base/browser/ui/lxicons/lxicon.js';
import { getKeybindingLabel, KeybindingLabelStyle } from '../../../../../base/common/keybindingLabels.js';
import { DisposableStore, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import type { IKeybindingService } from '../../../../../platform/keybinding/common/keybinding.js';

export interface SessionShortcut {
	readonly id: string;
	readonly label: string;
}

export class SessionShortcutListDelegate implements IListVirtualDelegate<SessionShortcut> {
	getHeight(): number { return 32; }
	getTemplateId(): string { return SessionShortcutListRenderer.ID; }
}

interface ShortcutTemplate {
	readonly container: HTMLElement;
	readonly label: HTMLElement;
	readonly hint: HTMLElement;
	readonly disposables: DisposableStore;
}

export class SessionShortcutListRenderer implements IListRenderer<SessionShortcut, ShortcutTemplate> {
	static readonly ID = 'sessionShortcut';
	readonly templateId = SessionShortcutListRenderer.ID;

	constructor(private readonly keybindings: IKeybindingService | undefined) { }

	renderTemplate(container: HTMLElement): ShortcutTemplate {
		const document = container.ownerDocument;
		appendIcon(Lxicon.add, container);
		const label = h(document, 'span', { className: 'ash-session-shortcut-label' });
		const hint = h(document, 'span', { className: 'ash-session-shortcut-keybinding', attributes: { 'aria-hidden': 'true' } });
		container.append(label, hint);
		return { container, label, hint, disposables: new DisposableStore() };
	}

	renderElement(item: SessionShortcut, _index: number, template: ShortcutTemplate): void {
		template.label.textContent = item.label;
		const keybindings = this.keybindings;
		if (!keybindings) return;
		const shortcut = template.disposables.add(new MutableDisposable<KeybindingLabel>());
		const update = () => {
			const binding = keybindings.lookupKeybinding(item.id);
			if (!binding) {
				template.container.removeAttribute('aria-description');
				shortcut.clear();
				return;
			}
			// Keep the shortcut available to assistive technology even when the keycaps are hidden.
			template.container.setAttribute('aria-description', getKeybindingLabel(binding, KeybindingLabelStyle.Aria));
			if (shortcut.value) shortcut.value.keybinding = binding;
			else shortcut.value = new KeybindingLabel(template.hint, { keybinding: binding, presentation: 'keycap', useArrowSymbols: true });
		};
		template.disposables.add(keybindings.onDidUpdateKeybindings(update));
		update();
	}

	disposeElement(_item: SessionShortcut, _index: number, template: ShortcutTemplate): void {
		template.disposables.clear();
	}

	disposeTemplate(template: ShortcutTemplate): void {
		template.disposables.dispose();
	}
}
