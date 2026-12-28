import { IAgentHostInputCompletionService } from '../../../../../../../platform/agentHost/common/agentService.js';
import { ITextModel, TrackedRangeStickiness } from '../../../../../../../editor/common/model.js';
import { Disposable, toDisposable } from '../../../../../../../base/common/lifecycle.js';
import { getWindowIcon } from '../../../../../../../base/browser/ui/lxicons/lxicon.js';
import type { Icon } from '../../../../../../../base/common/icon.js';
import { Lxicon } from '../../../../../../../base/common/lxicons.js';
import { canceled } from '../../../../../../../base/common/errors.js';
import { withAbortSignal, CancellationToken, CancellationTokenSource } from '../../../../../../../base/common/cancellation.js';
import { generateUuid } from '../../../../../../../base/common/uuid.js';
import { basename, dirname, extUri } from '../../../../../../../base/common/resources.js';
import { URI } from '../../../../../../../base/common/uri.js';
import { getNLSLanguage, localize } from '../../../../../../../nls.js';
import { ILanguageFeaturesService } from '../../../../../../../editor/common/services/languageFeatures.js';
import { EditorOption } from '../../../../../../../editor/common/config/editorOptions.js';
import { SuggestController } from '../../../../../../../editor/contrib/suggest/browser/suggestController.js';
import { IWorkspaceContextService } from '../../../../../../../platform/workspace/common/workspace.js';
import { FileSystemProviderErrorCode, IFileService, toFileSystemProviderErrorCode } from '../../../../../../../platform/files/common/files.js';
import { ISearchService } from '../../../../../../services/search/common/search.js';
import { QueryBuilder } from '../../../../../../services/search/common/queryBuilder.js';
import { IEditorGroupsService } from '../../../../../../services/editor/common/editorGroupsService.js';
import type { ChatContextAttachment } from '../../../../../../services/chat/common/chatContextService.js';
import { IChatSessionNavigationService } from '../../../../../../services/chat/common/chatSessionNavigationService.js';
import { IChatAttachmentResolveService } from '../../../attachments/chatAttachmentResolveService.js';
import type { IChatInputEditor } from '../chatInputEditorRegistry.js';
import { createCompletionRequest, CompletionContext, CompletionItemKind, CompletionTriggerKind, type LanguageCompletionProviderCommandRequest, type CompletionProviderRegistrationOptions, type CompletionCandidateList } from '../../../../../../../editor/common/languages.js';
import { Position } from '../../../../../../../editor/common/core/position.js';
import { Range } from '../../../../../../../editor/common/core/range.js';
import { matchedCharacterIndices, type SlashCommandCatalog } from '../../../../common/slashCommands.js';
import { suggestSlashParameters, type SlashChoiceCache } from '../../../../common/slashCommandParameters.js';
import type { SkillSelectorCatalog } from '../../../../common/skillSelectors.js';
import { createChatReferenceVariableEntry } from '../../../../common/attachments/chatVariableEntries.js';
import { computeCompletionRanges, getAttachedContextCompletionMatch, getCompletionRangeWord, isBareChatCompletion, isEmptyUpToCompletionWord } from './chatInputCompletionUtils.js';

export const CHAT_INPUT_LANGUAGE_ID = 'ash-chat-input';

/** Group order is shared by host and Workbench resource providers. */
export function chatResourceCompletionGroup(isDirectory: boolean) {
	return isDirectory
		? { order: 2, label: localize('chat.input.completion.folders', 'Folders') }
		: { order: 1, label: localize('chat.input.completion.files', 'Files') };
}

type ConversationCompletionDestination = { readonly sessionId: string; readonly threadId: string; }
	| { readonly providerId: string; readonly draft: { readonly id: string; readonly generation: number; }; };

interface ConversationCompletionSelection {
	readonly sessionId: string;
	readonly threadId: string;
	readonly destination: ConversationCompletionDestination;
	readonly mention: boolean;
	readonly start: number;
	readonly end: number;
	readonly text: string;
}

export interface ChatConversationCompletionHost {
	getDestination(): ConversationCompletionDestination | undefined;
	accept(replacement: { readonly start: number; readonly end: number; }, attachment: ChatContextAttachment, signal: AbortSignal): Promise<void>;
}

function sameConversationDestination(left: ConversationCompletionDestination, right: ConversationCompletionDestination): boolean {
	if ('draft' in left) return 'draft' in right && left.providerId === right.providerId && left.draft.id === right.draft.id && left.draft.generation === right.draft.generation;
	return 'sessionId' in right && left.sessionId === right.sessionId && left.threadId === right.threadId;
}

function conversationCompletionTitle(title: string): string {
	return title.replace(/\s+/gu, ' ').trim() || localize('chat.input.completion.untitledConversation', 'Untitled session');
}

/** Resolves conversation references through the host catalog and the current draft owner. */
export class ChatConversationCompletions extends Disposable {
	constructor(
		input: IChatInputEditor,
		host: ChatConversationCompletionHost,
		@ILanguageFeaturesService features: ILanguageFeaturesService,
		@IChatSessionNavigationService navigation: IChatSessionNavigationService,
	) {
		super();
		const editor = input.codeEditor;
		const model = input.getModel?.();
		if (!editor || !model) return;

		const getSources = (destination: ConversationCompletionDestination, mention: boolean) => {
			const conversations = navigation.getConversationsForReference?.({ includeArchived: !mention }) ?? [];
			const providerId = 'draft' in destination ? destination.providerId
				: conversations.find(item => sameConversationDestination(item, destination))?.providerId;
			return providerId === undefined ? [] : conversations.filter(item => item.providerId === providerId);
		};
		const isCurrent = (resource: string | undefined, version: number) => !this.isDisposed && !model.isDisposed()
			&& resource === model.uri.toString() && version === model.getVersionId() && !editor.getOption(EditorOption.readOnly);
		this._register(features.completionProvider.register({
			id: `ash.chat.conversationReference.${generateUuid()}`,
			languageIds: [CHAT_INPUT_LANGUAGE_ID],
			triggerCharacters: ['@', '#'],
			provideCompletionItems: (document, position, context, _token) => {
				const request = createCompletionRequest(document, position, context);
				const destination = host.getDestination();
				if (!destination || !isCurrent(request.resource?.toString(), request.snapshot.version)) return undefined;
				const ranges = computeCompletionRanges(model, request.position, /[@#][^\s#@]*/u, true);
				const token = ranges && getCompletionRangeWord(ranges);
				if (!ranges || !token) return undefined;
				const mention = token.startsWith('@');
				const input = token.toLowerCase();
				if (!mention && ('draft' in destination || (!'#session'.startsWith(input) && !input.startsWith('#session:')))) return undefined;
				const query = mention ? token.slice(1) : token.slice('#session:'.length);
				const { replace: range } = ranges;
				const start = model.getOffsetAt(range.getStartPosition());
				const end = model.getOffsetAt(range.getEndPosition());
				const text = model.getValueInRange(range);
				// Make session references discoverable on '#'. Keep direct title suggestions for
				// existing users who already typed a prefix such as '#sess'.
				if (token === '#') {
					if (!getSources(destination, false).length) return undefined;
					return {
						incomplete: true, suggestions: [{
							id: 'session', label: '#session', kind: CompletionItemKind.Reference, range, insertText: '#session:',
							detail: localize('chat.input.completion.attachSession', 'Attach a chat session'), sortText: 'z', preselect: false,
							command: { id: 'ash.chat.completeSession', title: localize('chat.context.add', 'Add context'), arguments: [destination, start] },
						}]
					};
				}
				const sources = getSources(destination, mention).sort((left, right) => (right.updatedAt ?? 0) - (left.updatedAt ?? 0));
				const items = sources.flatMap(source => {
					const current = sameConversationDestination(source, destination);
					if (mention && current) return [];
					const title = conversationCompletionTitle(source.title);
					const matches = matchedCharacterIndices(title, query);
					if (query && !matches.length) return [];
					const selection: ConversationCompletionSelection = { sessionId: source.sessionId, threadId: source.threadId, destination, mention, start, end, text };
					const updated = source.updatedAt === undefined ? undefined : new Date(source.updatedAt).toLocaleString(getNLSLanguage());
					const detail = current ? [localize('chat.input.completion.currentConversation', 'Current session'), updated].filter(Boolean).join(' · ')
						: mention ? source.providerLabel ?? updated : updated;
					return [{
						id: JSON.stringify([source.sessionId, source.threadId]), label: title, labelMatchIndices: matches,
						kind: CompletionItemKind.Reference, range, insertText: text, filterText: token, preselect: isBareChatCompletion(token) ? false : undefined,
						detail,
						group: mention ? { order: 0, label: localize('chat.input.completion.conversations', 'Sessions') } : undefined,
						command: { id: 'ash.chat.acceptConversationCompletion', title: localize('chat.context.add', 'Add context'), arguments: [selection] },
					}];
				});
				return { suggestions: items.slice(0, mention ? 50 : 100), incomplete: true };
			},
			executeCompletionCommand: async (request, token) => {
				return withAbortSignal(token, async signal => {
					const destination = host.getDestination();
					if (signal.aborted || !destination || !isCurrent(request.resource?.toString(), request.snapshot.version)) return;
					const cursor = input.getSelection();
					if (request.command.id === 'ash.chat.completeSession') {
						const [owner, start] = request.command.arguments;
						if (typeof start === 'number' && cursor.anchor === cursor.active && cursor.active === start + '#session:'.length
							&& request.snapshot.getText().slice(start, cursor.active) === '#session:' && editor.hasTextFocus()
							&& sameConversationDestination(destination, owner as ConversationCompletionDestination)) {
							SuggestController.get(editor)?.triggerSuggest();
						}
						return;
					}
					const selection = request.command.arguments[0] as ConversationCompletionSelection;
					if (!sameConversationDestination(destination, selection.destination)
						|| request.snapshot.getText().slice(selection.start, selection.end) !== selection.text) return;
					if (cursor.anchor !== selection.end || cursor.active !== selection.end) return;
					const source = getSources(destination, selection.mention).find(item => item.sessionId === selection.sessionId && item.threadId === selection.threadId);
					if (!source) return;
					const attachment = createChatReferenceVariableEntry(source.sessionId, source.threadId, conversationCompletionTitle(source.title));
					await host.accept(selection, { ...attachment, id: `${attachment.id}:${generateUuid()}` }, signal);
				});
			},
		}));
	}
}

export function chatCommandIcon(name: string, document?: Document): Icon {
	switch (name) {
		case 'theme': return Lxicon.symbolColor;
		case 'new': return document ? getWindowIcon(document, Lxicon.add, Lxicon.addLarge) : Lxicon.add;
		case 'config': return Lxicon.gear;
		case 'plugins': return document ? getWindowIcon(document, Lxicon.extensions, Lxicon.extensionsLarge) : Lxicon.extensions;
		case 'skills': return document ? getWindowIcon(document, Lxicon.skill, Lxicon.skillLarge) : Lxicon.skill;
		case 'lsp': return Lxicon.languageServer;
		case 'permission': return Lxicon.lock;
		case 'guardian': return Lxicon.verified;
		case 'ask': return Lxicon.question;
		case 'plan': return Lxicon.plan;
		case 'debug': return Lxicon.bug;
		case 'swarm': return Lxicon.swarm;
		case 'side': return Lxicon.chat;
		case 'btw': return Lxicon.comment;
		case 'advisor': return Lxicon.commentDiscussion;
		case 'compact': return Lxicon.fold;
		case 'init': return Lxicon.fileText;
		case 'team': return Lxicon.collab;
		case 'review': return Lxicon.codeReview;
		default: return Lxicon.command;
	}
}

/** Adapts the Chat slash-command catalog to Stanza's completion contract. */
export function createChatCommandCompletionProvider(catalog: SlashCommandCatalog, submit?: (text: string) => void, retrigger?: (text: string) => void, ownerDocument?: Document): CompletionProviderRegistrationOptions {
	let choices: SlashChoiceCache | undefined;
	const next = (name: string) => ({ id: 'ash.chat.nextParameter', title: name, arguments: [name] });
	return Object.freeze({
		id: 'ash.chat.commands',
		languageIds: Object.freeze([CHAT_INPUT_LANGUAGE_ID]),
		triggerCharacters: Object.freeze(['/', ' ']),
		provideCompletionItems: (document: ITextModel, position: Position, context: CompletionContext, token: CancellationToken) => {
			if (context.triggerKind !== CompletionTriggerKind.TriggerForIncompleteCompletions) choices = undefined;
			// Keep the arguments in the match so their completions use the same leading-command check.
			const commandRange = computeCompletionRanges(document, position, /\/.*/gu);
			if (!commandRange) return emptyCompletionResult();
			const prefix = getCompletionRangeWord(commandRange);
			if (!prefix || !isEmptyUpToCompletionWord(document, commandRange)) return emptyCompletionResult();
			const { lineNumber } = position;
			const line = document.getLineContent(lineNumber);
			const commandStart = commandRange.insert.startColumn - 1;
			const cursor = position.column - 1;
			const separator = prefix.search(/\s/u);
			if (separator >= 0) {
				const name = prefix.slice(1, separator);
				const parameters = catalog.parameters(name);
				if (!parameters?.length) return emptyCompletionResult();
				const offset = commandStart + separator + 1;
				return suggestSlashParameters(parameters, line.slice(offset), cursor - offset, token, choices ??= new WeakMap()).then(result => {
					if (!result || token.isCancellationRequested || parameters !== catalog.parameters(name)) return emptyCompletionResult();
					const { start, end, query, items, preselect } = result;
					const range = new Range(lineNumber, offset + start + 1, lineNumber, offset + end + 1);
					return {
						incomplete: true,
						suggestions: items.map((item, index) => {
							const more = item.next && offset + end === line.length;
							return {
								id: 'arg-' + index, label: item.label, detail: item.detail,
								labelMatchIndices: matchedCharacterIndices(item.label, query),
								kind: CompletionItemKind.Function, range, preselect: preselect && index === 0,
								insertText: item.insert + (more ? ' ' : ''), filterText: line.slice(offset + start, cursor) || item.label,
								...(more && retrigger ? { command: next(name) } : {}),
							};
						}),
					};
				});
			}
			const query = prefix.slice(1);
			const matches = catalog.matching(query);
			// A bare slash opens the menu. Only a typed name prefix implies a choice.
			const selectFirst = query.length > 0 && matches[0]?.name.startsWith(query.toLowerCase()) === true;
			const commandEnd = commandStart + line.slice(commandStart).search(/\s|$/u);
			const existingCommand = query ? line.slice(commandStart + 1, commandEnd) : undefined;
			return Object.freeze({
				suggestions: Object.freeze(matches.map((command, index) => {
					const end = command.name === existingCommand ? commandEnd : cursor;
					const replacementEnd = end + (/\s/u.test(line[end] ?? '') ? 1 : 0);
					const range = new Range(lineNumber, commandStart + 1, lineNumber, replacementEnd + 1);
					const binding = catalog.binding(command.name);
					const run = submit && binding?.origin === 'ui' && binding.runOnAccept;
					return Object.freeze({
						id: command.name,
						...(run ? { command: { id: 'ash.chat.acceptUICommand', title: command.description, arguments: [command.name] } }
							: retrigger && catalog.parameters(command.name)?.length ? { command: next(command.name) } : {}),
						label: command.name,
						labelMatchIndices: matchedCharacterIndices(command.name, query),
						iconId: chatCommandIcon(catalog.get(command.name)?.name ?? command.name, ownerDocument).id,
						kind: CompletionItemKind.Function,
						range,
						insertText: `/${command.name} `,
						detail: command.description,
						detailMatchIndices: matchedCharacterIndices(command.description, query),
						filterText: `/${command.name}`,
						sortText: command.name,
						preselect: selectFirst && index === 0,
					});
				})),
				incomplete: true,
			});
		},
		executeCompletionCommand: (request: LanguageCompletionProviderCommandRequest, token: CancellationToken) => {
			const name = request.command.arguments[0];
			if (token.isCancellationRequested || typeof name !== 'string') return;
			if (request.command.id === 'ash.chat.nextParameter' && catalog.parameters(name)?.length) {
				retrigger?.(request.snapshot.getText());
				return;
			}
			if (request.command.id !== 'ash.chat.acceptUICommand') return;
			const binding = catalog.binding(name);
			const text = request.snapshot.getText();
			if (binding?.origin === 'ui' && binding.runOnAccept && text.trim() === '/' + name) submit?.(text);
		},
	});
}

function emptyCompletionResult(): CompletionCandidateList {
	return Object.freeze({ suggestions: Object.freeze([]), incomplete: false });
}

interface ChatSkillCompletionOptions {
	readonly id: string;
	readonly languageId: string;
}

/** Adapts the Chat Skill catalog to the `$skill` completion contract. */
export function createChatSkillCompletionProvider(
	catalog: SkillSelectorCatalog,
	options: ChatSkillCompletionOptions = { id: 'ash.chat.skills', languageId: CHAT_INPUT_LANGUAGE_ID },
): CompletionProviderRegistrationOptions {
	return Object.freeze({
		id: options.id,
		languageIds: Object.freeze([options.languageId]),
		triggerCharacters: Object.freeze(['$']),
		provideCompletionItems: (document: ITextModel, position: Position, _context: CompletionContext, _token: CancellationToken) => {
			const token = activeSkillToken(document.getLineContent(position.lineNumber), position.column - 1);
			if (!token) {
				return emptyCompletionResult();
			}
			const matches = catalog.matching(token.query);
			const range = Range.fromPositions(
				new Position(position.lineNumber, token.startColumn + 1),
				new Position(position.lineNumber, token.endColumn + 1),
			);
			return Object.freeze({
				suggestions: Object.freeze(matches.map((skill, index) => Object.freeze({
					id: `${skill.source}:${skill.name}`,
					label: skill.displayName ?? `$${skill.name}`,
					kind: CompletionItemKind.Reference,
					range,
					insertText: `$${skill.name} `,
					detail: skill.description,
					filterText: `$${skill.name}`,
					sortText: skill.name,
					preselect: token.query.length > 0 && index === 0,
				}))),
				incomplete: true,
			});
		},
	});
}

function activeSkillToken(line: string, cursorColumn: number): { readonly query: string; readonly startColumn: number; readonly endColumn: number; } | undefined {
	if (cursorColumn > line.length) {
		return undefined;
	}
	const prefix = line.slice(0, cursorColumn);
	const startColumn = prefix.lastIndexOf('$');
	if (startColumn < 0 || (startColumn > 0 && !/\s/.test(line[startColumn - 1]!))) {
		return undefined;
	}
	const query = prefix.slice(startColumn + 1);
	if (!/^[a-z0-9-]*$/.test(query)) {
		return undefined;
	}
	const suffix = line.slice(cursorColumn);
	const suffixLength = suffix.search(/\s|$/);
	const tokenSuffix = suffix.slice(0, suffixLength);
	if (!/^[a-z0-9-]*$/.test(tokenSuffix)) {
		return undefined;
	}
	const tokenEnd = cursorColumn + tokenSuffix.length;
	return { query, startColumn, endColumn: tokenEnd + (/[ \t]/u.test(line[tokenEnd] ?? '') ? 1 : 0) };
}


/** Context suggestions bind accepted text to the originating composer's attachment owner. */
export class BuiltinDynamicCompletions extends Disposable {
	constructor(
		input: IChatInputEditor,
		host: {
			getAttachments(): readonly ChatContextAttachment[];
			getSessionId(): string | undefined;
			acquire(prepare: (signal: AbortSignal) => Promise<readonly ChatContextAttachment[]>, signal: AbortSignal): Promise<readonly ChatContextAttachment[]>;
		},
		@ILanguageFeaturesService features: ILanguageFeaturesService,
		@ISearchService search: ISearchService,
		@IWorkspaceContextService workspace: IWorkspaceContextService,
		@IEditorGroupsService groups: IEditorGroupsService,
		@IFileService files: IFileService,
		@IChatAttachmentResolveService resolver: IChatAttachmentResolveService,
		@IAgentHostInputCompletionService hostCompletions: IAgentHostInputCompletionService,
	) {
		super();
		const model = input.getModel?.();
		if (!model) { return; }
		const lifetime = new AbortController();
		this._register(toDisposable(() => lifetime.abort()));
		const id = `ash.chat.context.${generateUuid()}`;
		this._register(features.completionProvider.register({
			id,
			languageIds: [CHAT_INPUT_LANGUAGE_ID],
			// Incomplete results refresh across ':' and '-'. Registering them as standalone triggers
			// would exclude the active slash or skill provider when typing a hyphenated name.
			triggerCharacters: ['@', '#'],
			provideCompletionItems: async (document, position, context, token) => {
				const request = createCompletionRequest(document, position, context);
				if (token.isCancellationRequested || request.resource?.toString() !== model.uri.toString() || lifetime.signal.aborted
					|| request.snapshot.version !== model.getVersionId()) { return undefined; }
				const line = model.getLineContent(position.lineNumber);
				const ranges = computeCompletionRanges(model, request.position, /[@#][^\s@#]*/u, true);
				const word = ranges && getCompletionRangeWord(ranges);
				if (!word) { return emptyCompletionResult(); }
				if (/^#session:/iu.test(word)) return emptyCompletionResult();
				const resourceKind = /^[@#](file|folder):/iu.exec(word)?.[1]?.toLowerCase();
				const query = word.slice(resourceKind ? resourceKind.length + 2 : 1);
				const startColumn = ranges!.replace.startColumn;
				const endColumn = ranges!.replace.endColumn;
				const separatorLength = /[ \t]/u.test(line[endColumn - 1] ?? '') ? 1 : 0;
				const range = new Range(request.position.lineNumber, startColumn, request.position.lineNumber, endColumn + separatorLength);
				const start = model.getOffsetAt(range.getStartPosition());
				const candidates: ContextCompletion[] = [];
				const seen = new Set<string>();
				const add = (candidate: ContextCompletion, matched = false): void => {
					if (resourceKind && (resourceKind === 'folder') !== !!candidate.directory) return;
					if (seen.has(candidate.key) || !matched && !candidate.name.toLowerCase().includes(query.toLowerCase()) && !candidate.resource?.path.toLowerCase().includes(query.toLowerCase())) { return; }
					seen.add(candidate.key);
					candidates.push(candidate);
				};
				for (const attachment of resourceKind ? [] : host.getAttachments()) {
					if (attachment.kind === 'toolSelection') continue;
					const match = getAttachedContextCompletionMatch(word, attachment.name, attachment.kind);
					if (match) add({ key: `attachment:${attachment.id}`, name: attachment.name, attachmentId: attachment.id, match }, true);
				}
				candidates.sort((a, b) => b.match!.score - a.match!.score);
				// Host ownership only replaces workspace discovery. Draft captures remain local to the composer.
				const localFiles = !hostCompletions.getTriggerCharacters(host.getSessionId()).includes(word[0]!) && !/^attachment:/iu.test(query);
				for (const editor of localFiles ? groups.groups.flatMap(group => group.inputs) : []) {
					if (files.hasProvider(editor.resource) || editor.initialText !== undefined || editor.resource.scheme === 'untitled') { add({ key: editor.resource.toString(), name: basename(editor.resource), resource: editor.resource }); }
				}
				const folders = localFiles ? workspace.getWorkspace().folders : [];
				for (const folder of folders) { add({ key: folder.uri.toString(), name: folder.name, resource: folder.uri, directory: true }); }
				if (query && folders.length) {
					using cancellation = CancellationTokenSource.fromAbortSignal(lifetime.signal);
					using listener = token.onCancellationRequested(() => cancellation.cancel());
					const fileQuery = new QueryBuilder().file(folders.map(folder => folder.uri), { filePattern: query, sortByScore: true, maxResults: 50 });
					const found = await search.fileSearch(fileQuery, cancellation.token).catch(error => {
						// A disconnected workspace cannot invalidate references already captured in this draft.
						const code = toFileSystemProviderErrorCode(error);
						if (code === FileSystemProviderErrorCode.FileNotFound || code === FileSystemProviderErrorCode.Unavailable
							|| code === FileSystemProviderErrorCode.NoPermissions) return { results: [] };
						throw error;
					});
					for (const file of found.results) {
						add({ key: file.resource.toString(), name: basename(file.resource), resource: file.resource }, true);
						let parent = dirname(file.resource);
						const folder = folders.find(folder => extUri.isEqualOrParent(parent, folder.uri));
						while (folder && extUri.isEqualOrParent(parent, folder.uri)) {
							add({ key: parent.toString(), name: basename(parent), resource: parent, directory: true });
							if (extUri.isEqual(parent, folder.uri)) { break; }
							parent = dirname(parent);
						}
					}
				}
				if (token.isCancellationRequested || lifetime.signal.aborted || model.isDisposed() || model.getVersionId() !== request.snapshot.version) { throw canceled(); }
				return {
					suggestions: candidates.slice(0, 50).map((candidate, index) => ({
						id: candidate.key, label: candidate.name, kind: candidate.directory ? CompletionItemKind.Folder : candidate.resource ? CompletionItemKind.File : CompletionItemKind.Reference,
						group: word.startsWith('@') ? candidate.resource ? chatResourceCompletionGroup(!!candidate.directory)
							: { order: 3, label: localize('chat.input.completion.attached', 'Attached context') } : undefined,
						detail: candidate.resource?.path ?? localize('chat.input.completion.attached', 'Attached context'),
						labelMatchIndices: candidate.match?.indices, range, insertText: `${candidate.name} `,
						filterText: word, preselect: index === 0 && !isBareChatCompletion(word), sortText: String(index).padStart(3, '0'),
						command: { id: 'chat.attachContext', title: localize('chat.context.add', 'Add context'), arguments: [{ ...candidate, resource: candidate.resource?.toString(), start }] },
					})),
					incomplete: true,
				};
			},
			executeCompletionCommand: async (request: LanguageCompletionProviderCommandRequest, token: CancellationToken) => {
				return withAbortSignal(token, async signal => {
					if (request.resource?.toString() !== model.uri.toString() || lifetime.signal.aborted) { throw canceled(); }
					const candidate = request.command.arguments[0] as Omit<ContextCompletion, 'resource'> & { resource?: string; start: number; };
					if (model.getVersionId() !== request.snapshot.version) { throw canceled(); }
					// Track only the accepted label so typing elsewhere can continue during the read.
					const [decoration] = model.deltaDecorations([], [{
						range: Range.fromPositions(model.getPositionAt(candidate.start), model.getPositionAt(candidate.start + candidate.name.length)),
						options: { description: 'chat-pending-context', stickiness: TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges },
					}]);
					const current = (): Range => {
						if (this.isDisposed || model.isDisposed() || signal.aborted) { throw canceled(); }
						const range = model.getDecorationRange(decoration!);
						if (!range || model.getValueInRange(range) !== candidate.name) { throw canceled(); }
						return range;
					};
					try {
						await host.acquire(async draftSignal => {
							current();
							const source = candidate.attachmentId ? host.getAttachments().find(attachment => attachment.id === candidate.attachmentId) : undefined;
							const resource = candidate.resource ? URI.parse(candidate.resource) : undefined;
							const editor = resource ? groups.groups.flatMap(group => group.inputs).find(editor => extUri.isEqual(editor.resource, resource)) : undefined;
							let attachment = source;
							if (!attachment && editor) {
								attachment = await resolver.resolveEditorAttachContext(editor, draftSignal);
							} else if (!attachment && resource) {
								attachment = await resolver.resolveResourceAttachContext(resource, candidate.directory ?? false, draftSignal);
							}
							const range = current();
							if (!attachment || draftSignal.aborted) { throw canceled(); }
							return [{ ...attachment, name: candidate.name, reference: { start: model.getOffsetAt(range.getStartPosition()), end: model.getOffsetAt(range.getEndPosition()) } }];
						}, AbortSignal.any([signal, lifetime.signal]));
					} finally {
						if (!model.isDisposed()) { model.deltaDecorations([decoration!], []); }
					}
				});
			},
		}));
	}
}

interface ContextCompletion {
	readonly match?: ReturnType<typeof getAttachedContextCompletionMatch>;
	readonly key: string;
	readonly name: string;
	readonly resource?: URI;
	readonly directory?: boolean;
	readonly attachmentId?: string;
}
