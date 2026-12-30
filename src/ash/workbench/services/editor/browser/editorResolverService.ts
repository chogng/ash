import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { EditorResourceAccessor, SideBySideEditor, isResourceDiffEditorInput, type IResourceEditorInput } from '../../../common/editor.js';
import { getMatchingEditorIds, IEditorResolverService, type EditorResolverContext } from '../common/editorResolverService.js';

export class EditorResolverService implements IEditorResolverService {
	declare readonly _serviceBrand: undefined;
	readonly getEditors: IEditorResolverService['getEditors'] = (input, context, options) =>
		context.registry.getEditorPanesForInput(withLanguage(input, context.getLanguageId), options);

	readonly resolveEditor: IEditorResolverService['resolveEditor'] = (input, options, context) => {
		const select = (source: IResourceEditorInput, preferredEditorId: string | undefined) => {
			const candidate = withLanguage(source, context.getLanguageId);
			const override = preferredEditorId ?? source.editorId;
			const configured = override === undefined ? findAssociatedEditor(candidate, context) : undefined;
			const descriptor = configured ?? context.registry.getEditorPane(candidate, { preferredEditorId: override });
			if (!descriptor) throw new RangeError('No editor can open ' + source.resource);
			return descriptor;
		};
		try {
			const source = input.toUntyped && options.preferredEditorId !== undefined && options.preferredEditorId !== input.editorId
				? input.toUntyped()
				: input;
			const descriptor = select(source, options.preferredEditorId);
			const resolveInput = descriptor.resolveInput;
			if (!resolveInput) return { input: descriptor.createInput?.(source) ?? source, descriptor };
			return context.invokeInputFactory(accessor => resolveInput.call(descriptor, source, accessor)).then(resolved => {
				const selected = select(resolved, resolved.editorId !== source.editorId ? resolved.editorId : options.preferredEditorId);
				return { input: selected.createInput?.(resolved) ?? resolved, descriptor: selected };
			}).catch(error => ({ input, error }));
		} catch (error) {
			return { input, error };
		}
	};
}

function findAssociatedEditor<T extends { readonly id: string; }>(input: IResourceEditorInput, context: EditorResolverContext<T>): T | undefined {
	const resource = EditorResourceAccessor.getOriginalUri(input, { supportSideBySide: SideBySideEditor.PRIMARY });
	if (!resource) return undefined;
	const diff = isResourceDiffEditorInput(input);

	for (const forDiff of diff ? [true, false] : [false]) {
		const ids = getMatchingEditorIds(resource, context.getAssociations(forDiff));
		if (!ids.length) continue;
		// Only a diff-specific rule can opt an explicit-only comparison editor in.
		const available = context.registry.getEditorPanesForInput(input, { includeExplicit: !diff || forDiff });
		for (const id of ids) {
			const editor = available.find(editor => editor.id === id);
			if (editor) return editor;
		}
	}

	return undefined;
}

function withLanguage(input: IResourceEditorInput, getLanguageId: (input: IResourceEditorInput) => string | undefined): IResourceEditorInput {
	if (input.languageId !== undefined) return input;
	const languageId = getLanguageId(input);
	if (languageId === undefined) return input;
	return Object.create(input, { languageId: { value: languageId } }) as IResourceEditorInput;
}

registerSingleton(IEditorResolverService, EditorResolverService, InstantiationType.Delayed);
