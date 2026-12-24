import { Emitter } from '../../../../base/common/event.js';
import { localize } from '../../../../nls.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import type { IAccessibleViewImplementation } from '../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { AccessibleContentProvider, AccessibleViewProviderId, AccessibleViewType, AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { IEditorPart } from '../../../browser/parts/editor/editorPart.js';
import { SessionChangesEditor } from './sessionChangesEditor.js';

/** Uses the live editor content and restores focus to its owning surface. */
export function getSessionsChangesAccessibilityProviders(): readonly IAccessibleViewImplementation[] {
	const providers: IAccessibleViewImplementation[] = [];
	for (const type of [AccessibleViewType.Help, AccessibleViewType.View]) {
		providers.push({
			type,
			name: `sessionsChangesEditor.${type}`,
			priority: 100,
			when: ContextKeyExpr.has('sessionsChangesEditorFocused'),
			getProvider: accessor => {
				const pane = accessor.get(IEditorPart).activePane;
				if (!(pane instanceof SessionChangesEditor)) {
					return undefined;
				}
				const controller = new AbortController();
				const changed = new Emitter<void>();
				let content: string | undefined;
				const provider = new AccessibleContentProvider(
					AccessibleViewProviderId.SessionsChanges,
					{ type },
					() => type === AccessibleViewType.View ? content ?? pane.getAccessibleContent() : localize('sessions.changes.editorHelp', "Changes editor\nThe file list and comparisons share this editor. Use Changes in the title toolbar to select All Changes, Changes from Turn, Uncommitted Changes, or Compare Against. In More Actions, choose Show File List or use More Settings to group files by folder. When All Changes or Changes from Turn contains files that can be committed, use Preview commit to select files and enter a commit message. Use Up and Down to browse files, Left and Right to close and open folders, Space to preview while keeping list focus, or Enter to focus the diff. Select files and use the context menu to mark them reviewed or unreviewed. Changes and Files are separate tabs in the same editor group. Use the Changes toolbar to create a pull request or review merge options. Use Down Arrow for more actions. Session information shows branch actions and checks. Alt+F2 reads the file list and before and after contents.") + '\n' + localize('sessions.changes.editorActionsHelp', 'Use the file toolbar to mark a file Viewed, open its workspace file, expand the full file or collapse unchanged regions. Marking Viewed collapses that comparison; marking it unviewed expands it. Read markers belong to the captured revision. Preview commit asks for a message and prepares the exact captured file for review before committing.') + '\n' + localize('sessions.github.artifactActionHelp', 'For a recorded pull request artifact, open the pull request actions in Changes. Press Enter or Space on Autopilot or Activities to expand or collapse that section. Each artifact remembers which sections are expanded when you reopen its details. The panel describes each merge option and its effect. Use Tab to reach a merge action and Enter to authorize it. Escape closes the panel without authorizing a merge.') + '\n' + localize('sessions.changes.diffViewHelp', 'In More Actions, open Diff View and choose Inline, Side by Side, or Automatic.') + '\n' + localize('sessions.changes.runCodeReviewHelp', 'Choose Run Code Review to review uncommitted workspace changes in the current session. To open a separate review, choose Run Code Review in New Session from the Command Palette.'),
					() => {
						controller.abort();
						changed.dispose();
						pane.focus();
					},
					AccessibilityVerbositySettingId.SessionsChanges,
				);
				if (type === AccessibleViewType.View) {
					provider.onDidChangeContent = changed.event;
					void pane.readAccessibleContent(controller.signal).catch(error => String(error)).then(value => {
						if (!controller.signal.aborted && value !== undefined) {
							content = value;
							changed.fire();
						}
					});
				}
				return provider;
			},
		});
	}
	return providers;
}
