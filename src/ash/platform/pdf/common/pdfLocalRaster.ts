export const pdfLocalRasterChannel = 'ash:pdf:readLocalRaster';
export const maxPdfLocalRasterPixels = 5 * 1024 * 1024;

export type PdfLocalRasterReader = (reference: string) => Promise<Uint8Array<ArrayBuffer> | undefined>;
