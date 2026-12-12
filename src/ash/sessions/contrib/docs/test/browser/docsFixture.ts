import { VSBuffer } from '../../../../../base/common/buffer.js';
import { createZip } from '../../../../../base/common/zip.js';

const word = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const relationships = (body: string) => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${body}</Relationships>`;
const paragraph = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const formatted = '<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Friday</w:t></w:r><w:r><w:t> report</w:t></w:r></w:p>';

export function docx(body = formatted, other: Record<string, string | VSBuffer> = {}, section = '', relations = ''): Uint8Array {
	const parts = {
		'[Content_Types].xml': '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
		'_rels/.rels': relationships(`<Relationship Id="main" Type="${rel}/officeDocument" Target="word/document.xml"/>`),
		'word/document.xml': `<w:document xmlns:w="${word}" xmlns:r="${rel}"><w:body>${body}<w:sectPr><w:headerReference w:type="default" r:id="h"/><w:pgSz w:w="7200" w:h="5400"/><w:pgMar w:left="720" w:right="720" w:top="720" w:bottom="720" w:header="240"/>${section}<w:docGrid w:type="lines" w:linePitch="360"/></w:sectPr></w:body></w:document>`,
		'word/_rels/document.xml.rels': relationships(`<Relationship Id="h" Type="${rel}/header" Target="header1.xml"/>${relations}`),
		'word/header1.xml': `<w:hdr xmlns:w="${word}">${paragraph('Research')}</w:hdr>`,
		'customXml/item1.xml': '<reference id="101"/>',
		...other,
	};
	return createZip(Object.entries(parts).map(([path, text]) => ({ path, contents: typeof text === 'string' ? VSBuffer.fromString(text) : text }))).buffer;
}
