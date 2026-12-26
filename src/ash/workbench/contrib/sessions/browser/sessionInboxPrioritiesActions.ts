import { dirname } from '../../../../base/common/resources.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ConfigurationScope, Extensions, type IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { IFileService, FileSystemProviderErrorCode, toFileSystemProviderErrorCode } from '../../../../platform/files/common/files.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IWorkbenchEnvironmentService } from '../../../services/environment/common/environmentService.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { SESSIONS_LIST_INBOX_AUTO_ADVANCE_SETTING, SESSIONS_LIST_INBOX_PRIORITIES_HINT_SETTING, SESSIONS_LIST_INBOX_PRIORITIES_SETTING, SESSIONS_LIST_NEEDS_YOU_SETTING } from '../common/sessionConfig.js';
import { EDIT_INBOX_PRIORITIES_COMMAND_ID, HIDE_INBOX_PRIORITIES_HINT_COMMAND_ID, ISessionInboxDecisionsService } from '../common/sessionInboxDecisions.js';
import { inboxPrioritiesFile } from './sessionInboxDecisionsService.js';

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: SESSIONS_LIST_INBOX_AUTO_ADVANCE_SETTING, scope: ConfigurationScope.APPLICATION, defaultValue: 'auto',
	parse(value) {
		if (value === 'auto' || value === 'on' || value === 'off' || value === 'newSession') return value;
		throw new TypeError(localize({ bundle: 'ash.sessions', key: 'sessions.inbox.invalidAdvance' }, 'Choose a valid Inbox auto-advance mode.'));
	},
	setting: {
		valueType: 'select',
		title: localize({ bundle: 'ash.sessions', key: 'sessions.inbox.advance' }, 'Inbox auto-advance'),
		description: localize({ bundle: 'ash.sessions', key: 'sessions.inbox.advanceDetail' }, 'Choose where focus moves after replying or approving a request in a session opened from Inbox.'),
		options: [
			{ value: 'auto', label: localize({ bundle: 'ash.sessions', key: 'sessions.inbox.auto' }, 'Next session unless a screen reader is active') },
			{ value: 'on', label: localize({ bundle: 'ash.sessions', key: 'sessions.inbox.next' }, 'Next session') },
			{ value: 'off', label: localize({ bundle: 'ash.sessions', key: 'sessions.inbox.stay' }, 'Stay in the current session') },
			{ value: 'newSession', label: localize({ bundle: 'ash.sessions', key: 'sessions.inbox.new' }, 'New session') },
		],
	},
});

for (const [key, title, description] of [
	[SESSIONS_LIST_NEEDS_YOU_SETTING, localize({ bundle: 'ash.sessions', key: 'sessions.inbox.needsReply' }, 'Identify sessions awaiting a reply'),
		localize({ bundle: 'ash.sessions', key: 'sessions.inbox.needsReplyDetail' }, 'Send the session title and last response to the decision model to identify unanswered questions in Inbox.')],
	[SESSIONS_LIST_INBOX_PRIORITIES_SETTING, localize({ bundle: 'ash.sessions', key: 'sessions.inbox.match' }, 'Prioritize matching sessions'),
		localize({ bundle: 'ash.sessions', key: 'sessions.inbox.matchDetail' }, 'Send the session title, last response and priorities in ~/.copilot/inbox.md to the decision model. Inbox lists matches first.')],
	[SESSIONS_LIST_INBOX_PRIORITIES_HINT_SETTING, localize({ bundle: 'ash.sessions', key: 'sessions.inbox.hint' }, 'Show the Inbox priorities hint'),
		localize({ bundle: 'ash.sessions', key: 'sessions.inbox.hintDetail' }, 'Show a prompt when priority matching is enabled and no priorities are listed.')],
] as const) {
	Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
		key, scope: ConfigurationScope.APPLICATION, defaultValue: false, tags: ['experimental'],
		parse(value) {
			if (typeof value !== 'boolean') throw new TypeError(localize({ bundle: 'ash.sessions', key: 'sessions.inbox.invalid' }, 'The Inbox setting must be enabled or disabled.'));
			return value;
		},
		setting: { valueType: 'boolean', title, description },
	});
}

const enabled = ContextKeyExpr.equals('config.' + SESSIONS_LIST_INBOX_PRIORITIES_SETTING, true);

export async function editInboxPriorities(accessor: ServicesAccessor): Promise<void> {
	const files = accessor.get(IFileService);
	const editors = accessor.get(IEditorService);
	const decisions = accessor.get(ISessionInboxDecisionsService);
	const resource = inboxPrioritiesFile(accessor.get(IWorkbenchEnvironmentService));
	if (!resource) throw new Error(localize({ bundle: 'ash.sessions', key: 'sessions.inbox.noHome' }, 'Inbox priorities require a local home directory.'));
	const example = localize({ bundle: 'ash.sessions', key: 'sessions.inbox.example' }, 'Give each priority a Markdown heading and an optional description below this comment.\n\n## Release\nFix release blockers and verify builds.');
	try {
		await files.createDirectory(dirname(resource));
		await files.writeFile({ resource, content: '<!--\n' + example + '\n-->\n\n' }, { create: true, overwrite: false });
	} catch (error) {
		if (toFileSystemProviderErrorCode(error instanceof Error ? error : undefined) !== FileSystemProviderErrorCode.FileExists) throw error;
	}
	await editors.openEditor({ resource, label: 'inbox.md' }, { pinned: true });
	decisions.dismissPrioritiesHint();
}

registerAction2(class extends Action2 {
	constructor() {
		super({ id: EDIT_INBOX_PRIORITIES_COMMAND_ID, title: localize2({ bundle: 'ash.sessions', key: 'sessions.inbox.edit' }, 'Edit Inbox Priorities…'), f1: true, precondition: enabled });
	}
	run(accessor: ServicesAccessor) { return editInboxPriorities(accessor); }
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: HIDE_INBOX_PRIORITIES_HINT_COMMAND_ID, title: localize2({ bundle: 'ash.sessions', key: 'sessions.inbox.hideHint' }, 'Hide Inbox Priorities Hint'), f1: true,
			precondition: ContextKeyExpr.and(enabled, ContextKeyExpr.equals('config.' + SESSIONS_LIST_INBOX_PRIORITIES_HINT_SETTING, true)),
		});
	}
	run(accessor: ServicesAccessor) { accessor.get(ISessionInboxDecisionsService).dismissPrioritiesHint(); }
});
