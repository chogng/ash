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
import { localize, localize2 } from '../../../../nls.js';
import { AccessibleViewProviderId, AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import type { ResolvedKeybindingItem } from '../../../../platform/keybinding/common/resolvedKeybindingItem.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IHostService } from '../../../../workbench/services/host/browser/host.js';
import { createWorkbenchDialogOptions } from '../../../../workbench/browser/parts/dialogs/dialog.js';
import { IsSessionsWindowContext } from '../../../../workbench/common/contextkeys.js';
import { DefineKeybindingWidget } from '../../../../workbench/contrib/preferences/browser/keybindingWidgets.js';
import { registerSettingsSection } from '../../../../workbench/contrib/preferences/browser/settingsTreeModels.js';
import { ScreenshotCommandId } from '../../../../workbench/contrib/screenshotTool/common/constants.js';
import { IKeybindingEditingService } from '../../../../workbench/services/keybinding/common/keybindingEditing.js';
import type { ManagementFormField, ManagementFormListRow, ManagementFormModel } from '../../../../workbench/services/management/common/managementForms.js';
import { createShortcutMatcher, getSessionsKeyboardShortcutGroups, onDidChangeSessionsShortcuts } from './sessionsKeyboardShortcuts.js';

export const keyboardShortcutsSettingsTitle = localize2('sessions.shortcuts.settings', 'Keyboard shortcuts');
export const keyboardShortcutsCategory = 'keyboard-shortcuts';
const filterMenuId = 'filter';
const shortcutFilters = [
	{ id: 'modified', label: localize('sessions.shortcuts.modified', 'Modified') },
	{ id: 'conflicts', label: localize('sessions.shortcuts.conflicts', 'Possible Conflicts') },
	{ id: 'unassigned', label: localize('sessions.shortcuts.unassigned', 'Unassigned') },
] as const;
type ShortcutFilter = typeof shortcutFilters[number]['id'];
const windowKeys = new Set([IsSessionsWindowContext.key]);

type ShortcutRow = ManagementFormListRow & { readonly item?: ResolvedKeybindingItem; };
type EditOperation = 'edit' | 'add' | 'reset' | 'remove';

function keyLabel(binding: ResolvedKeybinding): string {
	return getKeybindingLabel(binding, KeybindingLabelStyle.Aria);
}

class KeyboardShortcutsSettingsModel extends Disposable implements ManagementFormModel {
	readonly categoryId = keyboardShortcutsCategory;
	get title() { return keyboardShortcutsSettingsTitle.value; }
	readonly groupId = null;
	readonly hideInnerTitle = true;
	readonly description = '';
	readonly help = localize('sessions.shortcuts.settingsHelp', 'Search by action or key combination. Press Shift+F10 on Edit to add another shortcut, show matching commands or remove a binding. Reset restores the default. Screen Snapshot changes apply to all windows. Other shared user shortcuts are read-only.');
	readonly loadForSearch = true;
	private readonly changed = this._register(new Emitter<void>());
	readonly onDidChange = this.changed.event;
	private readonly reveal = this._register(new Emitter<void>());
	readonly onDidRequestReveal = this.reveal.event;
	private readonly refresh = this._register(new RunOnceScheduler(() => this.updateRows(), 0));
	private rows: ShortcutRow[] = [];
	private filteredRows: readonly ShortcutRow[] = [];
	private query = '';
	private filter: ShortcutFilter | undefined;
	private readonly expanded = new Set<string>();
	private readonly conflicts = new Set<string>();
	private exactKey: ResolvedKeybinding | undefined;
	private visible = false;
	private busy = false;

	constructor(
		private readonly container: HTMLElement,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IKeybindingService private readonly keybindings: IKeybindingService,
		@INotificationService private readonly notifications: INotificationService,
	) {
		super();
		// A profile reload registers several rules before publishing its final snapshot.
		this._register(onDidChangeSessionsShortcuts(keybindings)(() => { if (this.visible) this.refresh.schedule(); }));
	}

	setVisible(visible: boolean): void {
		if (visible === this.visible) return;
		this.visible = visible;
		if (visible) this.refresh.schedule();
		else this.refresh.cancel();
	}

	get fields(): readonly ManagementFormField[] {
		const token = this.filter ? '@' + this.filter : this.exactKey && getKeybindingLabel(this.exactKey);
		const rows = this.filteredRows.length ? this.filteredRows : [
			{ nodeId: 'sessions.shortcuts.empty', label: localize('sessions.shortcuts.noMatches', 'No Agent Window shortcuts match your search.'), actions: [] },
		];
		return [
			{
				kind: 'text', inputType: 'search', id: 'search', enabled: true,
				label: localize('sessions.shortcuts.search', 'Search Agent Window shortcuts'),
				placeholder: localize('sessions.shortcuts.searchPlaceholder', 'Search by feature or key combination'),
				value: this.query, setValue: value => this.setQuery(value),
				headingSearch: {
					atMenuId: filterMenuId,
					token: token ? {
						label: token,
						removeLabel: localize('sessions.shortcuts.removeFilter', 'Remove filter {0}', token),
						remove: () => this.setFilter(undefined),
					} : undefined,
					clear: () => {
						this.query = '';
						this.setFilter(undefined);
					},
				},
			},
			{
				kind: 'headingMenu', id: filterMenuId, textOnly: true, checked: !!token, label: localize('sessions.shortcuts.filter', 'Filter shortcuts'), icon: Lxicon.listFilter,
				actions: [{ id: 'all', label: localize('sessions.search.all', 'All') } as const, ...shortcutFilters].map(({ id, label }) => ({
					id, label, tooltip: '', enabled: true, checked: id === 'all' ? !token : this.filter === id,
					run: () => this.setFilter(id === 'all' ? undefined : id),
				})),
			},
			{ id: 'shortcuts', kind: 'list', projectRows: true, label: this.title, rows, searchRows: this.rows },
		];
	}

	private setFilter(filter: ShortcutFilter | undefined): void {
		this.exactKey = undefined;
		this.filter = filter;
		this.refreshResults();
	}

	private setQuery(value: string): void {
		let selected: ShortcutFilter | undefined;
		const query = value.replace(/(?<!\S)@(\w+)(?=\s|$)/g, (match, name: string) => {
			const filter = shortcutFilters.find(option => option.id === name.toLowerCase());
			if (!filter) return match;
			selected = filter.id;
			return '';
		});
		if (selected) {
			this.query = query.trim();
			this.setFilter(selected);
		} else {
			this.query = value;
			this.refreshResults();
		}
	}

	private refreshResults(): void {
		this.filteredRows = this.filterRows();
		this.changed.fire();
	}

	private filterRows(): ShortcutRow[] {
		const exact = this.exactKey && keyLabel(this.exactKey);
		const query = this.query.replace(/(?<!\S)@(?=\s|$)/g, '').trim();
		if (!query && !this.filter && !exact) return this.rows;
		const matches = query && createShortcutMatcher(query, this.keybindings);
		return this.rows.filter(row => {
			const bindings = row.shortcut!.bindings;
			if (this.filter === 'modified' && !row.item?.userBinding) return false;
			if (this.filter === 'unassigned' && bindings.length) return false;
			if (this.filter === 'conflicts' && !bindings.some(binding => this.conflicts.has(keyLabel(binding)))) return false;
			if (exact && !bindings.some(binding => keyLabel(binding) === exact)) return false;
			return !matches || matches([row.group!.label, row.label, row.item?.command ?? '', ...row.keywords ?? []], bindings);
		});
	}

	private showSame(binding: ResolvedKeybinding): void {
		this.reveal.fire();
		this.exactKey = binding;
		this.filter = undefined;
		this.query = '';
		this.refreshResults();
	}

	private updateRows(): void {
		const rows: ShortcutRow[] = [];
		for (const section of getSessionsKeyboardShortcutGroups(this.keybindings, 'settings')) {
			const group = { id: 'sessions.shortcuts.' + section.id, label: section.title };
			for (const { id, title, keywords, bindings, rules } of section.shortcuts) {
				const nodeId = group.id + '.' + id;
				if (!rules) {
					rows.push({
						group, nodeId, label: title, shortcut: { bindings }, actions: [],
						keywords: [id, ...keywords ?? []],
					});
					continue;
				}
				for (const rule of rules) {
					rows.push(this.row(group, nodeId + '.' + rule.id, title, keywords, rule.item, rule.removal));
				}
			}
		}
		this.conflicts.clear();
		const owners = new Map<string, string>();
		for (const row of rows) {
			for (const binding of row.shortcut!.bindings) {
				const key = keyLabel(binding);
				const owner = row.item?.command ?? row.nodeId!;
				if (owners.has(key) && owners.get(key) !== owner) this.conflicts.add(key);
				owners.set(key, owner);
			}
		}
		this.rows = rows;
		this.refreshResults();
	}

	private row(group: ShortcutRow['group'], nodeId: string, title: string, keywords: readonly string[] | undefined, item: ResolvedKeybindingItem, removal?: ResolvedKeybindingItem): ShortcutRow {
		const binding = item.resolvedKeybinding;
		const unassigned = localize('sessions.shortcuts.unassigned', 'Unassigned');
		const label = binding ? keyLabel(binding) : unassigned;
		const entry = item.userBinding?.entry;
		const editable = item.isDefault || !entry?.systemWide && (item.when
			? ContextKeyExpr.requiresTruthyKeyFrom(item.when, windowKeys)
			: item.command === ScreenshotCommandId);
		const details = this.expanded.has(nodeId);
		const primary: IAction[] = [];
		const menu: IAction[] = [];
		const action = (id: EditOperation, label: string, icon: Icon, inlineLabel?: string) => {
			const action = {
				id: 'shortcuts.' + id, label, icon, tooltip: '', enabled: true, destructive: id === 'remove',
				run: () => this.change(item, title, id, removal),
			};
			menu.push(action);
			if (inlineLabel) {
				const original = id === 'reset' ? (removal ?? item).userBinding?.entry : undefined;
				const key = original?.command?.startsWith('-') && original.key && this.keybindings.resolveUserBinding(original.key);
				const tooltip = key ? localize('sessions.shortcuts.resetDefault', 'Reset to Default ({0})', getKeybindingLabel(key)) : label;
				primary.push({ ...action, label: inlineLabel, tooltip, class: id === 'reset' ? 'ash-settings-shortcut-reset' : undefined });
			}
		};
		if (editable) {
			action('edit', localize('sessions.shortcuts.edit', 'Edit'), Lxicon.edit,
				localize('sessions.shortcuts.editLabel', 'Edit shortcut for {0}, {1}', title, label));
			if (binding) {
				action('add', localize('sessions.shortcuts.add', 'Add Keybinding'), Lxicon.addLarge);
				menu.push({
					id: 'shortcuts.same', label: localize('sessions.shortcuts.same', 'Show Same Keybindings'), icon: Lxicon.searchLarge, tooltip: '', enabled: true,
					run: () => this.showSame(binding),
				}, new Separator());
			}
			menu.push({
				id: 'shortcuts.details', enabled: true, tooltip: '', icon: details ? Lxicon.eyeFilled : Lxicon.eye,
				label: details ? localize('sessions.shortcuts.hideDetails', 'Hide Details') : localize('sessions.shortcuts.details', 'Show Details'),
				run: () => {
					if (details) this.expanded.delete(nodeId);
					else this.expanded.add(nodeId);
					this.updateRows();
				},
			});
			if (entry) action('reset', localize('sessions.shortcuts.reset', 'Reset'), Lxicon.discard,
				localize('sessions.shortcuts.resetLabel', 'Reset shortcut for {0}, {1}', title, label));
			if (binding) action('remove', localize('sessions.shortcuts.remove', 'Remove'), Lxicon.trash);
		}
		const source = entry ? localize('sessions.shortcuts.user', 'User') : localize('sessions.shortcuts.default', 'Default');
		const description = [
			!editable && localize('sessions.shortcuts.readOnly', 'Read-only'),
			details && source,
			details && item.command,
			details && (entry?.when ?? item.when?.serialize()),
		].filter(Boolean).join(' · ');
		return {
			group, nodeId, item, label: title, keywords, actions: [], description,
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

	private checkRecording(item: ResolvedKeybindingItem, key: string | undefined): { enabled: boolean; warning: string; } {
		const binding = key && this.keybindings.resolveUserBinding(key);
		if (!binding) return { enabled: false, warning: '' };
		const label = keyLabel(binding);
		const matches = this.rows.filter(row => row.shortcut?.bindings.some(other => keyLabel(other) === label));
		const names = [...new Set(matches.filter(row => row.item?.command !== item.command).map(row => row.label))];
		return {
			enabled: !matches.some(row => row.item?.command === item.command && row.item?.when?.serialize() === item.when?.serialize()),
			warning: names.length ? localize('sessions.shortcuts.conflict', 'Also used by {0}. These shortcuts may conflict when the actions are available together.', names.join(', ')) : '',
		};
	}

	private async record(item: ResolvedKeybindingItem, title: string, add = false): Promise<string | undefined> {
		const resources = this._register(new DisposableStore());
		try {
			let input: DefineKeybindingWidget | undefined;
			let save: Button | undefined;
			const heading = add ? localize('sessions.shortcuts.recordAdd', 'Add shortcut for {0}', title) : localize('sessions.shortcuts.record', 'Edit shortcut for {0}', title);
			const dialog = resources.add(new Dialog(this.container, heading, [
				localize('sessions.shortcuts.save', 'Save'), localize('sessions.shortcuts.cancel', 'Cancel'),
			], createWorkbenchDialogOptions({
				layout: 'form', cancelId: 1, closeOnBackdropClick: true,
				buttonOptions: [{ styleButton: button => { save = button; button.enabled = false; } }],
				renderBody: body => {
					const help = h(body.ownerDocument, 'p', { attributes: { id: 'sessions-shortcut-record-help' } },
						localize('sessions.shortcuts.recordHelp', 'Press the new shortcut, then Enter to save. Escape clears the keys or cancels an empty recording.'));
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
			}, this.instantiation.getOptional(IHostService))));
			const { button } = await dialog.show();
			return button === 0 ? input?.value : undefined;
		} finally {
			if (this._store.delete(resources)) resources.dispose();
		}
	}
}

registerSettingsSection({
	id: keyboardShortcutsCategory, categoryId: keyboardShortcutsCategory, host: 'sessions',
	createForm: (instantiation, context, owner) => owner.add(instantiation.createInstance(KeyboardShortcutsSettingsModel, context.overlayContainer ?? context.container)),
	accessibleViewProviderId: AccessibleViewProviderId.SessionsSettings,
	accessibilityVerbositySettingId: AccessibilityVerbositySettingId.SessionsSettings,
});
