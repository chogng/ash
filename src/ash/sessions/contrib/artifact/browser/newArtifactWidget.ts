import { h } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import type { Icon } from '../../../../base/common/icon.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { chatCreationKinds, type ChatCreationKind } from '../../../../workbench/services/sessions/common/session.js';
import { CREATE_ARTIFACT_SESSION_COMMAND_ID } from '../../../common/sessionCommands.js';
import { getArtifactTitle } from './artifactKindPresentation.js';
import './newArtifactWidget.css';

// At 40px the Agent Window font selects the creation artwork for these glyphs.
const creationIcons: Record<ChatCreationKind, Icon> = {
	docs: Lxicon.file,
	slides: Lxicon.slides,
	design: Lxicon.design,
	sheet: Lxicon.sheets,
	whiteboard: Lxicon.whiteboard,
	data: Lxicon.database,
	motion: Lxicon.motion,
};

/** Artifact creation shortcuts that start a chat with the selected artifact context. */
export class NewArtifactWidget extends Disposable {
	readonly domNode: HTMLElement;

	constructor(ownerDocument: Document, @ICommandService commands: ICommandService, @INotificationService notifications: INotificationService) {
		super();
		this.domNode = h(ownerDocument, 'div', { className: 'ash-new-artifact' });
		let creating = false;
		for (const kind of chatCreationKinds) {
			const button = this._register(new Button(this.domNode, {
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
