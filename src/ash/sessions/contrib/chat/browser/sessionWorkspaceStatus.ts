import '../../../../workbench/contrib/sessions/browser/chat/media/chatInputCard.css';
import { h } from '../../../../base/browser/dom.js';
import { getHoverDelegate } from '../../../../base/browser/ui/hover/hoverDelegate.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { autorun } from '../../../../base/common/observable.js';
import { IProjectsViewService } from '../../../../workbench/contrib/sessions/browser/projects/projectsView.js';
import type { IChatWidgetModel } from '../../../../workbench/contrib/chat/browser/widget/chatWidget.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';

/** A saved Chat shows its project membership independently of the execution directory. */
export class SessionWorkspaceStatus extends Disposable {
	constructor(
		footer: HTMLElement,
		model: IChatWidgetModel,
		@ISessionsManagementService sessions: ISessionsManagementService,
		@IProjectsViewService projects: IProjectsViewService,
	) {
		super();
		const status = h(footer.ownerDocument, 'span', {
			className: 'ash-session-workspace-status',
			properties: { hidden: true },
		});
		footer.prepend(status);
		const hover = this._register(getHoverDelegate().setupHover({ target: status, content: '' }));
		this._register(toDisposable(() => status.remove()));
		const update = () => {
			const session = model.threadId && sessions.sessions.find(candidate => candidate.sessionId === model.sessionId);
			const label = session && !session.backendSessionId
				? projects.state.get().projects.find(project => !project.archived && project.sessionIds?.includes(session.sessionId))?.name ?? ''
				: '';
			status.hidden = !label;
			if (status.textContent !== label) {
				status.textContent = label;
				hover.update(label);
			}
		};
		this._register(model.onDidChange(update));
		this._register(sessions.onDidChange(update));
		this._register(autorun(reader => {
			projects.state.read(reader);
			update();
		}));
		const state = projects.state.get();
		if (!state.hasLoaded && !state.loading) void projects.reload();
	}
}
