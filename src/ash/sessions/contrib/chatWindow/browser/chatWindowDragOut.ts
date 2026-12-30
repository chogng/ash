import { addDisposableListener } from '../../../../base/browser/dom.js';
import { status } from '../../../../base/browser/ui/aria/aria.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { Extensions as ConfigurationExtensions, type IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { getNewWindowBoundsAtDragEnd } from '../../../../workbench/browser/dnd.js';
import { SESSIONS_GENERAL_SETTINGS_TAG } from '../../../../workbench/services/sessions/common/configuration.js';
import { getDraggedSessionChat, sessionPointerDrag } from '../../../../workbench/contrib/sessions/browser/dnd.js';
import { resolveSessionThreadSelection } from '../../../../workbench/contrib/sessions/browser/sessionActionsService.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { openChatInWindow } from './openChatInWindow.js';

const EditorDragToOpenWindowConfiguration = Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration<boolean>({
	key: 'workbench.editor.dragToOpenWindow',
	defaultValue: true,
	tags: [SESSIONS_GENERAL_SETTINGS_TAG],
	schema: { type: 'boolean' },
	parse(value: unknown) {
		if (typeof value === 'boolean') return value;
		throw new TypeError(localize({ bundle: 'ash.workbench', key: 'sessions.editor.invalidPreference' }, 'Invalid editor preference.'));
	},
	setting: {
		valueType: 'boolean',
		get title() { return localize('sessions.window.dragOut', 'Drag chats to new windows'); },
		get description() { return localize('sessions.window.dragOut.description', 'Open a chat in a new window when dragged outside Ash. Hold Alt to reverse this setting.'); },
	},
});

export function openChatWindowAtDragEnd(event: MouseEvent | DragEvent, source: Window, enabled: boolean) {
	if (event.defaultPrevented || enabled === event.altKey) return;
	if ('dataTransfer' in event && event.dataTransfer?.dropEffect !== 'none') return;
	return getNewWindowBoundsAtDragEnd(event, source);
}

/** The title bar uses native drag events and session rows use pointer capture. */
export class ChatWindowDragOutContribution extends Disposable {
	constructor(
		document: Document,
		@IInstantiationService services: IInstantiationService,
		@ISessionsManagementService sessions: ISessionsManagementService,
		@IConfigurationService configuration: IConfigurationService,
		@INotificationService notifications: INotificationService,
	) {
		super();
		const source = document.defaultView!;
		let dragged: ReturnType<typeof getDraggedSessionChat>;
		this._register(addDisposableListener(document, 'dragstart', event => {
			dragged = getDraggedSessionChat(event);
		}));
		this._register(addDisposableListener(document, 'keydown', event => {
			if (event.key === 'Escape') dragged = undefined;
		}, true));
		const open = (event: MouseEvent, target: ReturnType<typeof getDraggedSessionChat>) => {
			if (!target) return;
			const bounds = openChatWindowAtDragEnd(event, source, configuration.getValue<boolean>(EditorDragToOpenWindowConfiguration) !== false);
			const selection = bounds && resolveSessionThreadSelection(sessions, target);
			if (!selection) return;
			void services.invokeFunction(openChatInWindow, selection, { bounds }).then(opened => {
				if (opened) status(localize('sessions.window.opened', 'Opened {0} in a new window', selection.active.session.title.get()));
			}, error => notifications.error(String(error)));
		};
		this._register(addDisposableListener(document, 'dragend', event => {
			const target = dragged;
			dragged = undefined;
			open(event, target);
		}, true));
		this._register(sessionPointerDrag.onDidDropOutside(event => {
			if (event.source === source) open(event.browserEvent, getDraggedSessionChat(event));
		}));
	}
}
