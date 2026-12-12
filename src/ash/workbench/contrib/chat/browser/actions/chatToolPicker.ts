import { addDisposableListener } from '../../../../../base/browser/dom.js';
import { DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../nls.js';
import { chatToolDescription } from '../tools/chatToolDescriptions.js';
import { groupChatTools } from '../tools/chatToolGroups.js';
import type { ILanguageModelToolCatalog } from '../../common/tools/languageModelToolsService.js';
import type { IQuickInputService, IQuickTreeItem } from '../../../../../platform/quickinput/common/quickInput.js';
import { maxDisabledChatTools } from '../../../../services/chat/common/chatContextService.js';
import Severity from '../../../../../base/common/severity.js';

interface ToolPick extends IQuickTreeItem {
	readonly id: string;
	readonly toolName?: string;
	readonly children?: readonly ToolPick[];
}

/** Edits an unsent selection. Escape discards it; Apply commits it to the originating composer. */
export function showToolsPicker(quickInput: IQuickInputService, toolsService: ILanguageModelToolCatalog, currentDisabled: readonly string[], signal: AbortSignal): Promise<readonly string[] | undefined> {
	const resources = new DisposableStore();
	const picker = resources.add(quickInput.createQuickTree<ToolPick>());
	resources.add(toDisposable(() => picker.hide()));
	const disabled = new Set(currentDisabled);
	picker.title = localize('chat.tools.configureLabel', 'Configure tools');
	picker.placeholder = localize('chat.tools.configureTreeHint', 'Search tools; use Space to toggle tools or sets, and Enter to apply.');
	picker.ariaLabel = localize('chat.tools.configureLabel', 'Configure tools');
	picker.description = localize('chat.tools.selectionDescription', 'Select a group to change all of its tools. Changes apply only to this chat.');
	picker.matchOnDescription = true;
	picker.sortByLabel = false;
	return new Promise(resolve => {
		let settled = false;
		const finish = (result?: readonly string[]): void => {
			if (settled) { return; }
			settled = true;
			resolve(result);
			resources.dispose();
		};
		const render = (): void => {
			const active = picker.activeItems[0]?.id;
			const byId = new Map<string, ToolPick>();
			const retain = (item: ToolPick) => { byId.set(item.id, item); return item; };
			const items = groupChatTools(toolsService, false).map(section => retain({
				id: `source:${section.id}`, label: section.label,
				children: section.groups.map(group => retain({
					id: `group:${group.id}`, label: group.label, description: group.description,
					children: group.tools.map(tool => retain({
						id: `tool:${tool.id}`, toolName: tool.id, label: tool.displayName,
						description: chatToolDescription(tool), checked: !disabled.has(tool.id),
					})),
				})),
			}));
			picker.setItemTree(items);
			const retained = active && byId.get(active);
			if (retained) picker.activeItems = [retained];
		};
		resources.add(toolsService.onDidChangeTools(() => render()));
		resources.add(picker.onDidChangeCheckedLeafItems(items => {
			const enabled = new Set(items.map(item => item.toolName));
			for (const tool of toolsService.getAllToolsIncludingDisabled()) {
				if (tool.exposure === 'hidden') continue;
				if (enabled.has(tool.id)) disabled.delete(tool.id);
				else disabled.add(tool.id);
			}
			picker.validationMessage = undefined;
		}));
		resources.add(picker.onDidAccept(() => {
			if (disabled.size > maxDisabledChatTools) {
				picker.severity = Severity.Error;
				picker.validationMessage = localize('chat.tools.selectionLimit', 'Select at most 4096 disabled tools. Enable some tools before applying.');
				return;
			}
			finish([...disabled].sort());
		}));
		resources.add(picker.onDidHide(() => finish()));
		resources.add(addDisposableListener(signal, 'abort', () => finish()));
		if (signal.aborted) { finish(); return; }
		render();
		picker.show();
	});
}
