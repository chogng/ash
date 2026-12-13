import { h } from '../../../../base/browser/dom.js';
import { status } from '../../../../base/browser/ui/aria/aria.js';
import type { Button } from '../../../../base/browser/ui/button/button.js';
import { Dialog } from '../../../../base/browser/ui/dialog/dialog.js';
import { Separator, type IAction } from '../../../../base/common/actions.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { Emitter } from '../../../../base/common/event.js';
import { getKeybindingLabel, KeybindingLabelStyle } from '../../../../base/common/keybindingLabels.js';
import type { Icon } from '../../../../base/common/icon.js';
import type { ResolvedKeybinding } from '../../../../base/common/keybindings.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { AccessibleViewProviderId, AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { ResolvedKeybindingItem } from '../../../../platform/keybinding/common/resolvedKeybindingItem.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { createWorkbenchDialogOptions } from '../../../../workbench/browser/parts/dialogs/dialog.js';
import { IsSessionsWindowContext } from '../../../../workbench/common/contextkeys.js';
import { DefineKeybindingWidget } from '../../../../workbench/contrib/preferences/browser/keybindingWidgets.js';
import { registerSettingsSection } from '../../../../workbench/contrib/preferences/browser/settingsTreeModels.js';
import { ScreenshotCommandId } from '../../../../workbench/contrib/screenshotTool/common/constants.js';
import { IKeybindingEditingService } from '../../../../workbench/services/keybinding/common/keybindingEditing.js';
import type { ManagementFormField, ManagementFormListRow, ManagementFormModel } from '../../../../workbench/services/management/common/managementForms.js';
import { findKeybindingRemoval } from '../../../../workbench/services/preferences/browser/keybindingsEditorModel.js';
import { getSessionsKeyboardShortcutGroups } from './sessionsKeyboardShortcuts.js';

export const keyboardShortcutsSettingsTitle = () => localize('sessions.shortcuts.settings', 'Keyboard Shortcuts');
const categoryId = 'keyboard-shortcuts';
const windowKeys = new Set([IsSessionsWindowContext.key]);

type ShortcutRow = ManagementFormListRow & { readonly item?: ResolvedKeybindingItem; };
type EditOperation = 'edit' | 'add' | 'reset' | 'remove';

function keyLabel(binding: ResolvedKeybinding): string {
	return getKeybindingLabel(binding, KeybindingLabelStyle.Aria);
}

// Both windows register the same desktop snapshot shortcut. Keep its replacement and removal shared.
function scopedDefault(item: ResolvedKeybindingItem): ResolvedKeybindingItem {
	if (item.command === ScreenshotCommandId || (item.when && ContextKeyExpr.requiresTruthyKeyFrom(item.when, windowKeys))) return item;
	const when = ContextKeyExpr.and(IsSessionsWindowContext.isEqualTo(true), item.when);
	return new ResolvedKeybindingItem(item.resolvedKeybinding, item.command, item.commandArgs, when, true, item.extensionId, item.isBuiltinExtension, undefined, item.defaultKey);
}

class KeyboardShortcutsSettingsModel extends Disposable implements ManagementFormModel {
	readonly categoryId = categoryId;
	readonly title = keyboardShortcutsSettingsTitle();
	readonly groupId = null;
	readonly hideInnerTitle = true;
	readonly description = '';
	readonly help = localize('sessions.shortcuts.settingsHelp', 'Search by action or record a shortcut. Press Shift+F10 on Edit to add another shortcut, show matching commands or remove a binding. Reset restores the default. Screen Snapshot changes apply to all windows. Other shared user shortcuts are read-only.');
	readonly loadForSearch = true;
	private readonly changed = this._register(new Emitter<void>());
	readonly onDidChange = this.changed.event;
	private readonly reveal = this._register(new Emitter<void>());
	readonly onDidRequestReveal = this.reveal.event;
	private readonly refresh = this._register(new RunOnceScheduler(() => this.updateRows(), 0));
	private rows: ShortcutRow[] = [];
	private modifiedOnly = false;
	private exactKey: ResolvedKeybinding | undefined;
	private details = false;
	private visible = false;
	private busy = false;

	constructor(
		private readonly container: HTMLElement,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IKeybindingService private readonly keybindings: IKeybindingService,
		@IContextKeyService private readonly context: IContextKeyService,
		@INotificationService private readonly notifications: INotificationService,
	) {
		super();
		// A profile reload registers several rules before publishing its final snapshot.
		this._register(keybindings.onDidUpdateKeybindings(() => { if (this.visible) this.refresh.schedule(); }));
	}

	setVisible(visible: boolean): void {
		if (visible === this.visible) return;
		this.visible = visible;
		if (visible) this.refresh.schedule();
		else this.refresh.cancel();
	}

	get fields(): readonly ManagementFormField[] {
		const exact = this.exactKey && keyLabel(this.exactKey);
		const rows = this.rows.filter(row => (!this.modifiedOnly || row.item?.userBinding)
			&& (!exact || row.shortcut?.bindings.some(binding => keyLabel(binding) === exact)));
		if (!rows.length) {
			rows.push({ nodeId: 'sessions.shortcuts.empty', label: localize('sessions.shortcuts.noMatches', 'No Agent Window shortcuts match your search.'), actions: [] });
		}
		return [
			{
				kind: 'tabs', id: 'scope', label: localize('sessions.shortcuts.filter', 'Filter shortcuts'),
				options: [
					{ id: 'all', label: localize('sessions.shortcuts.filterAll', 'All') },
					{ id: 'modified', label: localize('sessions.shortcuts.modified', 'Modified') },
				],
				value: this.modifiedOnly ? 'modified' : 'all',
				setValue: value => { this.modifiedOnly = value === 'modified'; this.changed.fire(); },
			},
			{
				kind: 'action', id: 'clear', presentation: 'heading', enabled: true, collapseToIcon: true, hidden: !this.exactKey,
				label: localize('sessions.shortcuts.clearFilter', 'Clear {0}', this.exactKey ? getKeybindingLabel(this.exactKey) : ''), icon: Lxicon.close,
				run: async () => { this.exactKey = undefined; this.updateRows(); },
			},
			{
				kind: 'action', id: 'record', presentation: 'heading', enabled: true, collapseToIcon: true, hasPopup: 'dialog',
				label: localize('sessions.shortcuts.recordKeys', 'Record Keys'), icon: Lxicon.recordKeys,
				run: async () => {
					const key = await this.record();
					const binding = key && this.keybindings.resolveUserBinding(key);
					if (binding && !this.isDisposed) this.showSame(binding);
				},
			},
			{
				kind: 'action', id: 'details', presentation: 'heading', enabled: true, collapseToIcon: true, icon: this.details ? Lxicon.eyeFilled : Lxicon.eye,
				label: this.details ? localize('sessions.shortcuts.hideDetails', 'Hide Details') : localize('sessions.shortcuts.details', 'Show Details'),
				run: async () => { this.details = !this.details; this.updateRows(); },
			},
			{ id: 'shortcuts', kind: 'list', projectRows: true, label: this.title, rows, searchRows: this.rows },
		];
	}

	private showSame(binding: ResolvedKeybinding): void {
		this.reveal.fire();
		this.exactKey = binding;
		this.modifiedOnly = false;
		this.updateRows();
	}

	private updateRows(): void {
		const rows: ShortcutRow[] = [];
		for (const section of getSessionsKeyboardShortcutGroups(this.keybindings, this.context, 'settings')) {
			const group = { id: 'sessions.shortcuts.' + section.id, label: section.title };
			for (const { id, title, bindings, rules } of section.shortcuts) {
				const nodeId = group.id + '.' + id;
				if (!rules) {
					rows.push({
						group, nodeId, label: title, shortcut: { bindings }, actions: [],
						description: this.details ? localize('sessions.shortcuts.fixed', 'Built-in · Read-only') : undefined
					});
					continue;
				}
				const users = new Set(rules.filter(rule => !rule.isDefault && !rule.isRemoval));
				const removals = rules.filter(rule => rule.isRemoval);
				for (const original of rules.filter(rule => rule.isDefault)) {
					const scoped = scopedDefault(original);
					const removal = findKeybindingRemoval(scoped, removals) ?? findKeybindingRemoval(original, removals);
					let item = scoped;
					if (removal) {
						// A replacement is stored as two independent rules. Preserve the
						// row and focus when either side changes or is reset.
						const candidates = [...users].filter(rule => rule.userBinding!.entry.when === removal.userBinding!.entry.when);
						const replacement = candidates.find(rule => rule.userBinding!.index === removal.userBinding!.index - 1) ?? candidates[0];
						if (replacement) users.delete(replacement);
						item = replacement ?? new ResolvedKeybindingItem(undefined, id, original.commandArgs, removal.when, false, null, false, removal.userBinding);
					}
					const origin = [original.defaultKey ?? keyLabel(original.resolvedKeybinding!), original.when?.serialize()].join('/');
					rows.push(this.row(group, nodeId + '.' + encodeURIComponent(origin), title, item, item.isRemoval ? undefined : removal));
				}
				for (const user of users) rows.push(this.row(group, nodeId + '.user.' + user.userBinding!.index, title, user));
			}
		}
		this.rows = rows;
		this.changed.fire();
	}

	private row(group: ShortcutRow['group'], nodeId: string, title: string, item: ResolvedKeybindingItem, removal?: ResolvedKeybindingItem): ShortcutRow {
		const binding = item.resolvedKeybinding;
		const unassigned = localize('sessions.shortcuts.unassigned', 'Unassigned');
		const label = binding ? keyLabel(binding) : unassigned;
		const entry = item.userBinding?.entry;
		const editable = item.isDefault || !entry?.systemWide && (item.when
			? ContextKeyExpr.requiresTruthyKeyFrom(item.when, windowKeys)
			: item.command === ScreenshotCommandId);
		const primary: IAction[] = [];
		const menu: IAction[] = [];
		const action = (id: EditOperation, label: string, icon: Icon, inlineLabel?: string) => {
			const action = {
				id: 'shortcuts.' + id, label, icon, tooltip: '', enabled: true, destructive: id === 'remove',
				run: () => this.change(item, title, id, removal),
			};
			menu.push(action);
			if (inlineLabel) primary.push({ ...action, label: inlineLabel, tooltip: label });
		};
		if (editable) {
			action('edit', localize('sessions.shortcuts.edit', 'Edit'), Lxicon.edit,
				localize('sessions.shortcuts.editLabel', 'Edit shortcut for {0}, {1}', title, label));
			if (binding) {
				action('add', localize('sessions.shortcuts.add', 'Add Keybinding'), Lxicon.add);
				menu.push({
					id: 'shortcuts.same', label: localize('sessions.shortcuts.same', 'Show Same Keybindings'), icon: Lxicon.search, tooltip: '', enabled: true,
					run: () => { this.details = true; this.showSame(binding); },
				}, new Separator());
			}
			if (entry) action('reset', localize('sessions.shortcuts.reset', 'Reset'), Lxicon.discard,
				localize('sessions.shortcuts.resetLabel', 'Reset shortcut for {0}, {1}', title, label));
			if (binding) action('remove', localize('sessions.shortcuts.remove', 'Remove'), Lxicon.trash);
		}
		const source = entry ? localize('sessions.shortcuts.user', 'User') : localize('sessions.shortcuts.default', 'Default');
		const description = [
			!editable && localize('sessions.shortcuts.readOnly', 'Read-only'),
			this.details && source,
			this.details && item.command,
			this.details && (entry?.when ?? item.when?.serialize()),
		].filter(Boolean).join(' · ');
		return {
			group, nodeId, item, label: title, actions: [], description,
			shortcut: {
				bindings: binding ? [binding] : [],
				unassignedLabel: binding ? undefined : unassigned,
				modifiedLabel: entry ? localize('sessions.shortcuts.modified', 'Modified') : undefined,
			},
			toolbar: editable ? { primary, menu, moreLabel: localize('sessions.shortcuts.more', 'More actions for {0}, {1}', title, label) } : undefined,
		};
	}

	private async change(item: ResolvedKeybindingItem, title: string, operation: EditOperation, removal?: ResolvedKeybindingItem): Promise<void> {
		if (this.busy) return;
		this.busy = true;
		try {
			const editing = this.instantiation.invokeFunction(accessor => accessor.get(IKeybindingEditingService));
			if (operation === 'remove') return await editing.removeKeybinding(item);
			if (operation === 'reset') return await editing.resetKeybinding(item, removal);
			const key = await this.record(item, title, operation === 'add');
			if (!key || this.isDisposed) return;
			const when = item.userBinding?.entry.when ?? item.when?.serialize();
			if (operation === 'add') await editing.addKeybinding(item, key, when);
			else await editing.editKeybinding(item, key, when, false);
		} catch (error) {
			this.notifications.error(localize('sessions.shortcuts.saveError', 'Could not update the shortcut. {0}', String(error)));
		} finally {
			this.busy = false;
		}
	}

	private checkRecording(item: ResolvedKeybindingItem | undefined, key: string | undefined): { enabled: boolean; warning: string; } {
		const binding = key && this.keybindings.resolveUserBinding(key);
		if (!binding) return { enabled: false, warning: '' };
		if (!item) return { enabled: true, warning: '' };
		const label = keyLabel(binding);
		const matches = this.rows.filter(row => row.shortcut?.bindings.some(other => keyLabel(other) === label));
		const names = [...new Set(matches.filter(row => row.item?.command !== item.command).map(row => row.label))];
		return {
			enabled: !matches.some(row => row.item?.command === item.command && row.item?.when?.serialize() === item.when?.serialize()),
			warning: names.length ? localize('sessions.shortcuts.conflict', 'Also used by {0}. These shortcuts may conflict when the actions are available together.', names.join(', ')) : '',
		};
	}

	private async record(item?: ResolvedKeybindingItem, title?: string, add = false): Promise<string | undefined> {
		const resources = this._register(new DisposableStore());
		try {
			let input: DefineKeybindingWidget | undefined;
			let save: Button | undefined;
			const heading = !title ? localize('sessions.shortcuts.recordKeys', 'Record Keys')
				: add ? localize('sessions.shortcuts.recordAdd', 'Add shortcut for {0}', title) : localize('sessions.shortcuts.record', 'Edit shortcut for {0}', title);
			const dialog = resources.add(new Dialog(this.container, heading, [
				item ? localize('sessions.shortcuts.save', 'Save') : localize('sessions.shortcuts.find', 'Search'), localize('sessions.shortcuts.cancel', 'Cancel'),
			], createWorkbenchDialogOptions({
				layout: 'form', cancelId: 1, closeOnBackdropClick: true,
				buttonOptions: [{ styleButton: button => { save = button; button.enabled = false; } }],
				renderBody: body => {
					const help = h(body.ownerDocument, 'p', { attributes: { id: 'sessions-shortcut-record-help' } },
						item ? localize('sessions.shortcuts.recordHelp', 'Press the new shortcut, then Enter to save. Escape clears the keys or cancels an empty recording.')
							: localize('sessions.shortcuts.findHelp', 'Press a shortcut, then Enter to show all matching commands. Escape clears the keys or cancels an empty recording.'));
					body.append(help);
					const widget = input = resources.add(this.instantiation.createInstance(DefineKeybindingWidget, body, { useArrowSymbols: true }));
					widget.setAriaDescribedBy(help.id);
					const warning = h(body.ownerDocument, 'p', { attributes: { role: 'alert' } });
					warning.hidden = true;
					body.append(warning);
					resources.add(widget.onDidChange(message => {
						status(message);
						const result = this.checkRecording(item, widget.value);
						warning.hidden = !result.warning;
						warning.textContent = result.warning;
						if (save) save.enabled = result.enabled;
					}));
				},
			})));
			const { button } = await dialog.show();
			return button === 0 ? input?.value : undefined;
		} finally {
			if (this._store.delete(resources)) resources.dispose();
		}
	}
}

registerSettingsSection({
	id: categoryId, categoryId, host: 'sessions', editorToolbar: true,
	createForm: (instantiation, context, owner) => owner.add(instantiation.createInstance(KeyboardShortcutsSettingsModel, context.overlayContainer ?? context.container)),
	accessibleViewProviderId: AccessibleViewProviderId.SessionsSettings,
	accessibilityVerbositySettingId: AccessibilityVerbositySettingId.SessionsSettings,
});
