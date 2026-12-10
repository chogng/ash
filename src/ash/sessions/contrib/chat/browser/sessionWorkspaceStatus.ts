import './media/chatInputCard.css';
import { h } from '../../../../base/browser/dom.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { autorun } from '../../../../base/common/observable.js';
import { basename } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import type { IChatWidgetModel } from '../../../../workbench/contrib/chat/browser/widget/chatWidget.js';
import { chatExecutionWorkspace } from '../../../../workbench/services/sessions/common/session.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { IProjectsViewService } from '../../projects/browser/projectsViewService.js';

/** Shows the draft's project or the conversation's execution directory. */
export class SessionWorkspaceStatus extends Disposable {
	constructor(
		footer: HTMLElement,
		model: IChatWidgetModel,
		@ISessionsManagementService sessions: ISessionsManagementService,
		@IProjectsViewService projects: IProjectsViewService,
	) {
		super();
		const directory = h(footer.ownerDocument, 'span', {
			className: 'ash-session-workspace-status',
			properties: { hidden: true },
		});
		footer.prepend(directory);
		this._register(toDisposable(() => directory.remove()));
		const update = () => {
			const session = model.threadId && sessions.sessions.find(candidate => candidate.sessionId === model.sessionId);
			const workspace = session ? chatExecutionWorkspace(session, session.chats.find(chat => chat.threadId === model.threadId)) : undefined;
			const root = workspace?.root ?? '';
			const source = session ? session.workspace : undefined;
			const draft = model.untitledSessionId && sessions.untitledSessions.find(candidate => candidate.untitledSessionId === model.untitledSessionId);
			const project = draft && projects.state.get().projects.find(candidate => candidate.id === draft.projectId);
			let label = project ? project.name : root;
			if (workspace?.authorityId === 'local' && source?.authorityId === 'local' && source.root !== root) {
				// The Session keeps the selected folder while the Thread runs in its managed checkout.
				label = basename(URI.file(source.root)) || source.root;
			}
			const tooltip = root || label;
			if (directory.textContent === label && directory.title === tooltip) { return; }
			directory.hidden = !label;
			directory.textContent = label;
			directory.title = tooltip;
		};
		this._register(model.onDidChange(update));
		this._register(sessions.onDidChange(update));
		this._register(autorun(reader => {
			projects.state.read(reader);
			update();
		}));
	}
}
