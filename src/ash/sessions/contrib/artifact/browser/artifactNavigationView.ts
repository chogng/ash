import { h } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { Event } from '../../../../base/common/event.js';
import { autorun, observableFromEvent } from '../../../../base/common/observable.js';
import { localize } from '../../../../nls.js';
import { AccessibilityVerbositySettingId, IAccessibleViewService } from '../../../../platform/accessibility/browser/accessibleView.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { ViewPane, type IViewPaneOptions } from '../../../../workbench/browser/parts/views/viewPane.js';
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
import { chatCreationKinds, type ChatCreationKind } from '../../../../workbench/services/sessions/common/session.js';
import { ArtifactEditorPane } from './artifactEditor.js';
import { getArtifactTitle } from './artifactKindPresentation.js';
import { openArtifacts } from './artifactWorkspaceOpener.js';

export class ArtifactNavigationView extends ViewPane {
	private readonly allTypes: Button;

	constructor(parent: HTMLElement, options: IViewPaneOptions,
		@IEditorService editors: IEditorService,
		@IInstantiationService instantiation: IInstantiationService,
		@IContextKeyService contexts: IContextKeyService,
		@IAccessibleViewService accessible: IAccessibleViewService,
		@INotificationService notifications: INotificationService,
	) {
		super(parent, options);
		const navigation = h(parent.ownerDocument, 'nav', { className: 'ash-sessions-sidebar-links', attributes: { 'aria-label': localize('sessions.artifacts.type', 'Type') } });
		this.contentElement.append(navigation);
		this._register(contexts.createScoped(navigation)).createKey('sessionsArtifactNavigationFocused', true);
		const hint = accessible.getOpenAriaHint(AccessibilityVerbositySettingId.Artifacts);
		if (hint) { navigation.setAttribute('aria-description', hint); }
		const getPage = () => editors.visibleEditorPanes.find(pane => pane instanceof ArtifactEditorPane)?.page;
		const page = observableFromEvent(this, Event.any(editors.onDidActiveEditorChange, editors.onDidVisibleEditorsChange), getPage);
		const createButton = (kind: ChatCreationKind | 'any', label: string): Button => {
			const button = this._register(new Button(navigation, {
				...defaultButtonStyles, label, presentation: 'secondary',
				onClick: () => {
					const current = getPage();
					if (current && !current.activeWorkspaceRequest) {
						current.setCatalogKind(kind);
						return;
					}
					void instantiation.invokeFunction(accessor => openArtifacts(accessor, catalog => {
						catalog.showHome();
						catalog.setCatalogKind(kind);
					})).catch(error => notifications.error(String(error)));
				},
			}));
			button.toggleClassName('ash-sessions-sidebar-link', true);
			return button;
		};
		this.allTypes = createButton('any', localize('sessions.artifacts.all', 'All'));
		const types = chatCreationKinds.map(kind => ({ kind, button: createButton(kind, getArtifactTitle(kind)) }));
		this._register(autorun(reader => {
			const selected = page.read(reader)?.catalogKind.read(reader);
			this.allTypes.checked = selected === 'any';
			for (const { kind, button } of types) { button.checked = selected === kind; }
		}));
	}

	public override focus(): void { this.allTypes.focus(); }
}
