import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { extractSelection } from '../../../../../platform/opener/common/opener.js';
import { parsePdfDestination } from '../../../../../platform/pdf/common/pdfDestination.js';

export type FileReference = ReturnType<typeof extractSelection> & { readonly resourceFragment?: string; };

/** Keep destinations out of resource identity and leave unknown fragments unresolved. */
export function extractFileDestination(resource: URI): FileReference {
	if (/\.pdf$/iu.test(resource.path) && parsePdfDestination(resource.fragment)) {
		return { uri: resource.with({ fragment: '' }), selection: undefined, resourceFragment: resource.fragment };
	}
	return extractSelection(resource);
}

/** Reads an explicit local file reference from a parsed response link. */
export function parseInlineFileReference(href: string): FileReference | undefined {
	if (!/^file:\/\/\/[^/]/iu.test(href) || /[\\\u0000-\u001f]/u.test(href)) return undefined;
	try {
		const resource = URI.parse(href);
		if (resource.scheme.toLowerCase() !== Schemas.file || resource.authority || resource.query
			|| resource.path.startsWith('//') || /[\\\u0000-\u001f]/u.test(resource.path)) return undefined;
		const target = extractFileDestination(resource.with({ scheme: Schemas.file }));
		return target.uri.fragment ? undefined : target;
	} catch {
		return undefined;
	}
}
