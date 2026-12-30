import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { EditorResourceAccessor, SideBySideEditor, isResourceDiffEditorInput, type IResourceEditorInput } from '../../../common/editor.js';
import { associatedEditorId } from '../common/editorConfiguration.js';
import { IEditorResolverService } from '../common/editorResolverService.js';

export class EditorResolverService implements IEditorResolverService {
	declare readonly _serviceBrand: undefined;
	readonly getEditors: IEditorResolverService['getEditors'] = (input, context, options) =>
		context.registry.getEditorPanesForInput(withLanguage(input, context.getLanguageId), options);

	readonly resolveEditor: IEditorResolverService['resolveEditor'] = (input, options, context) => {
		const select = (source: IResourceEditorInput, preferredEditorId: string | undefined) => {
			const associations = context.getAssociations(isResourceDiffEditorInput(source));
			const resource = EditorResourceAccessor.getOriginalUri(source, { supportSideBySide: SideBySideEditor.PRIMARY });
			const override = preferredEditorId ?? source.editorId ?? (associations && resource ? associatedEditorId(resource.path, associations) : undefined);
			const descriptor = context.registry.getEditorPane(withLanguage(source, context.getLanguageId), { preferredEditorId: override });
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

function withLanguage(input: IResourceEditorInput, getLanguageId: (input: IResourceEditorInput) => string | undefined): IResourceEditorInput {
	if (input.languageId !== undefined) return input;
	const languageId = getLanguageId(input);
	if (languageId === undefined) return input;
	return Object.create(input, { languageId: { value: languageId } }) as IResourceEditorInput;
}

registerSingleton(IEditorResolverService, EditorResolverService, InstantiationType.Delayed);
