import { IViewsService } from '../../../../workbench/services/views/common/viewsService.js';
import { h, isHTMLElement } from '../../../../base/browser/dom.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize2, type ILocalizedString, type LocalizationKey } from '../../../../nls.js';
import { AccessibleContentProvider, AccessibleViewProviderId, AccessibleViewType, AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { MenuRegistry, type MenuId } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { type Constructor, SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { ViewPane, type IViewPaneOptions } from '../../../../workbench/browser/parts/views/viewPane.js';
import { AuxiliaryBarVisibleContext, FocusedViewContext } from '../../../../workbench/common/contextkeys.js';
import { ViewContainerLocation } from '../../../../workbench/common/views.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { AgentWindowModeContext, ArtifactKindContext, SessionsEntryDetailsContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { registerDockedViewTitle, SessionsViewRegistry } from '../../../common/views.js';
import { chatCreationKinds, type ChatCreationKind } from '../../../../workbench/services/sessions/common/session.js';
import { artifactPropertiesContainerId } from '../common/artifactWorkspace.js';
import './artifactProperties.css';
import { ArtifactExportSection } from './artifactExportSection.js';
import type { ArtifactExportSource } from './artifactExport.js';
import { type DisposableStore, toDisposable, Disposable } from '../../../../base/common/lifecycle.js';
import { autorunWithStore, observableFromEvent, observableSignalFromEvent } from '../../../../base/common/observable.js';
import { IEditorPart } from '../../../../workbench/browser/parts/editor/editorPart.js';
import type { IEditorPane } from '../../../../workbench/common/editor.js';
import { MenuWorkbenchToolBar } from '../../../../platform/actions/browser/toolbar.js';
import type { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { floatingToolbarOptions } from '../../../../platform/actions/browser/floatingToolbar.js';

export const toggleArtifactDetails = 'sessions.artifacts.toggleDetails';
export const artifactDetailsWhen = ContextKeyExpr.and(
	AgentWindowModeContext.isEqualTo('chat'),
	ContextKeyExpr.or(...chatCreationKinds.map(kind => SessionsEntryDetailsContext.isEqualTo(artifactPropertiesContainerId(kind)))),
);

export interface ArtifactPropertiesOptions {
	readonly kind: ChatCreationKind;
	readonly title: string;
	readonly localizationKey: LocalizationKey;
}

export type PropertiesViewPaneConstructor<TOptions extends ArtifactPropertiesOptions = ArtifactPropertiesOptions> = Constructor<ViewPane & { getPropertiesHelp(): string; }> & {
	readonly properties: TOptions;
};

/** The contribution supplies the concrete pane. Its static options are also available before first reveal. */
export function registerArtifactProperties(pane: PropertiesViewPaneConstructor, options?: {
	readonly show: ILocalizedString;
	readonly hide: ILocalizedString;
	readonly provider: AccessibleViewProviderId;
	readonly verbosity: AccessibilityVerbositySettingId;
}): void {
	const { kind, title, localizationKey } = pane.properties;
	const ctorDescriptor = new SyncDescriptor(pane, [pane.properties]);
	const id = artifactPropertiesContainerId(kind);
	const viewId = `${id}.view`;
	SessionsViewRegistry.registerStaticViewContainer({ id, title, localizationKey, location: ViewContainerLocation.AuxiliaryBar, order: 2 });
	SessionsViewRegistry.registerStaticViews(id, [{ id: viewId, title, localizationKey, ctorDescriptor, canToggleVisibility: false, canMoveView: false }]);
	registerDockedViewTitle(id);

	const show = options?.show ?? localize2('sessions.artifacts.showProperties', 'Show Properties');
	const hide = options?.hide ?? localize2('sessions.artifacts.hideProperties', 'Hide Properties');
	MenuRegistry.appendMenuItem(Menus.SessionsEditorTitle, {
		command: {
			id: toggleArtifactDetails, title: show, tooltip: show, icon: Lxicon.settings,
			toggled: { condition: AuxiliaryBarVisibleContext.isEqualTo(true), title: hide, tooltip: hide },
		},
		when: ContextKeyExpr.and(ArtifactKindContext.isEqualTo(kind), artifactDetailsWhen, SessionsEntryDetailsContext.isEqualTo(id)), group: 'navigation', order: 100,
	});

	AccessibleViewRegistry.register({
		type: AccessibleViewType.Help, name: `${viewId}.help`, priority: 100, when: FocusedViewContext.isEqualTo(viewId),
		getProvider: (accessor, focused) => {
			if (!isHTMLElement(focused)) return undefined;
			const view = accessor.get(IViewsService).getActiveViewWithId(viewId);
			if (!(view instanceof pane)) return undefined;
			return new AccessibleContentProvider(options?.provider ?? AccessibleViewProviderId.Artifacts, { type: AccessibleViewType.Help },
				() => view.getPropertiesHelp(), () => focused.focus(), options?.verbosity ?? AccessibilityVerbositySettingId.Artifacts);
		},
	});
}

/** Follow the active editor even when focus moves into the conversation or the properties pane. */
export abstract class ArtifactPropertiesViewPane extends ViewPane {
	constructor(
		protected readonly contribution: ArtifactPropertiesOptions,
		container: HTMLElement,
		options: IViewPaneOptions,
		@IEditorPart editors: IEditorPart,
	) {
		super(container, options);
		this.contentElement.classList.add('ash-artifact-editor-properties');
		this.contentElement.tabIndex = 0;
		const visible = observableFromEvent(this, this.onDidChangeBodyVisibility, () => this.isBodyVisible());
		const active = observableSignalFromEvent(this, editors.onDidChangeEditors).map(() => editors.activeGroup.activePane);
		this._register(autorunWithStore((reader, store) => {
			const pane = visible.read(reader) && active.read(reader);
			if (!pane) return;
			this.renderProperties(pane, store);
			store.add(toDisposable(() => this.contentElement.replaceChildren()));
		}));
	}

	protected abstract renderProperties(pane: IEditorPane, store: DisposableStore): void;

	protected section(label: string): HTMLElement {
		const section = h(this.contentElement.ownerDocument, 'div', {}, label);
		this.contentElement.append(section);
		return section;
	}

	protected renderExport(source: ArtifactExportSource | undefined, store: DisposableStore): void {
		if (!source) return;
		const section = store.add(new ArtifactExportSection(this.contentElement.ownerDocument));
		section.update(source);
		this.contentElement.append(section.element);
	}

	protected field(label: string): HTMLElement {
		const document = this.contentElement.ownerDocument;
		const value = h(document, 'dd');
		this.contentElement.append(h(document, 'dl', {}, h(document, 'dt', {}, label), value));
		return value;
	}

	public override focus(): void { this.contentElement.focus(); }
}

/** The destination label is a readout. Editing always goes through the registered link command. */
export class ArtifactLinkProperties extends Disposable {
	private readonly address: HTMLElement;

	constructor(
		container: HTMLElement, menu: MenuId, ariaLabel: string, scope: IContextKeyService, actionContext: unknown,
		@IInstantiationService instantiation: IInstantiationService,
	) {
		super();
		this.address = h(container.ownerDocument, 'div', { className: 'ash-artifact-link-address' });
		container.append(this.address);
		this._register(instantiation.createInstance(MenuWorkbenchToolBar, container, menu, {
			ariaLabel, contextKeyService: scope, actionContext, menuOptions: { shouldForwardArgs: true },
			toolbarOptions: floatingToolbarOptions,
			responsiveBehavior: { enabled: true, stableActionWidths: true },
		}));
	}

	update(label: string | undefined): void {
		this.address.hidden = !label;
		if (this.address.title !== (label ?? '')) this.address.title = this.address.textContent = label ?? '';
	}
}
