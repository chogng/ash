import { office, openOfficePackage } from '../officePackage.js';
import { Disposable, IdleWebWorkerClient, type IWebWorkerClient, type IWebWorkerService, subscribeCancellation, WebWorkerDescriptor } from '../../../../sdk/builtin-editor/office.js';
import type { PowerPointPages, PptxCurves, PptxPage } from '../../common/powerPoint.js';
import type { PptxHost, PptxWorker } from './pptxWorker.js';

export { readEquationPreview } from './equation.js';

// Bound the entries actually read from PPTX. The legacy converter still needs the entire PPT.
const maxPresentationBytes = 128 * 1024 * 1024;
const invalid = (): never => { throw new TypeError('Invalid PowerPoint presentation'); };

function pptxWorker(workers: IWebWorkerService) {
	return workers.createWorkerClient<PptxWorker>(new WebWorkerDescriptor({
		label: 'ash-pptx',
		createWorker: () => new Worker(new URL('./pptxWorkerMain.ts', import.meta.url), { type: 'module', name: 'ash-pptx' }),
	}));
}

async function presentationPackage(blob: Blob, signal: AbortSignal, previewWorkers?: IWebWorkerService) {
	signal.throwIfAborted();
	let source: Blob | Uint8Array = blob;
	// Convert legacy compound files only for display. Apply the same package checks to the result.
	if (previewWorkers && new Uint8Array(await blob.slice(0, 1).arrayBuffer())[0] === 0xd0) {
		if (blob.size > maxPresentationBytes) return invalid();
		const original = await blob.arrayBuffer();
		using worker = pptxWorker(previewWorkers);
		using cancel = subscribeCancellation(signal, () => worker.dispose());
		source = new Uint8Array(await worker.proxy.$convertLegacy(original));
		if (source.length > maxPresentationBytes) return invalid();
	}
	return openOfficePackage(source, signal, invalid, { discardEmbeddings: true, maxBytes: maxPresentationBytes });
}

async function readPresentation(owner: Document, source: Awaited<ReturnType<typeof presentationPackage>>, worker: IWebWorkerClient<PptxWorker>, signal: AbortSignal, indices: readonly number[]): Promise<PowerPointPages> {
	const { parts } = source;
	const pkg = await source.readMain(owner);
	const root = pkg.document.documentElement;
	const ids = root.getElementsByTagNameNS('*', 'sldIdLst')[0]?.children;
	if (root.localName !== 'presentation' || !ids?.length) return invalid();
	// Resolve the order from the directory without opening the other slides.
	const seen = new Set<string>();
	const paths = Array.from(ids, id => {
		const rel = pkg.rels.get(id.getAttributeNS(office, 'id') ?? '');
		if (rel?.type !== office + '/slide' || rel.external || !parts.has(rel.target) || seen.has(rel.target)) return invalid();
		seen.add(rel.target);
		return rel.target;
	});
	signal.throwIfAborted();
	worker.setChannel<PptxHost>('host', { $readXml: path => source.readXml(path, owner) });
	const { width, height, slides } = await worker.proxy.$parse(source.xmlPaths, indices);
	if (slides.length !== indices.length || !(width > 0 && height > 0)) return invalid();
	if (slides.some((slide, i) => paths[indices[i]] !== slide.id)) return invalid();
	return { width, height, slides, pageCount: paths.length, readMedia: (path: string) => parts.get(path)?.buffer() };
}

/** The working copy serializes page reads. Each read has its own ZIP budget and cancellation scope. */
export class PowerPointReader extends Disposable {
	private readonly worker: IdleWebWorkerClient<PptxWorker>;

	constructor(workers: IWebWorkerService, private readonly owner: Document, private readonly blob: Blob) {
		super();
		this.worker = this._register(new IdleWebWorkerClient(() => pptxWorker(workers), 30_000));
	}

	read(indices: readonly number[], signal: AbortSignal): Promise<PowerPointPages> {
		signal.throwIfAborted();
		return this.worker.run(async client => {
			using cancel = subscribeCancellation(signal, () => this.worker.reset());
			return await readPresentation(this.owner, await presentationPackage(this.blob, signal), client, signal, indices);
		});
	}
}

/** Legacy PPT conversion is confined to previews. Reuse the same package if the cover is unusable. */
export async function openPowerPointPreview(workers: IWebWorkerService, owner: Document, blob: Blob, signal: AbortSignal) {
	let thumbnail: Uint8Array | undefined;
	const source = await presentationPackage(blob, signal, workers);
	const { parts } = source;
	const cover = parts.get('docProps/thumbnail.jpeg') ?? parts.get('docProps/thumbnail.png') ?? parts.get('docProps/thumbnail.jpg');
	if (cover && Math.max(cover.size, cover.compressedSize) <= 1024 * 1024) {
		thumbnail = await cover.buffer().catch(() => undefined);
	}
	return {
		thumbnail,
		async firstPage() {
			signal.throwIfAborted();
			using worker = pptxWorker(workers);
			using cancel = subscribeCancellation(signal, () => worker.dispose());
			return await readPresentation(owner, source, worker, signal, [0]);
		},
	};
}

export function supportsPowerPointImage(source: string): boolean {
	return /^data:image\/(?:png|jpeg|gif);/iu.test(source);
}

export async function writePowerPoint(workers: IWebWorkerService, signal: AbortSignal, title: string, width: number, height: number, pages: readonly PptxPage[], curves: PptxCurves) {
	signal.throwIfAborted();
	using worker = pptxWorker(workers);
	using cancel = subscribeCancellation(signal, () => worker.dispose());
	return new Uint8Array(await worker.proxy.$export(curves, title, width, height, pages));
}
