import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { ButtonActionViewItem, type ActionViewItemOptions } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import type { IAction } from '../../../../base/common/actions.js';
import { DisposableStore, MutableDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import type { IQuickInputService, IQuickPickItem } from '../../../../platform/quickinput/common/quickInput.js';
import type { IEditorPart } from '../../../browser/parts/editor/editorPart.js';
import type { IChangesPickerState } from '../../sessions/common/changesViewService.js';
import { changesScopeLabel, type ChangesViewModel } from './changesViewService.js';

export const VERSIONS_PICKER_ACTION_ID = 'chatEditing.versionsPicker';

export async function pickChangesItem<T extends IQuickPickItem>(
	quickInput: IQuickInputService, items: readonly T[], placeholder: string, signal: AbortSignal,
): Promise<T | undefined> {
	if (signal.aborted) return undefined;
	using resources = new DisposableStore();
	const picker = resources.add(quickInput.createQuickPick<T>());
	picker.items = items;
	picker.sortByLabel = false;
	picker.ariaLabel = picker.placeholder = placeholder;
	return await new Promise<T | undefined>(resolve => {
		resources.add(picker.onDidHide(() => resolve(undefined)));
		resources.add(addDisposableListener(signal, 'abort', () => resolve(undefined), { once: true }));
		resources.add(picker.onDidAccept(() => resolve(picker.selectedItems[0])));
		picker.show();
	});
}

export function pickChangesScope(quickInput: IQuickInputService, state: IChangesPickerState, hasWorkspace: boolean, signal: AbortSignal) {
	const scopes = ['all', 'turn', 'uncommitted', 'branch'] as const;
	return pickChangesItem(quickInput, scopes.filter(scope => hasWorkspace || scope === 'all' || scope === 'turn').map(scope => ({
		scope, label: changesScopeLabel(scope), picked: state.scope === scope,
		description: state.scope === scope && state.label !== changesScopeLabel(scope) ? state.label : undefined,
	})), localize('sessions.changes.chooseScope', 'Choose changes to show'), signal);
}

/** Resolve the group again when its active pane changes, including split editors. */
export class ChangesPickerActionItem extends ButtonActionViewItem {
	constructor(action: IAction, options: ActionViewItemOptions, private readonly editor: IEditorPart, private readonly getView: () => ChangesViewModel | undefined) {
		super(action, { ...options, iconOnly: false });
	}

	override render(container: HTMLElement): void {
		super.render(container);
		const button = this.button.element;
		button.classList.add('ash-changes-picker');
		button.setAttribute('aria-haspopup', 'listbox');
		const arrow = appendIcon(Lxicon.chevronDown, button);
		const stats = h(button.ownerDocument, 'span', { className: 'ash-changes-stats' });
		button.append(stats);
		const subscription = this._register(new MutableDisposable<IDisposable>());
		let current: ChangesViewModel | undefined;
		const update = () => {
			const state = current?.state.get();
			if (!state) return;
			const label = this.getLabel(state);
			this.button.label = label;
			this.button.enabled = !state.draft;
			arrow.hidden = state.draft;
			stats.replaceChildren();
			const summary = this.action.id === VERSIONS_PICKER_ACTION_ID && state.summary;
			let title = label;
			if (summary) {
				title += ' · ' + localize('sessions.changes.count', '{0} changed files', summary.files);
				if (summary.additions || summary.deletions) {
					stats.append(h(button.ownerDocument, 'span', { className: 'ash-changes-stats-added' }, '+' + summary.additions),
						h(button.ownerDocument, 'span', { className: 'ash-changes-stats-removed' }, '−' + summary.deletions));
					title += ' · ' + localize('sessions.changes.summary', '{0} additions, {1} deletions', summary.additions, summary.deletions);
				}
			}
			this.button.setTitle(title);
			button.setAttribute('aria-label', title);
			button.setAttribute('aria-busy', String(state.pending));
		};
		const bind = () => {
			const view = this.getView();
			if (current === view) return;
			current = view;
			subscription.value = current?.state.onDidChange(update);
			update();
		};
		this._register(this.editor.onDidChangeEditors(bind));
		bind();
	}

	protected getLabel(state: IChangesPickerState): string { return state.label; }
}
