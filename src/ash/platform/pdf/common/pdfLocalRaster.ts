export const pdfLocalRasterChannel = 'ash:pdf:readLocalRaster';

export type PdfLocalRasterReader = (reference: string) => Promise<Uint8Array<ArrayBuffer> | undefined>;
