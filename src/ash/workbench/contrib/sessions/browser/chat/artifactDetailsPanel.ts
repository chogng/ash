import { addDisposableListener, h } from '../../../../../base/browser/dom.js';
import { Disposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { localize } from '../../../../../nls.js';
import type { ArtifactAction, IArtifactIntegrationBinding } from '../../../../../platform/artifactIntegrations/common/artifactIntegration.js';
import { ArtifactButtons } from './artifactButtons.js';
import './media/artifactIntegrations.css';

/** Displays provider-supplied action effects and returns only an explicitly chosen action. */
export class ArtifactDetailsPanel extends Disposable {
	readonly element: HTMLElement;
	private readonly title: HTMLHeadingElement;

	constructor(
		document: Document,
		binding: IArtifactIntegrationBinding,
		onChoose: (action: ArtifactAction) => void,
		onDismiss: () => void,
		renderFollowUp?: (container: HTMLElement) => Disposable,
	) {
		super();
		const element = this.element = h(document, 'section', { className: 'ash-session-artifact-details' });
		const title = this.title = h(document, 'h2');
		title.id = generateUuid();
		title.textContent = binding.details?.title ?? binding.artifact.label;
		title.tabIndex = -1;
		element.setAttribute('role', 'dialog');
		element.setAttribute('aria-labelledby', title.id);
		const body = h(document, 'div', { className: 'ash-session-artifact-details-body' });
		element.append(title, body);
		if (binding.details?.description) body.append(h(document, 'p', {}, binding.details.description));
		const consent = h(document, 'p');
		if (binding.actions.length) {
			consent.textContent = localize('sessions.github.artifactActionConsent', 'Select an action to authorize its described effect');
		} else {
			consent.setAttribute('role', 'status');
			consent.textContent = localize('sessions.artifact.noActions', 'No actions are available for this artifact.');
		}
		body.append(consent);
		if (binding.unavailableReason) {
			body.append(h(document, 'p', { attributes: { role: 'status' } }, binding.unavailableReason));
		}
		if (renderFollowUp) {
			this._register(renderFollowUp(body));
		}
		const actions = h(document, 'div', { className: 'ash-session-artifact-details-actions' });
		body.append(actions);
		this._register(new ArtifactButtons(actions)).update([
			...binding.actions.map(action => ({
				id: `choice:${action.id}`,
				label: action.label,
				description: action.description,
				run: () => onChoose(action),
			})),
			{ id: 'close', label: localize('sessions.github.artifactCloseDetails', 'Close artifact details'), run: onDismiss },
		]);
		this._register(addDisposableListener(element, 'keydown', event => {
			if (event.key === 'Escape') {
				event.stopPropagation();
				onDismiss();
			}
		}));
		this._register(toDisposable(() => element.remove()));
	}

	focus(): void {
		this.title.focus();
	}
}
