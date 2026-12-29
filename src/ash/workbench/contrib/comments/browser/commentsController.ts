import { renderMarkdown } from '../../../../base/browser/markdownRenderer.js';
import { getWindow, h } from '../../../../base/browser/dom.js';
import { createObjectUrl } from '../../../../base/browser/fileAccess.js';
import { getMediaMime } from '../../../../base/common/mime.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { Disposable, DisposableMap, DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import type { URI } from '../../../../base/common/uri.js';
import { commentMaxLength } from '../../../../platform/comments/common/comments.js';
import type { ICodeEditor } from '../../../../editor/browser/editorBrowser.js';
import { ICodeEditorService } from '../../../../editor/browser/services/codeEditorService.js';
import { EditorOption } from '../../../../editor/common/config/editorOptions.js';
import { Range } from '../../../../editor/common/core/range.js';
import { TrackedRangeStickiness } from '../../../../editor/common/model.js';
import { localize } from '../../../../nls.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { bindCommentMenus, commentFormActions } from './commentMenus.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { defaultButtonStyles, defaultInputBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { ICommentService, localOwner, threadKey, type CommentMessage, type WorkspaceComment } from '../common/commentService.js';
import { commentWidget, type ICommentThreadEditorWidgetOptions } from './commentThreadEditorWidget.js';
import { DiffCommentThreadWidget } from './diffCommentThreadWidget.js';
import { commentTime } from './timestamp.js';

export class CommentsController extends Disposable {
	private readonly attached = this._register(new DisposableMap<ICodeEditor, DisposableStore>());
	private readonly documents = new Map<ICodeEditor, DocumentComments>();

	constructor(
		private readonly setting: string | undefined,
		@ICodeEditorService private readonly editors: ICodeEditorService,
		@IEditorService private readonly workbench: IEditorService,
		@ICommentService comments: ICommentService,
		@IInstantiationService private readonly services: IInstantiationService,
		@INotificationService notifications: INotificationService,
	) {
		super();
		this._register(editors.onCodeEditorAdd(editor => this.attach(editor)));
		this._register(editors.onCodeEditorRemove(editor => this.attached.deleteAndDispose(editor)));
		for (const editor of editors.listCodeEditors()) this.attach(editor);
		this._register(comments.onDidRequestReveal(({ thread, focus }) => {
			void this.reveal(thread, focus).catch(error => notifications.error(error));
		}));
	}

	private attach(editor: ICodeEditor): void {
		if (editor.isSimpleWidget || editor.getOption(EditorOption.inDiffEditor) || this.attached.has(editor)) return;
		const lifetime = new DisposableStore();
		this.attached.set(editor, lifetime);
		const configuration = this.services.get(IConfigurationService);
		const current = lifetime.add(new MutableDisposable<DocumentComments>());
		const update = () => {
			current.clear();
			this.documents.delete(editor);
			const resource = editor.getModel()?.uri;
			if (this.setting && !configuration.getValue(this.setting)) return;
			if (!resource || commentWidget(editor) || !['file', 'untitled', 'vscode-remote', 'ash-remote'].includes(resource.scheme)) return;
			current.value = this.services.createInstance(DocumentComments, editor, resource);
			this.documents.set(editor, current.value);
		};
		lifetime.add(editor.onDidChangeModel(update));
		if (this.setting) lifetime.add(configuration.onDidChangeConfiguration(event => {
			if (this.setting && event.affectsConfiguration(this.setting)) update();
		}));
		lifetime.add(toDisposable(() => this.documents.delete(editor)));
		update();
	}

	private async reveal(thread: WorkspaceComment, focus: boolean): Promise<void> {
		const config = this.services.get(IConfigurationService);
		if (!thread.reveal && this.setting && !config.getValue(this.setting)) await config.updateValue(this.setting, true);
		if (config.getValue('comments.visible') === false) await config.updateValue('comments.visible', true);
		if (thread.reveal) {
			await thread.reveal(focus);
		} else if (this.editors.getActiveCodeEditor()?.getModel()?.uri.toString() !== thread.resource.toString()) {
			// The discussion takes focus after reveal. Avoid scheduling a second editor focus.
			await this.workbench.openEditor({ resource: thread.resource }, { preserveFocus: true, selection: thread.range && Range.lift(thread.range) });
		}
		const editor = this.editors.getActiveCodeEditor();
		if (!editor || editor.getModel()?.uri.toString() !== thread.resource.toString()) return;
		const document = this.documents.get(editor);
		if (document) document.reveal(thread, focus);
		else commentWidget(editor)?.show(thread.range?.endLineNumber ?? 1, focus);
	}
}

export class DocumentComments extends Disposable {
	private threads: WorkspaceComment[] = [];
	private readonly fileComments = new Set<string>();
	private readonly ranges = new Map<string, Range[]>();
	private readonly pending = new Map<number, Range>();
	private readonly selected = new Map<number, string>();
	private readonly widget: DiffCommentThreadWidget;
	private readonly decorations;
	private readonly lookup = this._register(new MutableDisposable());
	private revision = '';
	private currentThread?: string;
	private moved = false;

	constructor(
		private readonly editor: ICodeEditor,
		private readonly resource: URI,
		@ICommentService private readonly comments: ICommentService,
		@IConfigurationService private readonly config: IConfigurationService,
		@INotificationService private readonly notifications: INotificationService,
		@IDialogService private readonly dialogs: IDialogService,
		@IInstantiationService private readonly services: IInstantiationService,
	) {
		super();
		this.decorations = editor.createDecorationsCollection();
		const margin = editor.getOption(EditorOption.glyphMargin);
		if (!margin) editor.updateOptions({ glyphMargin: true });
		this._register(toDisposable(() => {
			this.decorations.clear();
			if (!margin) editor.updateOptions({ glyphMargin: false });
		}));
		const options: ICommentThreadEditorWidgetOptions = {
			multiple: true,
			canAdd: () => true,
			ranges: () => [...this.ranges.values()].flat(),
			resolved: line => this.at(line).every(thread => thread.resolved),
			hasDraft: line => this.hasDraft(line),
			onClose: line => { this.selected.delete(line); },
			onOpen: line => { this.currentThread = this.selected.get(line); },
			onNavigate: delta => this.navigate(delta),
			render: (line, body, lifetime) => this.render(line, body, lifetime),
		};
		this.widget = this._register(services.createInstance(DiffCommentThreadWidget, editor, options, undefined));
		this.widget.openRange = (start, end, _initial, focus) => {
			const selection = editor.getSelection();
			const range = selection && selection.startLineNumber === start && selection.endLineNumber === end
				? Range.lift(selection) : new Range(start, selection?.startColumn ?? 1, end, editor.getModel()!.getLineMaxColumn(end));
			this.widget.closeLine(end);
			this.pending.set(end, range);
			return this.widget.show(end, focus);
		};
		this._register(comments.onDidChange(owner => {
			if (this.moved) return;
			this.refresh();
			if (owner !== localOwner && (this.ranges.has(owner) || comments.controllers.some(([key, value]) => key === owner && value.ranges))) this.loadRanges();
		}));
		this._register(config.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration('comments.visible') || event.affectsConfiguration('comments.useRelativeTime')) this.refresh(true);
		}));
		this._register(editor.onDidChangeModelContent(() => {
			const model = editor.getModel();
			if (model) this.ranges.set(localOwner, [model.getFullModelRange()]);
			if (!this.threads.length) return;
			const changes = this.threads.map((thread, index) => ({ thread, range: this.decorations.getRange(index) }));
			this.moved = true;
			try {
				for (const { thread, range } of changes) {
					if (range && thread.range && !Range.equalsRange(range, thread.range)) thread.controller.move?.(thread, range);
				}
			} finally { this.moved = false; }
			this.refresh();
		}));
		this.refresh(true);
		this.loadRanges();
	}

	private loadRanges(): void {
		const token = new AbortController();
		this.lookup.value = toDisposable(() => token.abort());
		this.ranges.clear();
		this.fileComments.clear();
		const model = this.editor.getModel()!;
		this.ranges.set(localOwner, [model.getFullModelRange()]);
		for (const [owner, controller] of this.comments.controllers) {
			if (!controller.ranges) continue;
			void controller.ranges(this.resource, token.signal).then(({ ranges, fileComments }) => {
				if (token.signal.aborted) return;
				if (fileComments) this.fileComments.add(owner);
				this.ranges.set(owner, ranges.map(range => model.validateRange(range)));
				this.refresh(true);
			}).catch(error => { if (!token.signal.aborted) this.notifications.error(error); });
		}
	}

	private at(line: number): WorkspaceComment[] { return this.threads.filter(thread => (thread.range?.endLineNumber ?? 1) === line); }

	private refresh(force = false): void {
		const threads = this.comments.getDocumentComments(this.resource).filter(thread => !thread.reveal)
			.sort((a, b) => (a.range?.endLineNumber ?? 1) - (b.range?.endLineNumber ?? 1));
		const revision = JSON.stringify(threads);
		if (!force && revision === this.revision) return;
		this.revision = revision;
		const old = this.threads;
		const previousThreads = new Map(old.map(thread => [threadKey(thread), thread]));
		this.threads = threads;
		const lines = new Set(threads.map(thread => thread.range?.endLineNumber ?? 1));
		this.decorations.set(threads.map(thread => ({
			range: thread.range ?? new Range(1, 1, 1, 1),
			options: {
				description: 'comment-thread-range', stickiness: TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
				className: this.config.getValue('comments.visible') === false ? undefined : thread.resolved ? 'ash-comment-range-resolved' : 'ash-comment-range',
			},
		})));
		this.widget.update(lines);
		for (const previous of old) {
			const line = previous.range?.endLineNumber ?? 1;
			if (!lines.has(line) && !this.hasDraft(line)) this.widget.closeLine(line);
		}
		for (const thread of threads) {
			const line = thread.range?.endLineNumber ?? 1;
			const previous = previousThreads.get(threadKey(thread));
			if (thread.expanded && !previous?.expanded) this.widget.show(line, false, true);
			if (thread.expanded === false && previous?.expanded || thread.resolved && previous && !previous.resolved &&
				this.at(line).every(t => t.resolved) && this.config.getValue('comments.collapseOnResolve') !== false && !this.hasDraft(line)) this.widget.closeLine(line);
		}
	}

	private navigate(delta: number): void {
		if (!this.threads.length) return;
		const index = this.threads.findIndex(thread => threadKey(thread) === this.currentThread);
		const line = this.editor.getPosition()?.lineNumber ?? 1;
		const next = index < 0 ? (delta < 0 ? this.threads.filter(t => (t.range?.endLineNumber ?? 1) < line).at(-1) ?? this.threads.at(-1)
			: this.threads.find(t => (t.range?.endLineNumber ?? 1) > line) ?? this.threads[0]) : this.threads[(index + delta + this.threads.length) % this.threads.length];
		if (next) this.reveal(next, false);
	}

	reveal(thread: WorkspaceComment, focus: boolean): void {
		const line = thread.range?.endLineNumber ?? 1;
		this.currentThread = threadKey(thread);
		this.selected.set(line, this.currentThread);
		if (thread.range) this.editor.setSelection(Range.lift(thread.range));
		// The zone may not be visible until the next editor layout. Let the widget retry the exact target.
		this.widget.show(line, body => {
			const panel = Array.from(body.querySelectorAll<HTMLElement>('[data-discussion]')).find(item => item.dataset.discussion === this.currentThread);
			return focus ? panel?.querySelector<HTMLTextAreaElement>(':scope > .ash-comment-form textarea') ?? panel : panel;
		});
	}

	private newKey(line: number): string {
		const range = this.pending.get(line);
		return JSON.stringify([this.resource.toString(), range?.startLineNumber ?? line, range?.startColumn ?? 1, line, range?.endColumn ?? 1]);
	}

	private hasDraft(line: number): boolean {
		return !!this.comments.draft(this.newKey(line)) || this.at(line).some(thread => {
			const key = threadKey(thread);
			return !!this.comments.draft(key) || thread.messages.some(message => message.editing && this.comments.draft(JSON.stringify([key, message.id])));
		});
	}

	private render(line: number, body: HTMLElement, lifetime: DisposableStore): HTMLElement | undefined {
		const document = body.ownerDocument;
		const addIcon = (container: HTMLElement, icon: URI | undefined) => {
			if (!icon) return;
			const image = h(document, 'img', { className: 'ash-comment-icon', properties: { alt: '' } });
			image.onload = () => { if (!lifetime.isDisposed) container.prepend(image); };
			if (icon.scheme === 'data') {
				image.src = icon.toString(true);
				return;
			}
			const type = getMediaMime(icon.path);
			if (!type?.startsWith('image/')) return;
			void this.services.getOptional(IFileService)?.readFileBytes(icon, { size: 1048576 }).then(({ bytes }) => {
				if (lifetime.isDisposed) return;
				const resource = createObjectUrl(getWindow(container), new Blob([Uint8Array.from(bytes).buffer], { type }));
				lifetime.add(resource.registration);
				image.src = resource.url.toString();
			}).catch(() => { /* Keep the text label if the icon resource is unavailable. */ });
		};
		const button = (container: HTMLElement, label: string, run: () => unknown) => {
			const action = lifetime.add(new Button(container, {
				...defaultButtonStyles, label, size: 'small', presentation: 'secondary',
				onClick: async () => {
					if (!action.enabled) return;
					action.enabled = false;
					try { await run(); }
					catch (error) { this.notifications.error(error instanceof Error ? error : String(error)); }
					finally { if (!lifetime.isDisposed) action.enabled = true; }
				},
			}));
			return action;
		};
		const form = (container: HTMLElement, thread?: WorkspaceComment, message?: CommentMessage) => {
			const key = thread ? (message ? JSON.stringify([threadKey(thread), message.id]) : threadKey(thread)) : this.newKey(line);
			const range = thread ? thread.range : this.pending.get(line) ?? new Range(line, 1, line, 1);
			const group = h(document, 'div', { className: 'ash-comment-form' });
			container.append(group);
			if (thread?.replyAuthor && !message) {
				const author = h(document, 'small', thread.replyAuthor);
				addIcon(author, thread.replyIcon);
				group.append(author);
			}
			const label = message ? localize('comments.editComment', 'Edit comment') : thread ? localize('comments.reply', 'Reply') : localize('comments.add', 'Add comment');
			const input = lifetime.add(new InputBox(group, { flexibleHeight: true, multiline: { sizing: 'auto' }, inputBoxStyles: defaultInputBoxStyles, ariaLabel: label, placeholder: thread?.controller.placeHolder ?? thread?.controller.prompt }));
			input.inputElement.maxLength = commentMaxLength;
			input.inputElement.dataset.commentKey = key;
			input.value = this.comments.draft(key) || message?.body || '';
			const choices = thread ? [{ owner: thread.owner, controller: thread.controller, range }] : this.comments.controllers.flatMap(([owner, controller]) => {
				if (!controller.submit && !controller.extensionId) return [];
				const choices = [];
				if (range && (owner === localOwner || this.ranges.get(owner)?.some(r => r.containsRange(range)))) choices.push({ owner, controller, range });
				if (this.fileComments.has(owner)) choices.push({ owner, controller, range: undefined });
				return choices;
			});
			const actions = choices.flatMap(({ owner, controller, range }) => {
				const commands = commentFormActions(this.services, lifetime, input.inputElement, controller, this.resource, range, () => input.value, thread, message);
				const title = !range && !thread ? localize('comments.filePost', 'Comment on file with {0}', controller.label)
					: choices.length > 1 ? localize('comments.postTo', 'Add to {0}', controller.label) : label;
				const submissions = commands.length ? commands : !message && controller.submit ? [undefined] : [];
				return submissions.map(command => {
					const submit = button(group, command ? !range && !thread ? localize('comments.filePost', 'Comment on file with {0}', command.label) : command.label : title, async () => {
						const value = input.value;
						if (!value.trim()) return;
						if (command) await command.run();
						else await controller.submit!(this.resource, range, value.trim(), thread);
						if (this.comments.draft(key) === value || message && !this.comments.draft(key)) {
							this.comments.saveDraft(key, '');
							if (!thread) this.pending.delete(line);
							if (this.isDisposed) return;
							this.refresh(true);
							if (!thread && !range && line !== 1) {
								this.widget.closeLine(line);
								this.widget.show(1);
							} else this.widget.show(line);
						}
					});
					submit.element.dataset.commentSubmit = owner;
					return { submit, command };
				});
			});
			if (!actions.length) {
				group.remove();
				return undefined;
			}
			const update = () => { for (const { submit, command } of actions) submit.enabled = command?.enabled !== false && !!input.value.trim(); };
			update();
			lifetime.add(input.onDidChange(value => { this.comments.saveDraft(key, value); update(); }));
			return input.inputElement;
		};

		let composer: HTMLElement | undefined;
		for (const thread of this.at(line)) {
			const controller = thread.controller;
			const section = h(document, 'article', { className: 'ash-comment-discussion', properties: { tabIndex: -1 } });
			section.dataset.discussion = threadKey(thread);
			body.append(section);
			section.append(h(document, 'strong', thread.label ?? controller.label));
			for (const message of thread.messages) {
				const item = h(document, 'div', { className: 'ash-comment-message' });
				const metadata = [message.authorName, message.label, message.createdAt !== undefined ? commentTime(message.createdAt, this.config) : undefined].filter(Boolean);
				if (metadata.length) {
					const author = h(document, 'small', metadata.join(' · '));
					addIcon(author, message.authorIcon);
					item.append(author);
				}
				section.append(item);
				if (message.editing) {
					const edit = form(item, thread, message);
					if (edit) {
						composer = edit;
						continue;
					}
				}
				if (message.markdown) {
					const markdown = lifetime.add(renderMarkdown({ value: message.body }, {
						ownerDocument: document, sanitizerConfig: { remoteImageIsAllowed: () => false },
					}));
					item.append(markdown.element);
				} else item.append(h(document, 'p', message.body));
				bindCommentMenus(this.services, lifetime, item, thread, message, action => {
					button(item, action.label, () => action.run()).enabled = action.enabled;
				});
				if (controller.edit) button(item, localize('comments.edit', 'Edit'), async () => {
					const result = await this.dialogs.input({ message: localize('comments.editComment', 'Edit comment'), inputs: [{ value: message.body }] });
					const text = result.values?.[0]?.trim();
					if (result.confirmed && text && text.length <= commentMaxLength) await controller.edit?.(thread, message, text);
				});
				if (controller.remove) button(item, localize('comments.delete', 'Delete'), async () => {
					if ((await this.dialogs.confirm({ message: localize('comments.deleteConfirm', 'Delete this comment?'), detail: message.body })).confirmed) await controller.remove?.(thread, message);
				});
				for (const reaction of message.reactions ?? []) {
					const action = button(item, reaction.label + (reaction.count ? ' ' + reaction.count : ''), () => controller.react?.(thread, message, reaction));
					addIcon(action.element, reaction.icon);
					action.enabled = !!controller.react;
					action.element.setAttribute('aria-pressed', String(reaction.authorHasReacted));
				}
			}
			bindCommentMenus(this.services, lifetime, section, thread, 'thread', action => {
				button(section, action.label, () => action.run()).enabled = action.enabled;
			});
			if (controller.resolve) button(section, thread.resolved ? localize('comments.reopen', 'Reopen') : localize('comments.resolve', 'Resolve'), () => controller.resolve?.(thread, !thread.resolved));
			if ((controller.submit || controller.extensionId) && thread.canReply !== false) {
				const reply = form(section, thread);
				if (!composer || this.selected.get(line) === threadKey(thread)) composer = reply;
			}
		}
		if (this.pending.has(line) || !this.at(line).length || this.comments.draft(this.newKey(line))) composer = form(body);
		else button(body, localize('comments.newThread', 'Start new discussion'), () => {
			this.pending.set(line, new Range(line, 1, line, 1));
			this.refresh(true);
			this.widget.show(line, true);
		});
		return composer;
	}
}
