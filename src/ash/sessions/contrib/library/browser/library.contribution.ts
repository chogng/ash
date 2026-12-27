import { getActiveElement } from '../../../../base/browser/dom.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { URI } from '../../../../base/common/uri.js';
import { localize, localize2 } from '../../../../nls.js';
import { AccessibleContentProvider, AccessibleViewProviderId, AccessibleViewType, AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { Extensions, type IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { registerEditorPane } from '../../../../workbench/browser/editor.js';
import { EditorPaneMatch } from '../../../../workbench/browser/parts/editor/editorPane.js';
import { EditorInputCapabilities } from '../../../../workbench/common/editor.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { AgentWindowModeContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { entryOpenOptions, IAgentWindowService } from '../../../../workbench/services/sessions/common/agentWindowService.js';
import { registerLibraryLayoutActions } from '../../../browser/ui/libraryCatalogToolbar.js';
import { getLibraryPages } from '../../../browser/ui/libraryPage.js';
import { libraryActivityContext, openLibraryCommand, showLibraryCommand } from '../common/library.js';
import { LibraryView } from './libraryView.js';

registerLibraryLayoutActions();

registerEditorPane({
	id: LibraryView.ID, name: localize('sessions.library.title', 'Your library'),
	canOpen: input => input.resource.scheme === 'ash-artifacts' && input.resource.path === '/page' ? EditorPaneMatch.Default : EditorPaneMatch.None,
	create: options => options.instantiationService!.createInstance(LibraryView),
});

CommandsRegistry.register(showLibraryCommand, (accessor, source) => {
	const options = entryOpenOptions(source);
	const activate = getLibraryPages().map(page => page.prepareOpen?.(accessor, options));
	return accessor.get(IAgentWindowService).openEntry({
		id: 'artifacts.home', agentWindowMode: 'chat', activityContext: libraryActivityContext, content: 'editor',
		showEditorTabs: false, restoreCommand: showLibraryCommand, focus: 'editor',
		editorInput: {
			resource: URI.from({ scheme: 'ash-artifacts', path: '/page' }), label: localize('sessions.library.title', 'Your library'),
			showBreadcrumbs: false, readOnly: true, capabilities: EditorInputCapabilities.CannotClose,
		},
		onDidActivateEditor: () => {
			for (const apply of activate) apply?.();
		},
	}, undefined, options);
});

registerAction2(class OpenLibrary extends Action2 {
	constructor() {
		super({
			id: openLibraryCommand,
			title: localize2('sessions.library.title', 'Your library'),
			icon: Lxicon.library,
			toggled: ContextKeyExpr.has(libraryActivityContext),
			menu: { id: Menus.ActivityBar, group: 'navigation', order: 45, when: ContextKeyExpr.notEquals(AgentWindowModeContext.key, 'code') },
		});
	}
	public override async run(accessor: ServicesAccessor, source?: unknown): Promise<void> {
		if (accessor.get(IContextKeyService).getValue(AgentWindowModeContext.key) !== 'chat') return;
		await accessor.get(ICommandService).executeCommand(showLibraryCommand, source);
	}
});

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: AccessibilityVerbositySettingId.Library,
	defaultValue: true,
	parse(value: unknown): boolean {
		if (typeof value !== 'boolean') { throw new TypeError(localize('sessions.library.verbosityInvalid', 'Library accessibility verbosity must be boolean.')); }
		return value;
	},
	setting: { valueType: 'boolean', get title() { return localize('sessions.library.verbosityTitle', 'Library accessibility help'); }, get description() { return localize('sessions.library.verbosityDescription', 'Announce how to open accessibility help in Library.'); } },
});

for (const type of [AccessibleViewType.Help, AccessibleViewType.View]) {
	AccessibleViewRegistry.register({
		type,
		priority: 90,
		name: 'sessionsLibrary' + type,
		when: ContextKeyExpr.has('sessionsLibraryFocused'),
		getProvider: accessor => {
			const focused = getActiveElement(accessor.get(ILayoutService).activeContainer.ownerDocument) as HTMLElement;
			const view = LibraryView.getFocused(focused);
			if (!view) return undefined;
			return new AccessibleContentProvider(AccessibleViewProviderId.Library, { type },
				() => type === AccessibleViewType.Help ? view.getAccessibilityHelp() + '\n\n' + view.getAccessibleContent() : view.getAccessibleContent(),
				() => focused.focus(), AccessibilityVerbositySettingId.Library);
		},
	});
}
