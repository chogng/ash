import type { ResolvedChatContext } from '../../../services/chat/common/chatContextService.js';
import { type ChatCreationKind, isChatCreationKind } from '../../../services/sessions/common/session.js';

const boundArtifactContextName = 'ash.boundArtifact';
const artifactRequestPrefix = 'ash.artifactRequest.';
const creationContextPrefix = 'ash.creation.';

/** These persisted instructions still belong to the request when it is replayed. */
export function isChatArtifactInstruction(name: string): boolean {
	return name === boundArtifactContextName || (name.startsWith(artifactRequestPrefix) && isChatCreationKind(name.slice(artifactRequestPrefix.length)))
		|| (name.startsWith(creationContextPrefix) && isChatCreationKind(name.slice(creationContextPrefix.length)));
}

const creationInstructions: Record<ChatCreationKind, string> = {
	docs: 'Create the document requested by the user. Your final reply must be the complete, standalone Markdown document, without an outer code fence. Do not reply with only a file path, a summary of what you created, or a completion notice. Ash converts the final reply into an editable Word document (.docx) when the turn completes.',
	slides: 'Create the presentation requested by the user. Develop a clear narrative and provide slide-by-slide content, with speaker notes or visual direction where useful. Use a format you can actually produce; do not claim that an Ash-native slide file or editor is available.',
	design: 'Create the design requested by the user. Provide a concrete visual concept, layout, typography, colors and implementation details or assets appropriate to the request. Use formats you can actually produce; do not claim that an Ash-native design file or editor is available.',
	sheet: 'Create the spreadsheet requested by the user. Structure the rows and columns, include the needed formulas, and explain assumptions or inputs. Use formats you can actually produce; do not claim that an Ash-native spreadsheet file or editor is available.',
	whiteboard: 'Create the whiteboard requested by the user. Organize the ideas spatially with clear groups, relationships and labels, using a diagram or structured content appropriate to the request. Use formats you can actually produce; do not claim that an Ash-native whiteboard file or editor is available.',
	data: 'Create the requested data visualization. Use the available data to highlight the relevant metrics and trends. Explain calculations and assumptions. Use the available output formats and only report files actually created.',
	motion: 'Create the motion work requested by the user. Develop the timing, scenes, transitions and animation behavior, with executable code or a concrete storyboard where appropriate. Use formats you can actually produce; do not claim that an Ash-native motion file or editor is available.',
};

/** The stable context name survives accepted Turn persistence and history replay. */
export function getChatCreationContext(kind: ChatCreationKind, preferences?: string, local = false): ResolvedChatContext {
	const content = [!local && creationInstructions[kind], preferences].filter(Boolean).join('\n');
	return { name: creationContextPrefix + kind, content };
}
