import { Lxicon } from '../../../../../../base/common/lxicons.js';
import { getNLSLanguage, localize } from '../../../../../../nls.js';
import { escapeNonWindowsPath } from '../../../../../../platform/terminal/common/terminalEnvironment.js';
import { isQuestionTool } from '../../../common/model/chatUserInput.js';
import type { IChatListItem, IChatToolGroup } from '../../../common/model/chatViewModel.js';
import type { IChatToolInvocation } from '../../../common/chatService/chatService.js';
import { isImageGenerationToolInvocation } from './toolInvocationParts/chatToolPartUtilities.js';

type ToolActivityState = 'pending' | 'waitingForApproval' | 'waitingForPermissions' | 'waitingForUserInput' | 'waitingForCapability' | 'running' | 'completed' | 'failed' | 'stopped';

/** Projects one call's current status from its execution evidence. */
export function getToolActivityPresentation(invocation: IChatToolInvocation): { readonly state: ToolActivityState; readonly label: string; readonly target?: string; } {
	const { call, result, stopped, output, waitingFor, executionStarted } = invocation;
	const imageGeneration = isImageGenerationToolInvocation(invocation);
	const activity = getActivityLabel(call);
	let state: ToolActivityState;
	let label: string;
	if (result) {
		state = result.isError ? 'failed' : 'completed';
		if (imageGeneration) {
			label = result.isError ? localize('chat.imageGeneration.failed', 'Image generation failed') : localize('chat.imageGeneration.completed', 'Generated image');
		} else {
			label = result.isError ? localize('chat.tool.failed', '{0} · Failed', activity) : localize('chat.tool.completed', '{0} · Completed', activity);
		}
	} else if (stopped) {
		state = 'stopped';
		label = imageGeneration ? localize('chat.imageGeneration.stopped', 'Image generation stopped') : localize('chat.tool.stopped', '{0} · No result', activity);
	} else if (invocation.streaming) {
		state = 'pending';
		label = localize('chat.tool.preparing', '{0} · Receiving arguments', activity);
	} else if (waitingFor) {
		switch (waitingFor) {
			case 'approval':
			case 'toolResultReview':
				state = 'waitingForApproval';
				label = waitingFor === 'toolResultReview'
					? localize('chat.resultReview.waiting', '{0} · Awaiting result review', activity)
					: localize('chat.tool.awaitingApproval', '{0} · Awaiting approval', activity);
				break;
			case 'permissions':
				state = 'waitingForPermissions';
				label = localize('chat.tool.awaitingPermissions', '{0} · Awaiting permissions', activity);
				break;
			case 'userInput':
				state = 'waitingForUserInput';
				label = localize('chat.tool.awaitingUserInput', '{0} · Awaiting your response', activity);
				break;
			case 'dynamicTool':
				state = 'waitingForCapability';
				label = localize('chat.tool.awaitingCapability', '{0} · Awaiting client tool', activity);
				break;
		}
	} else if (imageGeneration) {
		state = 'running';
		label = localize('chat.imageGeneration.placeholder', 'Generating image');
	} else if (executionStarted || output.length > 0) {
		state = 'running';
		label = localize('chat.tool.running', '{0} · Running', activity);
	} else {
		state = 'pending';
		label = localize('chat.tool.pending', '{0} · Awaiting result', activity);
	}
	let target = invocation.groupLabel?.target;
	if (invocation.groupLabel) {
		switch (state) {
			case 'pending': label = invocation.streaming ? localize('chat.tool.arguments', 'Preparing arguments') : localize('chat.tool.queued', 'Waiting to run'); break;
			case 'failed':
				// Commands already include the program. A bare path needs its operation too.
				if (call.binding?.activity?.type !== 'command') target = activity;
				label = localize('chat.tool.failedAction', 'Operation failed');
				break;
			case 'stopped': label = localize('chat.tool.stoppedAction', 'Stopped without a result'); break;
			case 'completed': case 'running': label = invocation.groupLabel.action; break;
		}
	}
	return { state, label, target };
}

/** Describes adjacent tool outcomes without reading their arguments or tool output. */
export function getToolGroupSummary(tools: readonly IChatToolInvocation[]): string {
	const states = new Map(tools.map(tool => [tool.call.toolCallId, getToolActivityPresentation(tool).state]));
	let completed = 0;
	let failed = 0;
	let stopped = 0;
	for (const state of states.values()) {
		if (state === 'completed') completed++;
		else if (state === 'failed') failed++;
		else if (state === 'stopped') stopped++;
	}
	const pending = states.size - completed - failed - stopped;
	const outcomes = [
		completed && localize('chat.tool.group.completed', '{0} completed', completed),
		failed && localize('chat.tool.group.failed', '{0} failed', failed),
		stopped && localize('chat.tool.group.stopped', '{0} stopped', stopped),
		pending && localize('chat.tool.group.pending', '{0} pending', pending),
	].filter((outcome): outcome is string => typeof outcome === 'string');
	return new Intl.ListFormat(getNLSLanguage()).format(outcomes);
}

function getActivityLabel(call: IChatToolInvocation['call']): string {
	if (isQuestionTool(call)) return localize('chat.tool.choice', 'Ask a question');
	const activity = call.binding?.activity;
	switch (activity?.type) {
		case 'read': return localize('chat.tool.activity.read', 'Read {0}', activity.target);
		case 'fileRead': return localize('chat.tool.activity.read', 'Read {0}', activity.path);
		case 'search': return localize('chat.tool.activity.search', 'Search {0}', activity.target);
		case 'fileSearch': return localize('chat.tool.activity.searchIn', 'Search {0} in {1}', activity.pattern, activity.path);
		case 'list': return localize('chat.tool.activity.list', 'List {0}', activity.target);
		case 'fileList': return localize('chat.tool.activity.listIn', 'List {0} in {1}', activity.pattern, activity.path);
		case 'edit': return localize('chat.tool.activity.edit', 'Edit {0}', activity.target);
		case 'fileEdit': return localize('chat.tool.activity.edit', 'Edit {0}', activity.path);
		case 'command': return localize('chat.tool.activity.command', 'Run {0}', [activity.program, ...activity.arguments.map(argument => JSON.stringify(argument))].join(' '));
		case 'run': return localize('chat.tool.activity.run', 'Run {0}', call.name);
		default: return call.name;
	}
}

export function activityIcon(tool: IChatToolInvocation) {
	switch (tool.call.binding?.activity?.type) {
		case 'read': case 'fileRead': return Lxicon.book;
		case 'search': case 'fileSearch': return Lxicon.search;
		case 'list': case 'fileList': return Lxicon.folder;
		case 'edit': case 'fileEdit': return Lxicon.edit;
		case 'command': return Lxicon.terminal;
		default: return Lxicon.plug;
	}
}

/** Only a complete, explicitly titled summary section can supply a heading. */
export function reasoningHeading(text: string): string | undefined {
	const matches = text.matchAll(/^(?:\*\*([^*\r\n]{1,96})\*\*|#{1,4} +([^\r\n]{1,96})(?=\r?\n))\s*$/gm);
	let heading: string | undefined;
	for (const match of matches) heading = (match[1] ?? match[2]).trim() || heading;
	return heading;
}

/** Project related work without modifying the stored transcript or hiding interactions. */
export function groupChatTools(
	items: readonly IChatListItem[],
	activity?: {
		readonly cardForTurn?: (turnId: string) => IChatToolGroup['card'];
		readonly title?: (calls: IChatToolGroup['calls'], latest: boolean) => string | undefined;
	},
): readonly IChatListItem[] {
	const grouped: IChatListItem[] = [];
	const creations = new Map<string, string>();
	let calls: IChatToolGroup['calls'][number][] = [];
	let thoughts: IChatListItem[] = [];
	let first: IChatListItem | undefined;
	let turnId: string | undefined;
	const flush = (latest = false) => {
		if (!first) return;
		if (!calls.length) {
			grouped.push(...thoughts);
		} else {
			const turn = calls[0].call.turnId;
			const card = !creations.has(turn) && calls.some(tool => tool.call.name === 'create_artifact' && tool.result && !tool.result.isError && isArtifactTool(tool))
				? activity?.cardForTurn?.(turn) : undefined;
			if (card) creations.set(turn, card.resource);
			const reasoning = thoughts.length ? {
				...thoughts[0], id: first.id, reasoningTurnId: undefined, text: thoughts.map(item => item.text).join('\n\n'), transient: thoughts.some(item => item.transient),
			} : undefined;
			// A preference is evidence of a choice, never completion of the requested action.
			const title = calls.length === 1 && isQuestionTool(calls[0].call) ? undefined : activity?.title?.(calls, latest);
			const failed = calls.some(tool => tool.result?.isError);
			const interrupted = calls.some(tool => tool.stopped && !tool.result);
			const text = title
				? failed || interrupted ? [title, getToolGroupSummary(calls)].join(' · ') : title
				: calls.length === 1 ? getToolActivityPresentation(calls[0]).label : summarizeCalls(calls);
			grouped.push({
				id: first.id, type: 'toolCall', text, fileReferenceDirectory: first.fileReferenceDirectory,
				sideChatTurnId: reasoning?.sideChatTurnId, toolGroup: { calls, card, reasoning, activity: !!activity },
				transient: !!reasoning?.transient || calls.some(call => !call.result && !call.stopped), isError: failed,
			});
		}
		first = undefined;
		turnId = undefined;
		calls = [];
		thoughts = [];
	};
	for (const item of items) {
		if (activity && item.type === 'reasoning' && item.reasoningTurnId) {
			if (turnId && turnId !== item.reasoningTurnId) flush();
			turnId = item.reasoningTurnId;
			first ??= item;
			thoughts.push(item);
			continue;
		}
		const tool = item.toolInvocation;
		if (!tool || tool.waitingFor || tool.subagentActivity || isImageGenerationToolInvocation(tool)
			|| tool.result?.content?.some(part => part.type !== 'text')) {
			flush();
			const resource = item.feedbackSource && creations.get(item.feedbackSource.turnId);
			grouped.push(resource ? { ...item, createdArtifactResource: resource } : item);
			continue;
		}
		if (turnId && turnId !== tool.call.turnId) flush();
		turnId = tool.call.turnId;
		first ??= item;
		if (!calls.length && item.fileReferenceDirectory) first = { ...first, fileReferenceDirectory: item.fileReferenceDirectory };
		calls.push({ ...tool, attachmentSource: item.attachmentSource, groupLabel: groupLabel(tool) });
	}
	flush(true);
	return grouped;
}

function summarizeCalls(calls: IChatToolGroup['calls']): string {
	const language = getNLSLanguage();
	// Do not infer a parallel batch's state from the last call alone.
	const active = [...calls].reverse().find(tool => !tool.result && !tool.stopped);
	if (active && !calls.some(tool => tool.result?.isError || tool.stopped && !tool.result)) return getToolActivityPresentation(active).label;
	if (calls.every(tool => tool.result && !tool.result.isError && isArtifactTool(tool))) {
		const names = new Set(calls.map(tool => tool.call.name));
		if ((names.has('read_bound_artifact') || names.has('read_bound_data')) && [...names].some(name => name.startsWith('edit_bound_')) && !names.has('create_artifact')) {
			return localize('chat.tool.readAndEdited', 'Read and updated an artifact');
		}
		if (names.has('create_artifact')) return localize('chat.tool.created', 'Created an artifact');
	}
	const buckets = new Map<string, { label: string; targets: Set<string>; }>();
	for (const tool of calls) {
		const { state, label } = getToolActivityPresentation(tool);
		const activity = tool.call.binding?.activity;
		const kind = state !== 'completed' ? state : isArtifactTool(tool) ? tool.call.name : activity?.type ?? 'run';
		let bucket = buckets.get(kind);
		if (!bucket) buckets.set(kind, bucket = { label, targets: new Set() });
		// Count unique resources for file operations and actual invocations for commands.
		const target = state === 'completed' && (activity?.type === 'fileRead' || activity?.type === 'fileEdit') ? activity.path : tool.call.toolCallId;
		bucket.targets.add(target);
	}
	const phrases = [...buckets].map(([kind, { label, targets }], index) => {
		const count = targets.size;
		if (count > 1) {
			switch (kind) {
				case 'fileRead': label = localize('chat.tool.readFiles', 'Read {0} files', count); break;
				case 'fileEdit': label = localize('chat.tool.editedFiles', 'Edited {0} files', count); break;
				case 'command': label = localize('chat.tool.ranCommands', 'Ran {0} commands', count); break;
				case 'run': label = localize('chat.tool.usedTools', 'Used {0} tools', count); break;
				default: label = localize('chat.tool.repeated', '{0} × {1}', label, count);
			}
		}
		return index && language.startsWith('en') ? label.charAt(0).toLowerCase() + label.slice(1) : label;
	});
	if (phrases.length > 3) {
		// Never drop an unsuccessful outcome to fit a compact header.
		if (calls.some(call => !call.result || call.result.isError)) return getToolGroupSummary(calls);
		const remaining = [...buckets.values()].slice(2).reduce((n, bucket) => n + bucket.targets.size, 0);
		phrases.splice(2, phrases.length, localize('chat.tool.moreSteps', '{0} more steps', remaining));
	}
	return new Intl.ListFormat(language).format(phrases);
}

export function isArtifactTool({ call }: IChatToolInvocation): boolean {
	return ['create_artifact', 'search_artifact_assets', 'draft_design_system', 'list_design_systems', 'read_bound_artifact', 'edit_bound_document', 'edit_bound_sheet', 'read_bound_data', 'edit_bound_data', 'edit_bound_canvas'].includes(call.name)
		&& !!call.binding?.sourceChain.some(source => source.type === 'product' && source.component === 'ash-app-tools');
}

function groupLabel(tool: IChatToolInvocation): NonNullable<IChatToolInvocation['groupLabel']> {
	const { call, result } = tool;
	const done = !!result && !result.isError;
	const activity = call.binding?.activity;
	if (isQuestionTool(call)) {
		if (done && call.name === 'request_user_input_async') return { action: localize('chat.tool.askedAsync', 'Asked an optional question') };
		if (done && result.text.length <= 32768) {
			try {
				const choice = JSON.parse(result.text);
				if (choice?.cancelled === true) return { action: localize('chat.tool.choiceCancelled', 'Question cancelled') };
				if (typeof choice?.answer === 'string') {
					if (JSON.parse(call.argumentsJson)?.options?.length === 0) return { action: localize('chat.tool.questionAnswered', 'Question answered') };
					return { action: localize('chat.tool.choiceAnswer', 'Selected {0}', choice.answer) };
				}
			} catch { /* Older results may be truncated. */ }
		}
		return { action: getActivityLabel(call) };
	}
	if (isArtifactTool(tool)) {
		let title: string | undefined;
		if (done && result.text.length <= 512 * 1024) {
			try {
				const value: unknown = JSON.parse(result.text);
				if (call.name === 'draft_design_system' && value && typeof value === 'object' && 'status' in value) {
					if (value.status === 'declined') return { action: localize('chat.tool.declinedSystem', 'Design system declined') };
					if (value.status === 'saved' && 'name' in value && typeof value.name === 'string') {
						return { action: localize('chat.tool.savedSystem', 'Saved a design system'), target: value.name };
					}
				}
				if (value && typeof value === 'object' && 'title' in value && typeof value.title === 'string') title = value.title;
			} catch { /* A truncated result still has a reliable action. */ }
		}
		switch (call.name) {
			case 'create_artifact': return { action: done ? localize('chat.tool.created', 'Created an artifact') : localize('chat.tool.creating', 'Creating an artifact'), target: title };
			case 'search_artifact_assets': return { action: done ? localize('chat.tool.searchedAssets', 'Searched assets') : localize('chat.tool.searchingAssets', 'Searching assets') };
			case 'list_design_systems': return { action: done ? localize('chat.tool.readSystems', 'Read design systems') : localize('chat.tool.readingSystems', 'Reading design systems') };
			case 'draft_design_system': return { action: done ? localize('chat.tool.proposedSystem', 'Proposed a design system') : localize('chat.tool.proposingSystem', 'Proposing a design system') };
			case 'read_bound_data':
			case 'read_bound_artifact': return { action: done ? localize('chat.tool.readArtifact', 'Read an artifact') : localize('chat.tool.readingArtifact', 'Reading an artifact'), target: title };
			case 'edit_bound_document':
			case 'edit_bound_data':
			case 'edit_bound_sheet':
			case 'edit_bound_canvas': return { action: done ? localize('chat.tool.editedArtifact', 'Updated an artifact') : localize('chat.tool.editingArtifact', 'Updating an artifact'), target: title };
		}
	}
	switch (activity?.type) {
		case 'command': return {
			action: done ? localize('chat.tool.ranCommand', 'Ran a command') : localize('chat.tool.runningCommand', 'Running a command'),
			target: [activity.program, ...activity.arguments].map(value => /^[\w@%+.,:/=-]+$/u.test(value) ? value : escapeNonWindowsPath(value)).join(' '),
		};
		case 'fileRead': return { action: done ? localize('chat.tool.readFile', 'Read a file') : localize('chat.tool.readingFile', 'Reading a file'), target: activity.path };
		case 'fileEdit': return { action: done ? localize('chat.tool.editedFile', 'Edited a file') : localize('chat.tool.editingFile', 'Editing a file'), target: activity.path };
		case 'search': case 'fileSearch':
			return { action: done ? localize('chat.tool.searched', 'Searched') : localize('chat.tool.searching', 'Searching'), target: 'target' in activity ? activity.target : activity.pattern };
		case 'list': case 'fileList':
			return { action: done ? localize('chat.tool.listed', 'Listed files') : localize('chat.tool.listing', 'Listing files'), target: 'target' in activity ? activity.target : activity.path };
		case 'read': case 'edit':
			return { action: activity.type === 'read' ? localize('chat.tool.readTarget', 'Read') : localize('chat.tool.editTarget', 'Edit'), target: activity.target };
		default: return { action: done ? localize('chat.tool.usedTool', 'Used a tool') : localize('chat.tool.usingTool', 'Using a tool'), target: call.name };
	}
}
