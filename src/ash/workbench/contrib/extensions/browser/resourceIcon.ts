import { h } from '../../../../base/browser/dom.js';
import { createObjectUrl } from '../../../../base/browser/fileAccess.js';
import { appendLabelIcon } from '../../../../base/browser/ui/iconlabel/iconLabels.js';
import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import type { Icon } from '../../../../base/common/icon.js';
import type { IDisposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import type { IExtensionResourceLoaderService } from '../../../../platform/extensionResourceLoader/common/extensionResourceLoader.js';
import type { ExtensionResourceRequest } from '../../../../platform/extensions/common/extensionApi.js';
import { setRegistryIcon } from './registryIcon.js';
import './media/resourceIcon.css';

export function isPackageIconPath(path: unknown): path is string {
	return typeof path === 'string' && /\.(?:png|jpe?g|gif|webp|svg)$/iu.test(path);
}

/** Keep a package image URL alive only for the row or editor input that requested it. */
export async function loadPackageIcon(
	loader: IExtensionResourceLoaderService,
	request: ExtensionResourceRequest,
	owner: { readonly document: Document; isCurrent(): boolean; own(resource: IDisposable): void; },
): Promise<URI | undefined> {
	const bytes = await loader.readExtensionResourceBytes(request);
	if (!owner.isCurrent()) return;
	const extension = request.path.split('.').at(-1)!.toLowerCase();
	const mime = extension === 'svg' ? 'image/svg+xml' : `image/${extension.replace('jpg', 'jpeg')}`;
	const object = createObjectUrl(owner.document.defaultView!, new Blob([new Uint8Array(bytes)], { type: mime }));
	owner.own(object.registration);
	return URI.parse(object.url.toString());
}

interface ResourceIconOptions {
	readonly presentation: 'customize' | 'extensions' | 'detail';
	readonly fallback: Icon | URI;
	/** Package artwork uses a URI. Registry artwork is a verified SVG data string. */
	readonly source?: URI | (() => Promise<URI | string | undefined>);
	isCurrent(): boolean;
	readonly onError?: () => void;
}

/** Reserve the slot until decoding finishes. Only the current owner may publish the result. */
export async function renderResourceIcon(container: HTMLElement, options: ResourceIconOptions): Promise<void> {
	const { presentation, fallback, source, isCurrent } = options;
	const doc = container.ownerDocument;
	const createImage = () => h(doc, 'img', { attributes: { alt: '', draggable: 'false' } });
	const placeholder = fallback instanceof URI ? createImage()
		: presentation === 'extensions' ? appendLabelIcon(container, fallback) : appendIcon(fallback, container);
	if (fallback instanceof URI) container.append(placeholder);
	if (presentation !== 'extensions') placeholder.classList.add('ash-customize-resource-icon');
	if (source) {
		placeholder.style.visibility = 'hidden';
		const image = createImage();
		if (presentation === 'customize') image.classList.add('ash-customize-resource-icon');
		if (presentation === 'detail') {
			image.hidden = true;
			container.append(image);
		}
		try {
			const src = typeof source === 'function' ? await source() : source;
			if (!isCurrent()) return;
			if (src) {
				if (src instanceof URI) image.src = src.toString();
				else setRegistryIcon(image, src);
				await image.decode();
				if (!isCurrent()) return;
				image.hidden = false;
				placeholder.replaceWith(image);
				return;
			}
		} catch {
			if (!isCurrent()) return;
			options.onError?.();
		}
	}
	if (fallback instanceof URI) placeholder.setAttribute('src', fallback.toString());
	placeholder.style.visibility = '';
}
