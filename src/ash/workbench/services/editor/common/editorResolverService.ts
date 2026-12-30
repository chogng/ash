import { match } from '../../../../base/common/glob.js';
import type { URI } from '../../../../base/common/uri.js';
import { createDecorator, type ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import type { IResourceEditorInput } from '../../../common/editor.js';
import type { EditorOpenOptions } from './editorService.js';

interface EditorInputFactory {
	readonly id: string;
	createInput?(source: IResourceEditorInput): IResourceEditorInput;
	resolveInput?(source: IResourceEditorInput, accessor: ServicesAccessor): Promise<IResourceEditorInput>;
}

/** Configuration order breaks ties between equally specific patterns. */
export function getMatchingEditorIds(resource: URI, associations: Readonly<Record<string, string>> | undefined): string[] {
	if (!associations) return [];
	const path = resource.path.replaceAll('\\', '/').toLowerCase();
	const name = path.slice(path.lastIndexOf('/') + 1);
	return Object.keys(associations).filter(pattern => {
		const glob = pattern.toLowerCase();
		if (!glob.includes('/')) return match(glob, name);
		return match(glob, `${resource.scheme}:${path}`) || match(glob, path);
	}).sort((a, b) => b.length - a.length).map(pattern => associations[pattern]);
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
