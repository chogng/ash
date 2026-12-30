import { DropdownMenu } from '../../../../../../base/browser/ui/dropdown/dropdown.js';
import { type PermissionMenuProvider, PermissionSubmenuItem } from './permissionPickerActionItem.js';
import { ContextViewHideReason } from '../../../../../../base/browser/ui/contextview/contextview.js';
import { type IAction, Separator, SubmenuAction } from '../../../../../../base/common/actions.js';
import { Keybinding, logicalKey, resolveKeybinding } from '../../../../../../base/common/keybindings.js';
import { Disposable } from '../../../../../../base/common/lifecycle.js';
import { getWindowIcon } from '../../../../../../base/browser/ui/lxicons/lxicon.js';
import { Lxicon } from '../../../../../../base/common/lxicons.js';
import { localize } from '../../../../../../nls.js';
import { IContextMenuService } from '../../../../../../platform/contextview/browser/contextView.js';
import { CommandsRegistry, ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { IProjectService } from '../../../../../../platform/projects/common/projectService.js';
import { IConnectorService } from '../../../../../../platform/connectors/common/connectorService.js';
import { IPluginManagementService } from '../../../../../../platform/extensionManagement/common/pluginManagementService.js';
import type { SkillSelectorDefinition } from '../../../../../services/chat/common/chatService.js';
import type { SkillReference } from '../../../../../../platform/agentHost/common/appServerApi.js';
import type { Icon } from '../../../../../../base/common/icon.js';

const uploadKeybinding = resolveKeybinding(Keybinding.single(logicalKey('u', { primaryKey: true })));

export interface ChatInputAttachMenuOptions {
	readonly anchor: HTMLElement;
	readonly onUploadFiles: () => void;
	readonly showUploadKeybinding?: false;
	readonly onAddFolder?: () => void;
	readonly onSearchAttachments?: () => void;
	readonly onAttachSkill?: (skill: SkillReference) => void;
	readonly getSkills?: () => readonly SkillSelectorDefinition[];
	readonly getDeepSearchAction?: () => IAction | undefined;
	/** Product-owned entries for this composer, alongside its attachment and Skill actions. */
	readonly host?: {
		readonly mode?: 'chat' | 'code';
		readonly additionalActions?: readonly IAction[];
		readonly artifactMenu?: SubmenuAction;
		/** Resolve the current composer's choices each time Add opens. */
		readonly permissions?: PermissionMenuProvider;
	};
	readonly onSelectProject?: (projectId: string) => void;
	readonly focusInput?: () => void;
	readonly onClose?: () => void;
}

interface MenuItemDef {
	readonly id: string;
	readonly label: string;
	readonly icon?: Icon;
	readonly run?: () => void;
	readonly getSubmenuItems?: () => Promise<readonly SubmenuItemDef[]> | readonly SubmenuItemDef[];
}

interface SubmenuItemDef {
	readonly id: string;
	readonly label: string;
	readonly icon?: Icon;
	readonly isSeparator?: boolean;
	readonly disabled?: boolean;
	readonly run?: () => void;
}

export class ChatInputAttachMenu extends Disposable {
	private readonly projectService: IProjectService | undefined;
	private readonly connectorService: IConnectorService | undefined;
	private readonly pluginService: IPluginManagementService | undefined;

	private readonly dropdown: DropdownMenu;
	private permissionItem?: PermissionSubmenuItem;

	constructor(
		private readonly options: ChatInputAttachMenuOptions,
		@IContextMenuService contextMenus: IContextMenuService,
		@ICommandService private readonly commandService: ICommandService,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super();
		this.projectService = instantiationService.getOptional(IProjectService);
		this.connectorService = instantiationService.getOptional(IConnectorService);
		this.pluginService = instantiationService.getOptional(IPluginManagementService);
		const provider = options.host?.permissions;
		let permissions: SubmenuAction | undefined;
		this.dropdown = this._register(new DropdownMenu(options.anchor, () => {
			const actions = this.buildMenuItems().map(item => this.createMenuAction(item));
			permissions = provider?.getMenu();
			if (permissions) actions.push(permissions);
			return actions;
		}, {
			showContextMenu: delegate => contextMenus.showContextMenu({
				...delegate,
				ariaLabel: localize('chat.attach.menuLabel', 'Add content or context'),
				iconPlacement: 'leading-with-trailing-check',
				getActionViewItem: provider && ((action, view) => {
					if (!permissions || action !== permissions) return undefined;
					return this.permissionItem = new PermissionSubmenuItem(permissions, view, () => this.showPermissions());
				}),
				getKeyBinding: action => action.id === 'upload' && options.showUploadKeybinding !== false ? uploadKeybinding : undefined,
				submenuHoverDelay: 0,
				tabLeavesSubmenu: true,
				gap: 6,
				layer: 20,
				onHide: (cancelled, reason) => {
					this.permissionItem = undefined;
					permissions = undefined;
					delegate.onHide?.(cancelled, reason);
					if (reason === ContextViewHideReason.Escape) options.focusInput?.();
					if (reason !== ContextViewHideReason.Replaced) options.onClose?.();
				},
			}),
		}, undefined, 'command'));
	}

	get anchor(): HTMLElement { return this.options.anchor; }

	show(selectFirstItem = true): void {
		this.dropdown.toggle(selectFirstItem);
	}

	showPermissions(): void {
		if (this.isDisposed || !this.anchor.isConnected) return;
		const menu = this.options.host?.permissions?.getMenu();
		if (!menu?.enabled) return;
		this.dropdown.show();
		this.permissionItem?.open();
	}

	private createMenuAction(item: MenuItemDef | IAction): IAction {
		if ('enabled' in item) return item;
		if (item.id === 'divider') return new Separator();
		const getSubmenuItems = item.getSubmenuItems;
		if (getSubmenuItems) {
			return new SubmenuAction(item.id, item.label, [
				this.createSubmenuAction({ id: 'loading', label: localize('chat.attach.loading', 'Loading…'), disabled: true }),
			], item.icon, async () => {
				const children = await getSubmenuItems();
				return children.length
					? children.map(child => this.createSubmenuAction(child))
					: [this.createSubmenuAction({ id: 'no-items', label: localize('chat.attach.noItems', 'No items available'), disabled: true })];
			});
		}

		return this.createSubmenuAction(item);
	}

	private createSubmenuAction(item: SubmenuItemDef): IAction {
		if (item.isSeparator) return new Separator();
		return {
			id: item.id,
			label: item.label,
			icon: item.icon,
			tooltip: '',
			enabled: !item.disabled,
			run: () => item.run?.(),
		};
	}

	private buildMenuItems(): readonly (MenuItemDef | IAction)[] {
		const { host, onAddFolder, onSearchAttachments } = this.options;
		const attachments: (MenuItemDef | IAction)[] = [{
			id: 'upload',
			label: host?.mode ? localize('chat.attach.upload', 'Upload') : localize('chat.attach.uploadOrAddFiles', 'Upload or add files'),
			icon: host?.mode ? Lxicon.upload : Lxicon.paperclip,
			run: this.options.onUploadFiles,
		}];
		if (host?.mode && onAddFolder) {
			attachments.push({
				id: 'addFolder',
				label: localize('chat.attach.addFolder', 'Add folder'),
				icon: Lxicon.folder,
				run: onAddFolder,
			});
		} else if (!host?.mode && onSearchAttachments) {
			attachments.push({
				id: 'searchAttachments',
				label: localize('chat.context.searchAttachments', 'Search attachments'),
				icon: getWindowIcon(this.options.anchor.ownerDocument, Lxicon.search, Lxicon.searchLarge),
				run: onSearchAttachments,
			});
		}
		const divider = { id: 'divider', label: '' };
		const skills: MenuItemDef = {
			id: 'skills',
			label: localize('chat.attach.skills', 'Skills'),
			icon: getWindowIcon(this.options.anchor.ownerDocument, Lxicon.skill, Lxicon.skillLarge),
			getSubmenuItems: () => this.getSkillsSubmenuItems(!host || !!host.mode),
		};
		const design: MenuItemDef = {
			id: 'design',
			label: localize('chat.attach.designSystem', 'Design system'),
			icon: getWindowIcon(this.options.anchor.ownerDocument, Lxicon.design, Lxicon.designLarge),
			getSubmenuItems: () => this.getDesignSystemSubmenuItems(),
		};
		const plugins: MenuItemDef = {
			id: 'plugins',
			label: localize('chat.attach.plugins', 'Plugins'),
			icon: Lxicon.plug,
			getSubmenuItems: () => this.getPluginSubmenuItems(),
		};
		if (host) {
			for (const action of host.additionalActions ?? []) {
				if (action.enabled) attachments.push(action);
			}
			if (host.mode) {
				attachments.push(divider);
				if (host.mode === 'chat') {
					const deepSearch = this.options.getDeepSearchAction?.();
					if (deepSearch) attachments.push(deepSearch);
					attachments.push(host.artifactMenu ?? design);
				}
				attachments.push(plugins, skills);
			} else if (this.options.getSkills?.().length && this.options.onAttachSkill) {
				attachments.push(skills);
			}
			return attachments;
		}
		return [
			...attachments,
			{
				id: 'project',
				label: localize('chat.attach.addToProject', 'Add to project'),
				icon: Lxicon.projects,
				getSubmenuItems: () => this.getProjectSubmenuItems(),
			},
			divider,
			skills,
			{
				id: 'connectors',
				label: localize('chat.attach.addConnector', 'Add connector'),
				icon: Lxicon.connectors,
				getSubmenuItems: () => this.getConnectorSubmenuItems(),
			},
			design,
			plugins,
		];
	}

	private async getProjectSubmenuItems(): Promise<readonly SubmenuItemDef[]> {
		const items: SubmenuItemDef[] = [];
		try {
			if (this.projectService) {
				const summaries = await this.projectService.list('chat').catch(() => []);
				const active = summaries.filter(p => !p.archived);
				for (const project of active) {
					items.push({
						id: `project:${project.id}`,
						label: project.name,
						icon: Lxicon.projects,
						run: () => {
							this.options.onSelectProject?.(project.id);
							void this.commandService.executeCommand('sessions.open.projects', project.id).catch(() => undefined);
						},
					});
				}
			}
		} catch {
			// Ignore project reading error
		}

		if (items.length > 0) {
			items.push({ id: 'project-sep', label: '', isSeparator: true });
		} else {
			items.push({
				id: 'no-projects',
				label: localize('chat.attach.noProjects', 'No projects'),
				disabled: true,
			});
		}

		const createCommand = CommandsRegistry.hasCommand('sessions.createProject') ? 'sessions.createProject' : 'sessions.open.projects';
		items.push({
			id: 'new-project',
			label: localize('chat.attach.newProject', 'New project…'),
			icon: Lxicon.newFolder,
			run: () => void this.commandService.executeCommand(createCommand).catch(() => undefined),
		});

		return items;
	}

	private getSkillsSubmenuItems(includeBrowse: boolean): readonly SubmenuItemDef[] {
		const items: SubmenuItemDef[] = [];
		const skills = this.options.getSkills?.() ?? [];

		for (const def of skills) {
			items.push({
				id: `skill:${def.name}`,
				label: def.displayName ?? def.name,
				icon: getWindowIcon(this.options.anchor.ownerDocument, Lxicon.skill, Lxicon.skillLarge),
				run: () => {
					if (def.skill && this.options.onAttachSkill) {
						this.options.onAttachSkill(def.skill);
					}
				},
			});
		}

		if (!includeBrowse) return items;
		if (items.length > 0) {
			items.push({ id: 'skills-sep', label: '', isSeparator: true });
		}

		items.push({
			id: 'browse-skills',
			label: localize('chat.attach.browseSkills', 'Browse skills…'),
			icon: getWindowIcon(this.options.anchor.ownerDocument, Lxicon.search, Lxicon.searchLarge),
			run: () => void this.commandService.executeCommand('sessions.open.customize', { category: 'skills', collection: 'discover' }).catch(() => undefined),
		});

		return items;
	}

	private browsePluginsItem(): SubmenuItemDef {
		return {
			id: 'browse-plugins',
			label: localize('chat.attach.browsePlugins', 'Browse plugins…'),
			icon: getWindowIcon(this.options.anchor.ownerDocument, Lxicon.search, Lxicon.searchLarge),
			run: () => void this.commandService.executeCommand('sessions.open.customize', { category: 'plugins', collection: 'discover' }).catch(() => undefined),
		};
	}

	private async getConnectorSubmenuItems(): Promise<readonly SubmenuItemDef[]> {
		const items: SubmenuItemDef[] = [];
		try {
			if (this.connectorService) {
				const catalog = await this.connectorService.list().catch(() => undefined);
				if (catalog?.connectors) {
					for (const conn of catalog.connectors) {
						items.push({
							id: `connector:${conn.id}`,
							label: conn.displayName,
							icon: Lxicon.connectors,
							run: () => void this.commandService.executeCommand('sessions.open.customize', { category: 'connectors', collection: 'yours', query: conn.displayName }).catch(() => undefined),
						});
					}
				}
			}
		} catch {
			// Ignore connector read failure
		}

		if (items.length > 0) {
			items.push({ id: 'connectors-sep', label: '', isSeparator: true });
		}

		items.push(this.browsePluginsItem());

		return items;
	}

	private getDesignSystemSubmenuItems(): readonly SubmenuItemDef[] {
		return [
			{
				id: 'artifacts',
				label: localize('chat.attach.artifacts', 'Artifacts'),
				icon: Lxicon.artifacts,
				run: () => void this.commandService.executeCommand('sessions.open.artifacts').catch(() => undefined),
			},
			...(!this.options.host || CommandsRegistry.hasCommand('workbench.action.openThemeEditor') ? [{
				id: 'theme-editor',
				label: localize('chat.attach.themeEditor', 'Theme editor'),
				icon: getWindowIcon(this.options.anchor.ownerDocument, Lxicon.design, Lxicon.designLarge),
				run: () => void this.commandService.executeCommand('workbench.action.openThemeEditor').catch(() => undefined),
			}] : []),
		];
	}

	private async getPluginSubmenuItems(): Promise<readonly SubmenuItemDef[]> {
		const items: SubmenuItemDef[] = [];
		try {
			if (this.pluginService) {
				const catalog = await this.pluginService.list().catch(() => undefined);
				if (catalog?.packages) {
					for (const plugin of catalog.packages) {
						items.push({
							id: `plugin:${plugin.id}`,
							label: plugin.displayName || plugin.id,
							icon: Lxicon.plug,
							run: () => void this.commandService.executeCommand('sessions.open.customize', { category: 'plugins', collection: 'yours', query: plugin.displayName || plugin.id }).catch(() => undefined),
						});
					}
				}
			}
		} catch {
			// Ignore plugin listing error
		}

		if (items.length > 0) {
			items.push({ id: 'plugins-sep', label: '', isSeparator: true });
		}

		items.push(this.browsePluginsItem());

		return items;
	}
}
