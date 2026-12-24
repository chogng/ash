import { DisposableStore, toDisposable } from '../../../base/common/lifecycle.js';
import { Dimension } from '../../../base/browser/dom.js';
import { AccessibilityService } from '../../../platform/accessibility/browser/accessibilityService.js';
import { IAccessibilityService } from '../../../platform/accessibility/common/accessibility.js';
import { IContextKeyService } from '../../../platform/contextkey/browser/contextKeyService.js';
import { IConfigurationService } from '../../../platform/configuration/common/configuration.js';
import type { InstantiationService } from '../../../platform/instantiation/common/instantiationService.js';
import { EditorPart, type IEditorPartOptions } from '../../../workbench/browser/parts/editor/editorPart.js';
import { SessionsEditorToolContext, type DesktopEditorTool } from '../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { EditorParts } from '../../browser/parts/editorParts.js';
import { IMenuService } from '../../../platform/actions/common/actions.js';
import { MenuService } from '../../../platform/actions/common/menuService.js';
import { CommandService } from '../../../workbench/services/commands/common/commandService.js';
import { ICommandService } from '../../../platform/commands/common/commands.js';
import { IContextMenuService } from '../../../platform/contextview/browser/contextView.js';
import { Event } from '../../../base/common/event.js';
import { TestViewDescriptorService, registerTestWorkbenchInteractionServices } from '../../../workbench/test/browser/workbenchTestServices.js';
import { IViewsService } from '../../../workbench/services/views/common/viewsService.js';
import { IViewDescriptorService, WorkbenchViewRegistry } from '../../../workbench/common/views.js';

export function registerDesktopDetailsTestServices(resources: DisposableStore, services: InstantiationService, registry = resources.add(new WorkbenchViewRegistry({ registerActions: false }))) {
	const commands = resources.add(new CommandService(services));
	services.registerInstance(ICommandService, commands);
	services.registerInstance(IMenuService, new MenuService(commands, services.get(IContextKeyService)));
	services.registerInstance(IContextMenuService, {
		contextMenuStyle: 'custom', onDidShowContextMenu: Event.None, onDidHideContextMenu: Event.None,
		showContextMenu() { }, hideContextMenu() { },
	});
	const interactions = resources.add(services.createChild());
	registerTestWorkbenchInteractionServices(resources, interactions);
	services.registerInstance(IViewsService, interactions.get(IViewsService));
	services.registerInstance(IViewDescriptorService, resources.add(new TestViewDescriptorService({ registry }, services.get(IContextKeyService))));
	return registry;
}

/** Real tool hosts and coordinator with the same scoped contexts as Desktop bootstrap. */
export function createDesktopEditorTestServices(services: InstantiationService, options: IEditorPartOptions = {}, document: Document = globalThis.document) {
	const resources = new DisposableStore();
	const root = document.createElement('div');
	document.body.append(root);
	resources.add(toDisposable(() => root.remove()));
	if (!services.has(IAccessibilityService)) {
		services.registerInstance(IAccessibilityService, resources.add(new AccessibilityService({
			root, contextKeyService: services.get(IContextKeyService), configurationService: services.get(IConfigurationService),
		})));
	}
	const editor = resources.add(services.createInstance(EditorParts, root, options));
	const area = editor.area;
	const contextKeys = services.get(IContextKeyService);
	const tools = new Map<Exclude<DesktopEditorTool, 'files'>, EditorPart>();
	for (const part of editor.parts) {
		if (part instanceof EditorPart && part !== editor.filesPart) {
			const tool = contextKeys.getContext(part.domNode).getValue<Exclude<DesktopEditorTool, 'files'>>(SessionsEditorToolContext.key)!;
			tools.set(tool, part);
		}
	}
	area.layout(new Dimension(1200, 900));
	return Object.assign(resources, { editor, files: editor.filesPart, tools, area });
}
