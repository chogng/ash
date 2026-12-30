import { toDisposable } from '../../../base/common/lifecycle.js';
import { Event } from '../../../base/common/event.js';
import { constObservable } from '../../../base/common/observable.js';
import type { IArtifactCatalogService } from '../../../workbench/services/artifactCatalog/common/artifactCatalogService.js';
import type { IDocsService } from '../../contrib/docs/common/docs.js';

/** Explicit fixtures for compositions without retained resources or document imports. */
export function createTestArtifactCatalogService(): IArtifactCatalogService {
	return {
		_serviceBrand: undefined,
		refresh: async () => { }, trackAccount: () => toDisposable(() => { }),
		onDidChange: Event.None, files: [], loading: false, error: undefined,
		observeSessionFiles: () => constObservable([]),
		removeDocument: async () => false,
		register: async () => { throw new Error('Unexpected artifact registration'); },
		isVisible: source => source.accountId === null,
		findBySource: () => undefined, hasResource: () => false,
	};
}

export function createTestDocsService(): IDocsService {
	return {
		_serviceBrand: undefined,
		onDidChange: Event.None, drafts: [], error: undefined,
		refreshDrafts: async () => { },
		recoverImports: async () => { }, isProfileDocumentPath: () => false,
		importMarkdown: async () => { throw new Error('Unexpected document import'); },
	};
}
