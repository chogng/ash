import { h } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import { ScrollPager } from '../../../../base/browser/ui/scrollbar/scrollPager.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { chatCreationKinds } from '../../../../workbench/services/sessions/common/session.js';
import { CREATE_ARTIFACT_SESSION_COMMAND_ID } from '../../../common/sessionCommands.js';
import { creationIcons, getArtifactTitle } from '../../../../workbench/contrib/sessions/browser/artifact/artifactKindPresentation.js';
import './newArtifactWidget.css';

/** Artifact creation shortcuts that start a chat with the selected artifact context. */
export class NewArtifactWidget extends Disposable {
	readonly domNode: HTMLElement;

	constructor(ownerDocument: Document, @ICommandService commands: ICommandService, @INotificationService notifications: INotificationService) {
		super();
		this.domNode = h(ownerDocument, 'div', { className: 'ash-new-artifact' });
		const pager = this._register(new ScrollPager(this.domNode));
		let creating = false;
		for (const kind of chatCreationKinds) {
			const button = this._register(new Button(pager.contentElement, {
				...defaultButtonStyles, presentation: 'secondary', label: getArtifactTitle(kind),
				onClick: () => {
					if (creating) return;
					creating = true;
					this.domNode.setAttribute('aria-busy', 'true');
					void commands.executeCommand(CREATE_ARTIFACT_SESSION_COMMAND_ID, kind).catch(error => notifications.error(error)).finally(() => {
						creating = false;
						this.domNode.removeAttribute('aria-busy');
					});
				},
			}));
			button.element.classList.add('ash-new-artifact-button');
			button.element.dataset.creationKind = kind;
			const illustration = h(ownerDocument, 'span', {
				className: 'ash-new-artifact-illustration ash-artifact-type',
				attributes: { 'aria-hidden': 'true', 'data-artifact-kind': kind },
			});
			appendIcon(creationIcons[kind], illustration);
			button.element.prepend(illustration);
		}
	}
}
