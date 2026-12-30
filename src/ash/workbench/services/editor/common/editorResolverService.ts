import { createDecorator, type ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import type { IResourceEditorInput } from '../../../common/editor.js';
import type { EditorOpenOptions } from './editorService.js';

interface EditorInputFactory {
	createInput?(source: IResourceEditorInput): IResourceEditorInput;
	resolveInput?(source: IResourceEditorInput, accessor: ServicesAccessor): Promise<IResourceEditorInput>;
}

export interface EditorResolverContext<T> {
	readonly registry: {
		getEditorPane(input: IResourceEditorInput, options?: EditorOpenOptions): T | undefined;
		getEditorPanesForInput(input: IResourceEditorInput, options?: { readonly includeExplicit?: boolean; }): readonly T[];
	};
	getAssociations(diff: boolean): Readonly<Record<string, string>> | undefined;
	getLanguageId(input: IResourceEditorInput): string | undefined;
	invokeInputFactory(factory: (accessor: ServicesAccessor) => Promise<IResourceEditorInput>): Promise<IResourceEditorInput>;
}

export type ResolvedEditor<T> =
	| { readonly input: IResourceEditorInput; readonly descriptor: T; }
	| { readonly input: IResourceEditorInput; readonly error: unknown; };

export const IEditorResolverService = createDecorator<IEditorResolverService>('editorResolverService');

export interface IEditorResolverService {
	readonly _serviceBrand: undefined;
	getEditors<T>(input: IResourceEditorInput, context: EditorResolverContext<T>, options?: { readonly includeExplicit?: boolean; }): readonly T[];
	resolveEditor<T extends EditorInputFactory>(input: IResourceEditorInput, options: EditorOpenOptions, context: EditorResolverContext<T>): ResolvedEditor<T> | Promise<ResolvedEditor<T>>;
}
