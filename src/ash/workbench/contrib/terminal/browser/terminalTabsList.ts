import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { TabList, type TabListDropPosition } from '../../../../base/browser/ui/tablist/tabList.js';
import { Emitter } from '../../../../base/common/event.js';
import { IconLabel } from '../../../../base/browser/ui/iconlabel/iconlabel.js';
import { DisposableStore, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { killTerminalIcon } from './terminalIcons.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { TerminalInstanceHover } from './terminalTooltip.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { localize } from '../../../../nls.js';
import { IMenuService, MenuId } from '../../../../platform/actions/common/actions.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { colorCssVariable } from '../../../../platform/theme/common/colorUtils.js';
import { TerminalActiveInstanceStateContext, TerminalContextKeys } from '../common/terminalContextKey.js';
import { ITerminalService, ITerminalGroupService, TerminalDataTransfers, type ITerminalInstance } from './terminal.js';
import { InstanceContext, openContextMenu } from './terminalContextMenu.js';
import { terminalProfileIcon } from './terminalIcon.js';
import { TerminalCommandId, type ITerminalStatus } from '../common/terminal.js';

export const enum TerminalTabsListSizes {
	NarrowViewWidth = 46,
	WideViewMinimumWidth = 80,
	DefaultWidth = 120,
	MidpointViewWidth = 63,
	MaximumWidth = 500,
}

interface TerminalTabRow {
	readonly hover: TerminalInstanceHover;
	readonly branch: HTMLElement;
	readonly label: IconLabel;
	splitDescription: string | undefined;
}

/** Owns terminal row identity, input and rendering; geometry belongs to the tabbed view. */
export class TerminalTabList extends TabList<ITerminalInstance> {
	private readonly rows = new Map<ITerminalInstance, TerminalTabRow>();
	private readonly focused = this._register(new Emitter<void>());
	public readonly onDidFocusInstance = this.focused.event;
	private draggedTerminal: ITerminalInstance | undefined;
	private ownsMenu = false;
	private hasLabels = true;
	public get hasText(): boolean { return this.hasLabels; }

	constructor(
		parent: HTMLElement,
		@ITerminalService private readonly terminals: ITerminalService,
		@IMenuService menuService: IMenuService,
		@IContextMenuService private readonly contextMenu: IContextMenuService,
		@IContextKeyService contextKeys: IContextKeyService,
		@ICommandService private readonly commands: ICommandService,
		@ITerminalGroupService private readonly groups: ITerminalGroupService,
		@IInstantiationService private readonly instantiation: IInstantiationService,
	) {
		super(parent, {
			ariaLabel: localize('terminal.tabs.instances', 'Terminal instances'),
			orientation: 'vertical', draggable: true, closeActionIcon: killTerminalIcon,
			onActivate: instance => { this.terminals.setActiveInstance(instance); this.focused.fire(); },
			onClose: instance => { void this.closeTerminal(instance).catch(() => { }); },
			dragAndDrop: {
				canDrop: () => this.draggedTerminal !== undefined,
				onDragStart: (instance, event) => {
					this.draggedTerminal = instance;
					if (instance.resource) event?.dataTransfer?.setData(TerminalDataTransfers.Terminals, JSON.stringify([instance.resource.toString()]));
				},
				onDrop: (target, position) => { if (this.draggedTerminal) this.moveTerminal(this.draggedTerminal, target, position); },
				onDragEnd: () => { this.draggedTerminal = undefined; },
			},
		});
		this.element.classList.add('ash-terminal-tabs');
		// Adjacent rows may belong to different groups. Their drop still changes
		// membership even when a flat tab list would regard it as a no-op.
		this._register(addDisposableListener(this.element, 'dragover', event => {
			if (this.draggedTerminal) event.preventDefault();
		}, true));
		this._register(addDisposableListener(this.element, 'drop', event => {
			const source = this.draggedTerminal;
			if (!source) return;
			const row = (event.target as HTMLElement).closest<HTMLElement>('[role="tab"]');
			const target = this.terminals.instances.find(instance => `${instance.id}-tab` === row?.id);
			const bounds = row?.getBoundingClientRect();
			const position = bounds && event.clientY < bounds.top + bounds.height / 2 ? 'before' : 'after';
			event.preventDefault();
			event.stopImmediatePropagation();
			this.moveTerminal(source, target, position);
			this.draggedTerminal = undefined;
		}, true));
		const scope = this._register(contextKeys.createScoped(this.element));
		const tabsFocus = TerminalContextKeys.tabsFocus.bindTo(scope);
		this._register(addDisposableListener(this.element, 'focusin', () => tabsFocus.set(true)));
		this._register(addDisposableListener(this.element, 'focusout', event => {
			if (!this.element.contains(event.relatedTarget as Node | null)) tabsFocus.set(false);
		}));
		this._register(toDisposable(() => tabsFocus.reset()));
		const state = TerminalActiveInstanceStateContext.bindTo(scope);
		const menu = this._register(menuService.createMenu(MenuId.TerminalInstanceContext, scope));
		const show = (target: HTMLElement, event: MouseEvent): void => {
			const instance = this.terminals.instances.find(instance => `${instance.id}-tab` === target.id);
			if (!instance) return;
			state.set(instance.state);
			openContextMenu(parent.ownerDocument.defaultView!, event, instance, menu, this.contextMenu);
			this.ownsMenu = true;
		};
		this._register(addDisposableListener(this.element, 'contextmenu', event => {
			const tab = (event.target as HTMLElement).closest<HTMLElement>('[role="tab"]');
			if (tab) show(tab, event);
		}));
		this._register(addDisposableListener(this.element, 'keydown', event => {
			if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
			const tab = (event.target as HTMLElement).closest<HTMLElement>('[role="tab"]');
			if (!tab) return;
			event.preventDefault();
			event.stopPropagation();
			const bounds = tab.getBoundingClientRect();
			const targetWindow = parent.ownerDocument.defaultView!;
			show(tab, new targetWindow.MouseEvent('contextmenu', { clientX: bounds.left, clientY: bounds.bottom }));
		}));
		this._register(contextMenu.onDidHideContextMenu(() => { this.ownsMenu = false; }));
		this._register(toDisposable(() => {
			this.draggedTerminal = undefined;
			if (this.ownsMenu) contextMenu.hideContextMenu();
			this.ownsMenu = false;
		}));
		this._register(terminals.onDidChangeInstances(() => this.refresh()));
		this._register(groups.onDidChangeGroups(() => this.refresh()));
		this._register(terminals.onDidChangeActiveInstance(() => this.refresh()));
		this.refresh();
	}

	public refresh(): void {
		// Group membership owns adjacency and pane order; the process list alone can interleave groups.
		const positions = new Map(this.terminals.instances.map((instance, index) => [instance, index]));
		const groups = this.groups.groups.map(group => ({
			members: group.terminalInstances,
			position: Math.min(...group.terminalInstances.map(instance => positions.get(instance) ?? Number.POSITIVE_INFINITY)),
		})).sort((left, right) => left.position - right.position);
		const tabs = groups.flatMap(({ members }, groupIndex) => members.map((instance, index) => {
			const splitDescription = members.length > 1
				? localize('terminal.tabs.splitDescription', 'Split {0} of {1} in terminal group {2}', index + 1, members.length, groupIndex + 1)
				: undefined;
			const branch = members.length < 2 ? '' : index === 0 ? '┌' : index === members.length - 1 ? '└' : '├';
			return {
				id: instance.id, value: instance, label: instance.title, tooltip: '', tabId: `${instance.id}-tab`,
				splitDescription, branch,
				...this.statusPresentation(instance, splitDescription, instance.statusList?.primary),
				...this.statePresentation(instance),
				renderLabel: (container: HTMLElement) => this.renderLabel(container, instance),
			};
		}));
		const active = this.terminals.activeInstance;
		this.setTabs(tabs, tabs.find(tab => tab.value === active)?.id, undefined, () => {
			// A pointer gesture can defer mounting. Apply group metadata and the latest status together.
			for (const tab of tabs) {
				const row = this.rows.get(tab.value)!;
				row.splitDescription = tab.splitDescription;
				row.branch.hidden = !tab.branch;
				row.branch.textContent = tab.branch;
				const status = tab.value.statusList?.primary;
				this.updateLabel(row.label, tab.value, status);
				if (tab.status !== status) this.updateTabPresentation(tab.id, this.statusPresentation(tab.value, tab.splitDescription, status));
				if (tab.state !== tab.value.state) this.updateTabPresentation(tab.id, this.statePresentation(tab.value));
			}
		});
	}

	private renderLabel(container: HTMLElement, instance: ITerminalInstance): IDisposable {
		const lifetime = new DisposableStore();
		const hover = lifetime.add(this.instantiation.createInstance(TerminalInstanceHover, container, instance));
		const branch = h(container.ownerDocument, 'span', { className: 'ash-terminal-group-branch' });
		branch.setAttribute('aria-hidden', 'true');
		container.append(branch);
		const label = lifetime.add(new IconLabel(container, { label: instance.title }));
		const row: TerminalTabRow = { hover, branch, label, splitDescription: undefined };
		this.rows.set(instance, row);
		lifetime.add(toDisposable(() => this.rows.delete(instance)));
		lifetime.add(instance.onDidChangeState(() => this.updateTabPresentation(instance.id, this.statePresentation(instance))));
		if (instance.statusList) lifetime.add(instance.statusList.onDidChangePrimaryStatus(status => {
			this.updateLabel(label, instance, status);
			this.updateTabPresentation(instance.id, this.statusPresentation(instance, row.splitDescription, status));
		}));
		return lifetime;
	}

	private updateLabel(label: IconLabel, instance: ITerminalInstance, status: ITerminalStatus | undefined): void {
		const statusIcon = status?.icon;
		label.setLabel(instance.title, undefined, { icon: statusIcon ?? terminalProfileIcon(instance.profile) });
		label.iconElement.style.color = !statusIcon && instance.profile.color ? `var(${colorCssVariable(instance.profile.color)})` : '';
	}

	private statusPresentation(instance: ITerminalInstance, splitDescription: string | undefined, status: ITerminalStatus | undefined) {
		return {
			status,
			icon: status?.icon ?? terminalProfileIcon(instance.profile),
			ariaDescription: [splitDescription, status?.tooltip].filter(Boolean).join(', ') || undefined,
		};
	}

	private statePresentation(instance: ITerminalInstance) {
		const label = localize('terminal.group.splitMenu', 'Split Terminal');
		return {
			state: instance.state,
			actions: {
				ariaLabel: localize('terminal.title.actions', 'Terminal actions'),
				items: [{
					id: TerminalCommandId.Split, label, tooltip: label, icon: Lxicon.splitHorizontal,
					enabled: instance.state === 'running' && !instance.isReadOnly && !instance.shellLaunchConfig?.customPtyImplementation,
					// Row actions must target their own terminal, even when another pane has focus.
					run: () => this.commands.executeCommand(TerminalCommandId.Split, new InstanceContext(instance)),
				}],
			},
		};
	}

	public layout(_height?: number, width = this.element.clientWidth): void {
		this.hasLabels = width >= TerminalTabsListSizes.MidpointViewWidth;
		this.element.classList.toggle('ash-terminal-tabs-narrow', !this.hasLabels);
	}

	public focusHover(): void {
		const row = this.element.ownerDocument.activeElement?.closest('[role="tab"]');
		const focused = this.terminals.instances.find(instance => row?.id === `${instance.id}-tab`);
		const instance = focused ?? this.groups.activeGroup?.activeInstance;
		if (instance) this.rows.get(instance)?.hover.focus();
	}

	private async closeTerminal(instance: ITerminalInstance): Promise<void> {
		const document = this.element.ownerDocument;
		const focusSource = document.activeElement;
		await this.terminals.safeDisposeTerminal(instance);
		if (this.isDisposed) return;
		// Closing removes the pressed row button. Restore terminal input unless
		// the user moved focus to another connected control while release awaited.
		if (document.activeElement === focusSource || document.activeElement === document.body && !focusSource?.isConnected) {
			this.focused.fire();
		}
	}

	private moveTerminal(source: ITerminalInstance, target: ITerminalInstance | undefined, position: TabListDropPosition): void {
		if (source === target) return;
		const instances = this.terminals.instances;
		const sourceIndex = instances.indexOf(source);
		if (sourceIndex < 0) return;
		if (target) this.groups.moveInstance(source, target, position);
		else {
			this.groups.unsplitInstance(source);
			this.terminals.moveTerminal(source, instances.length - 1);
		}
	}
}
