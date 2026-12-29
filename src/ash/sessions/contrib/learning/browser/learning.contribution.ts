import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { AgentWindowModeContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
import { LibraryEditor } from '../../library/browser/libraryEditor.js';
import { showLibraryCommand } from '../../library/common/library.js';
import { openProjectKnowledge } from '../common/learning.js';
import { ILearningService } from '../../../../platform/learning/common/learningService.js';
import { librarySectionRegistry } from '../../library/browser/library.js';
import { LearningWidget } from './learningWidget.js';

librarySectionRegistry.register({
	id: LearningWidget.id, order: 40, get title() { return LearningWidget.title; },
	isAvailable: services => !!services.getOptional(ILearningService),
	create: (services, host) => services.createInstance(LearningWidget, host),
});

CommandsRegistry.register(openProjectKnowledge, async (accessor, project) => {
	if (typeof project !== 'string' || !project || accessor.get(IContextKeyService).getValue(AgentWindowModeContext.key) !== 'chat') return;
	const editors = accessor.get(IEditorService);
	await accessor.get(ICommandService).executeCommand(showLibraryCommand);
	const editor = editors.activeEditorPane;
	if (!(editor instanceof LibraryEditor)) return;
	const section = editor.openSection(LearningWidget.id);
	if (section instanceof LearningWidget) await section.openSpace({ project, mode: 'chat' });
});
