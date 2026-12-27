import { h } from '../../../../base/browser/dom.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { autorunWithStore, derived, observableFromEvent } from '../../../../base/common/observable.js';
import { IStorageService, StorageScope } from '../../../../platform/storage/common/storage.js';
import { appendArtifactIcon } from '../../../../workbench/contrib/sessions/browser/artifact/artifactKindPresentation.js';
import type { SessionsCatalogRow } from '../../../../workbench/contrib/sessions/browser/views/sessionsCatalogList.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import type { IArtifactCatalogService } from '../../../../workbench/services/artifactCatalog/common/artifactCatalogService.js';
import { artifactBindingKey, artifactSelectionKey, getActiveArtifactBinding, onDidChangeDraftArtifactBindings } from '../../../../workbench/contrib/sessions/common/artifactSessionBinding.js';
import { ArtifactCardPreview } from '../../artifact/browser/artifactCardWidget.js';
import type { ArtifactCatalog } from '../../artifact/browser/artifactCatalog.js';
import type { ArtifactCard } from '../../artifact/browser/artifactWorkspaceRegistry.js';

/** Resolve the same document that opening the conversation would select. */
export function chatArtifactPreviews(catalog: ArtifactCatalog, storage: IStorageService, files: IArtifactCatalogService) {
	const cards = derived(reader => {
		const resources = new Map<string, ArtifactCard>();
		for (const card of catalog.cards.read(reader)) {
			if (card.resource) resources.set(card.resource.toString(), card);
			if (card.editorResource) resources.set(card.editorResource.toString(), card);
		}
		return resources;
	});
	return (item: HTMLElement, row: SessionsCatalogRow) => {
		const sessionId = row.sessionId ?? row.forkTarget?.session.sessionId;
		const threadId = row.rootThreadId ?? row.forkTarget?.threadId;
		if (!sessionId || !threadId) return Disposable.None;
		const published = files.observeSessionFiles({
			providerId: row.forkTarget?.session.providerId ?? LOCAL_AGENT_HOST_PROVIDER_ID, accountId: null, sessionId,
		});
		const key = artifactBindingKey(sessionId, threadId);
		const selection = artifactSelectionKey(sessionId, threadId);
		const active = observableFromEvent(item, listener => {
			const saved = storage.onDidChangeValue(event => {
				if (event.scope === StorageScope.WORKSPACE && (event.key === key || event.key === selection)) listener(undefined);
			});
			const draft = onDidChangeDraftArtifactBindings(event => {
				if (event.storage === storage && event.key === key) listener(undefined);
			});
			return toDisposable(() => { saved.dispose(); draft.dispose(); });
		}, () => getActiveArtifactBinding(storage, sessionId, threadId));
		return autorunWithStore((reader, store) => {
			const binding = active.read(reader);
			// Published files can have a source thread without an editor binding.
			const resource = binding?.resource ?? published.read(reader)
				.filter(file => file.source.threadId === threadId && cards.read(reader).has(file.resource.toString()))
				.sort((a, b) => b.createdAt - a.createdAt)[0]?.resource;
			if (!resource) return;
			const card = cards.read(reader).get(resource.toString());
			const kind = binding?.kind ?? card?.kind;
			if (!kind) return;
			const thumbnail = h(item.ownerDocument, 'span', {
				className: 'ash-chat-artifact-thumbnail ash-artifact-type', attributes: { 'aria-hidden': 'true', 'data-artifact-kind': kind },
			});
			item.append(thumbnail);
			store.add(toDisposable(() => thumbnail.remove()));
			appendArtifactIcon(kind, thumbnail);
			if (card?.createPreview) {
				const cover = h(item.ownerDocument, 'span', { className: 'ash-chat-artifact-preview' });
				thumbnail.append(cover);
				store.add(new ArtifactCardPreview(cover, card, { catalog }));
			}
		});
	};
}
