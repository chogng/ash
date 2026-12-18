import { DOCX_MAX_BYTES } from '../common/docs.js';
import { extUri } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import type { TextModel } from '../../../../editor/common/model/textModel.js';
import type { IWorkingCopy } from '../../../../workbench/services/workingCopy/common/workingCopy.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { IArtifactCatalogService } from '../../../../workbench/services/artifactCatalog/common/artifactCatalogService.js';
import { IUserDataProfileService } from '../../../../workbench/services/userDataProfile/common/userDataProfile.js';
import { DocsWorkingCopy } from './docsWorkingCopy.js';
import { getArtifactDraftHome } from '../../artifact/browser/artifactStorage.js';
import { ArtifactVersionHistory, versionConflict, type ArtifactVersion, type ArtifactVersionTarget } from '../../artifact/browser/artifactVersionHistory.js';
import { ArtifactVersionController } from '../../artifact/browser/artifactVersionController.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';

export function markdownVersions(copy: Pick<IWorkingCopy, 'resource' | 'hasExternalChange' | 'save'>, model: TextModel, canEdit: () => boolean): ArtifactVersionTarget {
	return {
		resource: copy.resource,
		capture() {
			const version = model.getVersionId();
			const check = () => {
				if (model.isDisposed() || !canEdit() || copy.hasExternalChange || model.getVersionId() !== version) throw versionConflict();
			};
			check();
			const content = model.getValue();
			const save = () => copy.save(new AbortController().signal);
			return {
				content, check, save,
				async restore(text) {
					check();
					model.applyOperations([{ range: model.getRangeAt(0, content.length), text }]);
					await save();
				},
			};
		},
	};
}

export class DocsVersions {
	private readonly home: URI;
	constructor(
		@IFileService private readonly files: IFileService,
		@ILayoutService private readonly layout: ILayoutService,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IUserDataProfileService profiles: IUserDataProfileService,
		@IArtifactCatalogService private readonly catalog: IArtifactCatalogService,
	) {
		this.home = getArtifactDraftHome(profiles.currentProfile.location);
	}

	async showDocument(title: string, copy: DocsWorkingCopy, canEdit: () => boolean): Promise<void> {
		const resource = copy.resource;
		const published = this.catalog.files.find(file => extUri.isEqual(file.resource, resource));
		const checkAccount = () => {
			if (published && !this.catalog.isVisible(published.source)) throw versionConflict();
		};
		// Equal titles are only suggestions. Never combine their histories or write to a sibling.
		const related: ArtifactVersion[] = [];
		if (published) {
			const source = published.source;
			for (const file of this.catalog.files) {
				if (file.id === published.id || file.title !== published.title || file.contentType !== published.contentType
					|| file.source.providerId !== source.providerId || file.source.accountId !== source.accountId
					|| file.source.sessionId !== source.sessionId || file.source.threadId !== source.threadId
					|| !extUri.isEqual(file.resource, URI.joinPath(this.home, 'documents', file.id + '.docx'))) continue;
				related.push({
					time: file.createdAt, origin: 'related',
					read: async () => {
						checkAccount();
						const versions = await new ArtifactVersionHistory(this.files, this.home, file.resource).list();
						const original = versions.find(version => version.origin === 'published');
						if (original) return original.read();
						const data = await this.files.readFileBytes(file.resource, { size: DOCX_MAX_BYTES });
						return DocsWorkingCopy.versionSource(data.bytes, this.layout.activeContainer.ownerDocument, new AbortController().signal);
					},
				});
			}
		}
		await this.instantiation.createInstance(ArtifactVersionController).show(title, {
			resource,
			capture() {
				const version = copy.editVersion;
				const check = () => {
					checkAccount();
					if (!canEdit() || copy.isDisposed || copy.hasExternalChange || version !== copy.editVersion || !copy.supportsVersions) throw versionConflict();
				};
				check();
				return {
					content: copy.model.getValue(), check,
					save: () => copy.save(new AbortController().signal),
					restore(content) { check(); return copy.restoreVersion(version, content); },
				};
			},
		}, related);
	}
}
