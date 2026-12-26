import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { AccessibleViewRegistry } from '../../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { AccessibilityVerbositySettingId } from '../../../../../platform/accessibility/browser/accessibleView.js';
import { CloudSandboxPortForwardingEnabledSettingId } from '../../../../../platform/agentHost/common/cloudSandboxAgentHost.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ConfigurationScope, Extensions, type IConfigurationRegistry } from '../../../../../platform/configuration/common/configurationRegistry.js';
import { IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { registerEditorPane } from '../../../../browser/editor.js';
import { EditorPaneMatch } from '../../../../browser/parts/editor/editorPane.js';
import { IsSessionsWindowContext } from '../../../../common/contextkeys.js';
import { IChatEntitlementService } from '../../../../services/chat/common/chatEntitlementService.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { ISessionPortsService, OPEN_SANDBOX_DESKTOP_COMMAND_ID, SESSION_DESKTOP_ENABLED_SETTING, supportsSessionDesktopPreview } from '../../../../services/sessions/common/sessionPorts.js';
import { OPEN_SESSION_DESKTOP_COMMAND_ID } from '../../common/sessionCommands.js';
import { SessionDesktopEditor, SessionDesktopEditorInput } from './sessionDesktopEditor.js';
import { SessionDesktopEditorAccessibilityHelp, SessionDesktopEditorAccessibleView } from './sessionDesktopEditorAccessibility.js';

for (const [key, defaultValue, title, description] of [
	[SESSION_DESKTOP_ENABLED_SETTING, false, localize('sessionDesktop.name', 'Session Desktop'), localize('sessionDesktop.enabled', 'Show Desktop for sessions that support desktop preview and optional interaction.')],
	[CloudSandboxPortForwardingEnabledSettingId, false, localize('sessionPorts.name', 'Cloud Sandbox Ports'), localize('sessionPorts.enabled', 'Allow private port forwarding for cloud sandbox sessions.')],
	[AccessibilityVerbositySettingId.SessionDesktop, true, localize('sessionDesktop.help', 'Desktop accessibility help'), localize('sessionDesktop.helpDescription', 'Announce how to open accessibility help when the session desktop receives focus.')],
] as const) {
	Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
		key, defaultValue, scope: ConfigurationScope.APPLICATION,
		parse(value: unknown) {
			if (typeof value !== 'boolean') throw new TypeError(localize('sessionPorts.boolean', 'Expected a boolean value.'));
			return value;
		},
		setting: { valueType: 'boolean', title, description },
	});
}

registerEditorPane({
	id: SessionDesktopEditor.ID, name: localize('sessionDesktopEditor.name', 'Desktop'),
	canOpen: input => input.resource.scheme === SessionDesktopEditorInput.RESOURCE.scheme ? EditorPaneMatch.Default : EditorPaneMatch.None,
	createInput: input => SessionDesktopEditorInput.fromResource(input.resource, !input.resource.query) ?? input,
	create: options => {
		if (!options.instantiationService) throw new Error('Session Desktop requires Workbench services');
		return options.instantiationService.createInstance(SessionDesktopEditor);
	},
});

for (const command of [OPEN_SESSION_DESKTOP_COMMAND_ID, OPEN_SANDBOX_DESKTOP_COMMAND_ID]) {
	CommandsRegistry.register(command, async (accessor, resource, id) => {
		const main = command === OPEN_SESSION_DESKTOP_COMMAND_ID;
		if (main !== (accessor.get(IContextKeyService).getValue(IsSessionsWindowContext.key) === true)
			|| accessor.get(IChatEntitlementService).sentiment.hidden || !accessor.get(IConfigurationService).getValue<boolean>(SESSION_DESKTOP_ENABLED_SETTING)) return;
		const service = accessor.get(ISessionPortsService);
		const target = !main && URI.isUri(resource) && typeof id === 'string' ? { session: resource, portsId: id } : undefined;
		if (!main && !target) return;
		const ports = target ? service.getPorts(target.session, undefined) : service.current.get();
		if ((target && target.portsId !== ports?.id) || !supportsSessionDesktopPreview(ports, undefined)) return;
		const editors = accessor.get(IEditorService);
		const input = new SessionDesktopEditorInput(target);
		await editors.openEditor(input, { pinned: true });
		const pane = editors.activeEditorPane;
		if (target && pane instanceof SessionDesktopEditor && pane.input?.resource.toString() === input.resource.toString()) pane.connectFromChat();
	});
}
AccessibleViewRegistry.register(new SessionDesktopEditorAccessibilityHelp());
AccessibleViewRegistry.register(new SessionDesktopEditorAccessibleView());
