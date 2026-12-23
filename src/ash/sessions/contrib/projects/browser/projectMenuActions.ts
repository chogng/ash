import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize2 } from '../../../../nls.js';
import { menuDeleteKey } from '../../../browser/menus.js';

export const unpinProjectAction = {
	key: 'unpin', group: '2_organize', order: 0, icon: Lxicon.pinFilled, title: localize2('sessions.list.unpinProject', 'Unpin'),
} as const;

export const sidebarProjectActions = [
	{ key: 'pin', group: '2_organize', order: 0, icon: Lxicon.pin, title: localize2('sessions.list.pinProject', 'Pin') },
	unpinProjectAction,
	{ key: 'rename', group: '2_organize', order: 1, icon: Lxicon.edit, title: localize2('sessions.list.rename', 'Rename') },
	{ key: 'copy', group: '2_organize', order: 2, icon: Lxicon.copy, title: localize2('projects.copy', 'Duplicate') },
	{ key: 'edit', group: '2_organize', order: 3, icon: Lxicon.gear, title: localize2({ bundle: 'ash.menu', key: 'edit' }, 'Edit') },
	{ key: 'manageBots', group: '2_organize', order: 4, icon: Lxicon.bot, title: localize2('sessions.projectBots.manage', 'Manage Bots') },
	{ key: 'schedule', group: '3_schedule', order: 1, icon: Lxicon.kanban, title: localize2('projects.addToSymphony', 'Add to Symphony') },
	{ key: 'unschedule', group: '3_schedule', order: 1, icon: Lxicon.kanban, title: localize2('projects.removeFromSymphony', 'Remove from Symphony') },
	{ key: 'archive', group: '4_manage', order: 1, icon: Lxicon.archive, title: localize2('projects.archive', 'Archive') },
	{ key: 'remove', group: '4_manage', order: 2, icon: Lxicon.trash, title: localize2('projects.delete', 'Delete'), destructive: true },
] as const;

export type SidebarProjectAction = typeof sidebarProjectActions[number]['key'];

export const projectMenuKeys: Record<SidebarProjectAction, string> = {
	pin: 'P', unpin: 'P', rename: 'R', copy: 'D', edit: 'E', manageBots: 'B', schedule: 'S', unschedule: 'S', archive: 'A', remove: menuDeleteKey,
};
