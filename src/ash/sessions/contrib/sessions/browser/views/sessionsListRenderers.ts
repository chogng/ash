import { h } from '../../../../../base/browser/dom.js';
import { bindSidebarShortcut } from '../../../../browser/parts/sidebar/sidebarShortcut.js';
import type { IListRenderer, IListVirtualDelegate } from '../../../../../base/browser/ui/list/list.js';
import { appendIcon } from '../../../../../base/browser/ui/lxicons/lxicon.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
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
		template.disposables.add(bindSidebarShortcut(template.container, template.hint, item.id, keybindings));
	}

	disposeElement(_item: SessionShortcut, _index: number, template: ShortcutTemplate): void {
		template.disposables.clear();
	}

	disposeTemplate(template: ShortcutTemplate): void {
		template.disposables.dispose();
	}
}
