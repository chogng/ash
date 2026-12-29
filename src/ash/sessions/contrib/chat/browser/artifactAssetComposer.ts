import { h } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { EditorOption } from '../../../../editor/common/config/editorOptions.js';
import { CompletionItemKind, createCompletionRequest } from '../../../../editor/common/languages.js';
import { ILanguageFeaturesService } from '../../../../editor/common/services/languageFeatures.js';
import { localize, onDidChangeLanguage } from '../../../../nls.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import type { ChatInputPart } from '../../../../workbench/contrib/chat/browser/widget/input/chatInputPart.js';
import { CHAT_INPUT_LANGUAGE_ID } from '../../../../workbench/contrib/chat/browser/widget/input/editor/chatInputCompletions.js';
import { computeCompletionRanges, getCompletionRangeWord } from '../../../../workbench/contrib/chat/browser/widget/input/editor/chatInputCompletionUtils.js';
import { IOnboardingScenarioService } from '../../../../workbench/contrib/onboarding/common/onboardingScenarioService.js';
import { getActiveArtifactBinding, onDidChangeDraftArtifactBindings } from '../../../../workbench/contrib/sessions/common/artifactSessionBinding.js';
import { artifactAssetId } from '../../../../workbench/services/chat/common/chatContextService.js';
import { assetDocumentId, IAssetLibraryService, artifactAssetSnapshot, type AssetCollection } from '../../assets/browser/assetLibraryService.js';
import { artifactAssetReferences, hasUnboundAssetMention, mentionedArtifactAssets, type ArtifactAssetReference } from '../../assets/browser/assetReferences.js';
import type { AshChatModel } from './ashChatModel.js';
import './media/artifactAssetComposer.css';

const assetMentionGuide = 'sessions.assets.mention';

export class ArtifactAssetComposer extends Disposable {
	constructor(
		input: ChatInputPart,
		model: AshChatModel,
		@ILanguageFeaturesService languages: ILanguageFeaturesService,
		@IStorageService storage: IStorageService,
		@INotificationService notifications: INotificationService,
		@IAssetLibraryService library: IAssetLibraryService,
		@IOnboardingScenarioService onboarding: IOnboardingScenarioService,
	) {
		super();
		const editor = input.inputEditor;
		const text = editor?.getModel();
		if (!editor || !text) return;
		const doc = input.composerForm.ownerDocument;
		const row = h(doc, 'div', { className: 'ash-artifact-asset-reference' });
		const status = h(doc, 'span', { attributes: { role: 'status' } });
		const actions = this._register(new DisposableStore());
		let target: string | undefined;
		let references: ArtifactAssetReference[] = [];
		let pinned: AssetCollection | undefined;
		let generation = 0;
		let rendered = '';
		// The editor hides the placeholder while typing. Only recheck eligibility when its inputs change.
		const updateHint = () => {
			const showHint = target !== undefined && !pinned && !editor.getOption(EditorOption.readOnly)
				&& references.some(item => item.count > 0) && onboarding.shouldShowNudge(assetMentionGuide);
			input.setOnboardingPlaceholder(showHint ? localize('sessions.assets.mentionHint', 'Write a message or type @…') : undefined);
		};
		const render = () => {
			const ids = input.inlineReferences.variables.map(artifactAssetId).filter(id => id !== undefined);
			const { selected, missing: unresolved } = mentionedArtifactAssets(ids, references);
			const missing = unresolved || hasUnboundAssetMention(text.getValue(), ids);
			const documentId = target;
			const pin = pinned;
			const label = missing ? localize('sessions.assets.missingMention', 'Asset unavailable · select again with @')
				: selected.length ? localize('sessions.assets.mentioned', 'This message · {0}', selected.map(item => item.label).join(', '))
					: pin ? localize('sessions.assets.pinLabel', 'Default for this chat · {0}', pin.name) : '';
			const collection = selected.length === 1 && selected[0].kind === 'collection' ? selected[0] : undefined;
			const key = JSON.stringify([documentId, label, pin?.id, collection?.id]);
			if (rendered === key) return;
			rendered = key;
			actions.clear();
			if (target === undefined || !label) { row.remove(); return; }
			status.textContent = label;
			row.replaceChildren(status);
			const choice = collection ?? (!selected.length ? pin : undefined);
			if (documentId && !missing && choice) {
				const unpin = choice.id === pin?.id;
				const label = unpin ? localize('sessions.assets.unpinArtifact', 'Unpin from this artifact') : localize('sessions.assets.pinArtifact', 'Pin to this artifact and use by default in chat');
				actions.add(new Button(row, {
					...defaultButtonStyles, presentation: 'quiet', iconOnly: true, icon: unpin ? Lxicon.unpin : Lxicon.pin, label, title: label,
					onClick: async () => {
						input.focus();
						try { await library.pinCollection(documentId, unpin ? undefined : choice.id); }
						catch (error) { notifications.error(String(error)); }
					},
				}));
			}
			input.composerForm.prepend(row);
		};
		const refresh = async (force = false) => {
			const artifact = model.toolScope?.artifact;
			let next: string | undefined;
			if (artifact && artifact.type !== 'external') {
				if (artifact.type === 'create') next = '';
				else if (artifact.origin === 'chat' && model.sessionId && model.threadId) {
					const binding = getActiveArtifactBinding(storage, model.sessionId, model.threadId);
					if (binding?.bindingId === artifact.bindingId && binding.kind === artifact.kind) next = assetDocumentId(binding.resource);
				}
			}
			if (next === target && !force) return;
			const current = ++generation;
			if (next !== target) {
				target = next;
				references = [];
				pinned = undefined;
				updateHint();
				render();
			}
			if (next === undefined) return;
			const snapshot = await library.snapshot().then(artifactAssetSnapshot).catch(() => undefined);
			if (this.isDisposed || current !== generation) return;
			references = snapshot ? artifactAssetReferences(snapshot) : [];
			pinned = snapshot?.collections.find(item => item.id === snapshot.pins.get(next));
			updateHint();
			render();
		};
		this._register(model.onDidChange(() => void refresh()));
		this._register(model.onDidChangeComposer(() => void refresh()));
		this._register(storage.onDidChangeValue(event => { if (event.key.startsWith('sessions.artifacts.')) void refresh(); }));
		this._register(onDidChangeDraftArtifactBindings(() => void refresh()));
		this._register(library.onDidChange(() => { if (target !== undefined) void refresh(true); }));
		this._register(onboarding.onDidChangeNudges(updateHint));
		this._register(onDidChangeLanguage(() => { updateHint(); render(); }));
		this._register(editor.onDidChangeConfiguration(event => {
			if (event.hasChanged(EditorOption.readOnly)) updateHint();
		}));
		this._register(toDisposable(() => {
			input.setOnboardingPlaceholder(undefined);
			row.remove();
		}));
		this._register(text.onDidChangeContent(() => { if (target !== undefined) render(); }));
		this._register(input.inlineReferences.onDidChangeReferences(() => { if (target !== undefined) render(); }));
		void refresh();

		this._register(languages.completionProvider.register({
			id: 'ash.chat.artifactAssets.' + generateUuid(), languageIds: [CHAT_INPUT_LANGUAGE_ID], triggerCharacters: ['@'],
			provideCompletionItems: (document, position, context, cancellation) => {
				if (target === undefined || cancellation.isCancellationRequested || text.isDisposed() || editor.getOption(EditorOption.readOnly)) return undefined;
				const request = createCompletionRequest(document, position, context);
				if (request.resource?.toString() !== text.uri.toString() || request.snapshot.version !== text.getVersionId()) return undefined;
				const ranges = computeCompletionRanges(text, request.position, /@[^\s@「」]*/u);
				const token = ranges && getCompletionRangeWord(ranges);
				if (!ranges || !token || /[\w.+-]$/u.test(text.getLineContent(position.lineNumber).slice(0, ranges.replace.startColumn - 1))) return undefined;
				const query = token.slice(1).toLowerCase();
				const start = text.getOffsetAt(ranges.replace.getStartPosition());
				const matches = references.filter(item => item.count && item.label.toLowerCase().includes(query));
				const groups = matches.filter(item => item.kind === 'collection').slice(0, 20);
				const assets = matches.filter(item => item.kind !== 'collection').slice(0, 60);
				return {
					incomplete: true,
					suggestions: [...groups, ...assets].map(item => ({
						id: item.id, label: '@' + item.label, filterText: '@' + item.label, insertText: '@「' + item.label + '」 ', range: ranges.replace,
						command: { id: 'ash.chat.acceptArtifactAsset', title: item.label, arguments: [item.id, start, target, item.label] },
						detail: item.kind === 'collection' ? localize('sessions.assets.groupDetail', 'Collection · {0}', item.count)
							: item.kind === 'image' ? localize('sessions.assets.imageDetail', 'Image') : localize('sessions.assets.textDetail', 'Text'),
						kind: CompletionItemKind.Reference,
						group: item.kind === 'collection' ? { order: -3, label: localize('sessions.assets.collections', 'Collections') }
							: { order: -2, label: localize('sessions.assets.completionGroup', 'Assets') },
					})),
				};
			},
			executeCompletionCommand: async (request, cancellation) => {
				if (cancellation.isCancellationRequested || this.isDisposed || text.isDisposed() || target === undefined) return;
				if (request.resource?.toString() !== text.uri.toString() || request.snapshot.version !== text.getVersionId()) return;
				const [id, start, owner, label] = request.command.arguments;
				if (owner !== target || typeof start !== 'number' || typeof id !== 'string' || typeof label !== 'string') return;
				const name = '@「' + label + '」';
				const end = start + name.length;
				if (text.getValue().slice(start, end) !== name) return;
				input.inlineReferences.addReference({
					id, kind: 'artifactAsset', name, reference: { start, end },
					resolve: async () => ({ name, content: '' }),
				}, false);
				if (references.some(item => item.id === id && item.count > 0)) onboarding.markShown(assetMentionGuide);
			},
		}));
	}
}
