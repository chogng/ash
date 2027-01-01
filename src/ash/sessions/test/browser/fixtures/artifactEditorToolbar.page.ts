import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../../../platform/telemetry/common/telemetryUtils.js';
import '../../../contrib/design/browser/designCode.contribution.js';
import '../../../contrib/design/browser/designActions.js';
import { InMemoryStorageService, IStorageService } from '../../../../platform/storage/common/storage.js';
import { registerTestComponentServices } from '../../../../workbench/test/common/testEditorServices.js';
import { languagePackCatalog as chineseCatalog } from '../../../../../../.build/desktop/localization/localizationCatalog.zh-CN.js';
import '../../../../base/browser/ui/styles.css';
import '../../../browser/media/style.css';
import { addDisposableListener } from '../../../../base/browser/dom.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { Event } from '../../../../base/common/event.js';
import { localize, setNlsMessages } from '../../../../nls.js';
import { MenuService } from '../../../../platform/actions/common/menuService.js';
import { IMenuService, MenuRegistry } from '../../../../platform/actions/common/actions.js';
import { ContextKeyService, IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { IContextMenuService, IContextViewService } from '../../../../platform/contextview/browser/contextView.js';
import { ContextMenuService } from '../../../../platform/contextview/browser/contextMenuService.js';
import { ContextViewService } from '../../../../platform/contextview/browser/contextViewService.js';
import { InstantiationService } from '../../../../platform/instantiation/common/instantiationService.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { darkColorTheme, lightColorTheme, highContrastDarkColorTheme, highContrastLightColorTheme } from '../../../../platform/theme/common/colorTheme.js';
import { TestThemeService } from '../../../../platform/theme/test/common/testThemeService.js';
import { CommandService } from '../../../../workbench/services/commands/common/commandService.js';
import { TestNotificationService } from '../../../../workbench/services/notification/test/common/testNotificationService.js';
import { bindTestColorTheme } from '../../../../../../test/fixtures/browser/themeFixture.js';
import { FloatingToolbar } from '../../../../platform/actions/browser/floatingToolbar.js';
import { ArtifactContextMenu, artifactDropdownProvider } from '../../../contrib/artifact/browser/artifactContextMenu.js';
import { ArtifactKindContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import type { CanvasEditorWidget } from '../../../contrib/canvasEditor/browser/widget/canvasEditorWidget.js';
import { CanvasEditorActions, registerCanvasShapeMenu } from '../../../contrib/canvasEditor/browser/canvasEditorActions.js';
import { standardShapes } from '../../../contrib/canvasEditor/browser/canvasShapeDefinitions.js';
import { canvasObjectWorkspace } from '../../../contrib/canvasEditor/browser/widget/canvasObjectContext.js';
import { CanvasEditorMode, CanvasTool } from '../../../contrib/canvasEditor/common/canvasEditorModes.js';

declare global {
	interface Window {
		ashArtifactEditorToolbarFixture: {
			setBusy(busy: boolean): void;
			setCodeMode(enabled: boolean): void;
			setKind(kind: 'design' | 'docs'): void;
			hideMenu(): void;
			dispose(): void;
		};
	}
}

const query = new URLSearchParams(location.search);
if (query.get('locale') === 'zh-CN') {
	setNlsMessages('zh-CN', chineseCatalog.bundles);
}
const resources = new DisposableStore();
const themes = { light: lightColorTheme, dark: darkColorTheme, hcDark: highContrastDarkColorTheme, hcLight: highContrastLightColorTheme };
const theme = resources.add(new TestThemeService(themes[query.get('theme') as keyof typeof themes] ?? lightColorTheme));
resources.add(bindTestColorTheme(theme, document.body));
const services = resources.add(new InstantiationService());
services.registerSingleton(IStorageService, () => new InMemoryStorageService());
registerTestComponentServices(services);
services.registerInstance(IContextKeyService, resources.add(new ContextKeyService()));
services.registerInstance(ICommandService, resources.add(new CommandService(services)));
services.registerInstance(IMenuService, services.createInstance(MenuService));
services.registerInstance(IContextViewService, resources.add(new ContextViewService(document.body)));
services.registerInstance(ITelemetryService, NullTelemetryService);
services.registerInstance(INotificationService, resources.add(new TestNotificationService()));
services.registerInstance(IKeybindingService, {
	_serviceBrand: undefined,
	inChordMode: false, onDidUpdateKeybindings: Event.None,
	getKeybindings: () => [], enableKeybindingHoldMode: () => undefined, registerSchemaContribution: () => Disposable.None,
	resolveKeybinding() { throw new Error('No keybinding in this fixture'); },
	resolveUserBinding: () => undefined, lookupKeybindings: () => [], lookupKeybinding: () => undefined,
});
services.registerInstance(IContextMenuService, resources.add(services.createInstance(ContextMenuService)));
let tool = CanvasTool.Select;
let mode = CanvasEditorMode.Design;
let busy = false;
const update = (): void => {
	editorActions.update(tool, mode, busy);
	document.querySelector('output')!.textContent = `${tool}/${mode}`;
};
registerCanvasShapeMenu('design', standardShapes);
canvasObjectWorkspace.bindTo(services.get(IContextKeyService)).set('design');
const editorActions = new CanvasEditorActions(services.get(IContextKeyService), standardShapes);
const origin = {
	name: 'originating-artifact',
	canRun: condition => !resources.isDisposed && services.get(IContextKeyService).contextMatchesRules(condition),
	startShape(id: string) { editorActions.chooseShape(id); tool = CanvasTool.Shape; update(); },
	setTool(selected: CanvasTool) { tool = selected; update(); },
	setMode(selected: CanvasEditorMode) { mode = selected; update(); },
} satisfies Pick<CanvasEditorWidget, 'setMode' | 'setTool' | 'startShape' | 'canRun'> & { name: string; };
const contextMenuProvider = artifactDropdownProvider(services.get(IContextMenuService), {
	getCheckedActionsRepresentation: query.has('document') ? undefined : () => 'radio',
});
const widget = resources.add(services.createInstance(FloatingToolbar, document.querySelector('main')!, {
	menuId: Menus.ArtifactFloatingToolbar,
	...editorActions.toolbarOptions(contextMenuProvider, services.get(IContextViewService), () => document.body.focus()),
	position: 'bottom-center',
	actionContext: origin,
	ariaLabel: localize('sessions.artifacts.canvasTools', 'Canvas tools'),
	contextMenuProvider,
}));
const kind = ArtifactKindContext.bindTo(services.get(IContextKeyService));
kind.set('design');
const contextMenu = resources.add(services.createInstance(ArtifactContextMenu, {
	getActionsContext: () => origin,
}));
if (query.has('contributions')) {
	const command = { id: 'fixture.artifact.inspect', title: 'Inspect artifact' };
	resources.add(CommandsRegistry.register(command.id, (_accessor, ...targets: unknown[]) => {
		if (targets.length !== 1 || targets[0] !== origin) throw new Error('Action received another artifact');
		document.querySelector('output')!.textContent = origin.name;
	}));
	resources.add(MenuRegistry.appendMenuItems([Menus.ArtifactFloatingToolbar, Menus.ArtifactContext].map(id => ({
		id, item: { command, group: 'navigation', when: ArtifactKindContext.isEqualTo('design') },
	}))));
	const surface = document.createElement('div');
	surface.textContent = 'Artifact surface';
	surface.tabIndex = 0;
	widget.root.before(surface);
	resources.add(addDisposableListener(surface, 'contextmenu', event => {
		event.preventDefault();
		contextMenu.show({ anchor: { x: event.clientX, y: event.clientY, targetWindow: window }, actions: [], restoreFocus: () => surface.focus() });
	}));
	resources.add(addDisposableListener(surface, 'keydown', event => {
		if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
			event.preventDefault();
			contextMenu.show({ anchor: surface, actions: [], autoSelectItem: true, restoreFocus: () => surface.focus() });
		}
	}));
}
if (query.has('navigation')) {
	const navigation = document.createElement('nav');
	navigation.textContent = '1 / 5';
	navigation.style.flex = '0 0 auto';
	widget.prependControl(navigation);
}
update();
window.ashArtifactEditorToolbarFixture = {
	setBusy(value) { busy = value; update(); },
	setCodeMode(value) { mode = value ? CanvasEditorMode.Code : CanvasEditorMode.Design; update(); },
	setKind(value) { kind.set(value); },
	hideMenu() { contextMenu.hide(); },
	dispose() { resources.dispose(); },
};
window.addEventListener('pagehide', () => resources.dispose(), { once: true });
document.body.dataset.ready = 'true';
