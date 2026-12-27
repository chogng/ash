import { getActiveElement } from '../../../../base/browser/dom.js';
import { localize } from '../../../../nls.js';
import { AccessibleContentProvider, AccessibleViewProviderId, AccessibleViewType, AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { Extensions, type IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { registerEditorPane } from '../../../../workbench/browser/editor.js';
import { EditorPaneMatch } from '../../../../workbench/browser/parts/editor/editorPane.js';
import { registerLibraryActions } from './libraryActions.js';
import { LibraryEditor } from './libraryEditor.js';

registerEditorPane({
	id: LibraryEditor.ID, name: localize('sessions.library.title', 'Your library'),
	canOpen: input => input.resource.scheme === 'ash-artifacts' && input.resource.path === '/page' ? EditorPaneMatch.Default : EditorPaneMatch.None,
	create: options => options.instantiationService!.createInstance(LibraryEditor),
});

registerLibraryActions();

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
			const editor = LibraryEditor.getFocused(focused);
			if (!editor) return undefined;
			return new AccessibleContentProvider(AccessibleViewProviderId.Library, { type },
				() => type === AccessibleViewType.Help ? editor.getAccessibilityHelp() + '\n\n' + editor.getAccessibleContent() : editor.getAccessibleContent(),
				() => focused.focus(), AccessibilityVerbositySettingId.Library);
		},
	});
}
