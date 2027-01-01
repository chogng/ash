import { basename } from '../../../../base/common/resources.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { ICanvasGrants } from '../../../../platform/artifactCatalog/common/canvasGrants.js';
import { serializeCanvasDocument } from '../../canvas/common/model/canvasDocument.js';
import { localize } from '../../../../nls.js';
import type { ArtifactCaller, DesignSystemOperation } from '../../../../platform/agentHost/common/appServerApi.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { getThreadArtifactBindings } from '../../../../workbench/contrib/sessions/common/artifactSessionBinding.js';
import type { IDesignSystemTools } from '../../../services/artifact/common/artifactHost.js';
import { artifactUnavailable, mismatchedEdit } from '../../artifact/common/artifactDraftService.js';
import { ICanvasWorkingCopyService } from '../../canvasEditor/browser/workingCopy/canvasWorkingCopyService.js';
import { IDesignSystemContextService } from '../../designSystem/common/designSystem.js';
import type { CanvasLibrary, CanvasResources } from '../../canvas/common/model/canvasResources.js';
import { designShadowValues, designVariableReader } from '../../designSystem/common/designTokens.js';
import { reviewDesignSystem } from './designSystemReview.js';

/** Page by definition, never by serialized bytes. A page stays within one system so equal names cannot be confused. */
function designSystemPage(systems: readonly CanvasLibrary[], offset: number, modes?: CanvasResources['modes']) {
	if (!Number.isSafeInteger(offset) || offset < 0) throw mismatchedEdit();
	const available = systems.filter(({ enabled, document: { resources } }) =>
		enabled && resources && (resources.variables.some(item => item.type === 'color' || item.type === 'number') || resources.styles.some(item => item.kind === 'text' || item.kind === 'effect')));
	let index = offset;
	for (const [position, library] of available.entries()) {
		const resources = library.document.resources!;
		const variables = resources.variables.filter(item => item.type === 'color' || item.type === 'number');
		const styles = resources.styles.filter(item => item.kind === 'text' || item.kind === 'effect');
		const count = variables.length + styles.length;
		if (index >= count) { index -= count; continue; }
		const end = Math.min(index + 40, count);
		const read = designVariableReader(resources);
		const items = variables.slice(index, end).map(variable => ({
			id: variable.id, name: variable.name, type: variable.type, family: variable.tokenFamily, usage: variable.usage,
			values: read(variable),
		}));
		const page = styles.slice(Math.max(0, index - variables.length), Math.max(0, end - variables.length));
		const textStyles = page.filter(item => item.kind === 'text').map(({ id, name, values, usage }) => ({ id, name, ...values, usage }));
		const effects = page.filter(item => item.kind === 'effect').map(item => ({
			id: item.id, name: item.name, usage: item.usage, values: designShadowValues(resources, item),
		}));
		const themes = resources.collections.flatMap(collection => collection.modes.map(mode => ({
			id: mode.id, collectionId: collection.id, name: mode.name,
			default: mode.id === (modes?.[collection.id] ?? resources.modes?.[collection.id] ?? collection.defaultMode),
		})));
		return {
			systems: [{
				id: library.id, name: library.name, version: library.version, themes, variables: items, textStyles, effects,
				...(index === 0 && library.guidance && { guidance: library.guidance }),
			}],
			nextOffset: end < count || position + 1 < available.length ? offset + end - index : null,
		};
	}
	return { systems: [], nextOffset: null };
}

export class DesignSystemTools implements IDesignSystemTools {
	declare readonly _serviceBrand: undefined;
	constructor(
		@IInstantiationService private readonly services: IInstantiationService,
		@IDesignSystemContextService private readonly context: IDesignSystemContextService,
		@IStorageService private readonly storage: IStorageService,
		@ICanvasWorkingCopyService private readonly canvases: ICanvasWorkingCopyService,
	) { }

	private binding({ sessionId, threadId, turnId, artifact }: ArtifactCaller) {
		const matches = getThreadArtifactBindings(this.storage, sessionId, threadId).filter(item => artifact.type === 'bound'
			? item.bindingId === artifact.bindingId : item.creation?.turnId === turnId);
		const binding = matches[0];
		if (matches.length > 1 || binding && binding.kind !== artifact.kind
			|| !binding && artifact.type === 'bound') throw artifactUnavailable();
		return binding;
	}

	async execute(caller: ArtifactCaller, operation: DesignSystemOperation, signal: AbortSignal): Promise<unknown> {
		signal.throwIfAborted();
		const selection = this.context.resolve(caller);
		const binding = this.binding(caller);
		const isCurrent = () => {
			try { return !signal.aborted && this.binding(caller)?.resource.toString() === binding?.resource.toString(); }
			catch { return false; }
		};
		if (operation.type === 'draftDesignSystem') {
			if (caller.artifact.kind !== 'design' || new TextEncoder().encode(operation.tokensJson).length > 512 * 1024
				|| operation.sources.length > 24 || operation.sources.some(item => !item.trim() || item.length > 512 || /[\r\n]/u.test(item))) throw mismatchedEdit();
			const saved = await reviewDesignSystem(this.services, {
				source: { name: operation.name.trim(), tokens: JSON.parse(operation.tokensJson), guidance: operation.guidance.trim() },
				provenance: operation.sources.length
					? localize('sessions.design.proposedSources', 'Sources reported by the agent · {0}', operation.sources.join(', '))
					: localize('sessions.design.agentProposal', 'Proposed by the agent'),
				signal, isCurrent,
			});
			signal.throwIfAborted();
			if (!saved) return { status: 'declined' };
			if (!isCurrent()) throw artifactUnavailable();
			const grants = this.services.getOptional(ICanvasGrants);
			if (grants?.available && binding?.resource.scheme === 'ash-artifacts' && caller.artifact.type === 'bound') {
				const { document, ...metadata } = saved.library;
				const { kind, bindingId } = caller.artifact;
				const { sessionId, threadId, turnId } = caller;
				const grantId = generateUuid();
				await grants.update({
					type: 'design', grantId, turnId,
					target: { kind, bindingId, sessionId, threadId, documentId: basename(binding.resource) },
					library: JSON.stringify({ ...metadata, document: JSON.parse(serializeCanvasDocument(document)) })
				});
				if (!isCurrent()) {
					await grants.update({ type: 'revoke', grantId });
					throw artifactUnavailable();
				}
			}
			this.context.accept(caller, saved.library);
			return { status: 'saved', id: saved.library.id, name: saved.library.name, version: saved.library.version };
		}
		if (!binding) return designSystemPage(selection, operation.offset);
		using reference = await this.canvases.acquire(binding.resource, signal);
		const document = reference?.object;
		if (!document || document.artifactKind !== binding.kind) throw artifactUnavailable();
		await document.ready;
		signal.throwIfAborted();
		if (document.isDisposed || !isCurrent()) throw artifactUnavailable();
		const libraries = document.model.value.resources?.libraries ?? [];
		const added = this.context.approvedFor(caller).filter(system => !libraries.some(item => item.id === system.id));
		return designSystemPage([...libraries, ...added], operation.offset, document.model.value.resources?.modes);
	}
}
