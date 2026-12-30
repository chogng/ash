/** Small deterministic documents shared by the reader and desktop workflows. */
export function pdfFixture(pageCount = 2, landscapePage?: number, stream = 'BT /F1 18 Tf 30 220 Td (aspdf native review) Tj ET', firstPageAnnotations: readonly string[] = [], withOutline = false, pageSize = '300 400', options?: { markerPage?: number; signed?: boolean; form?: boolean | 'allPages' | 'controls'; privateData?: boolean; rotatedCrops?: boolean; }): Buffer {
	const portrait = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageSize}] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>`;
	const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R 6 0 R] /Count 2 >>', portrait, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`, portrait];
	for (let number = 3; number <= pageCount; number++) { objects.push(objects[2]); }
	if (options?.rotatedCrops) {
		for (let n = 0; n < pageCount; n++) {
			const index = n ? n + 4 : 2;
			objects[index] = objects[index].replace(/>>$/, `/CropBox [10 20 290 380] /Rotate ${n % 4 * 90} >>`);
		}
	}
	if (landscapePage !== undefined) {
		const index = landscapePage === 1 ? 2 : landscapePage + 3;
		objects[index] = objects[index].replace('300 400', '600 300');
	}
	objects[1] = `<< /Type /Pages /Kids [3 0 R ${Array.from({ length: pageCount - 1 }, (_, index) => `${index + 6} 0 R`).join(' ')}] /Count ${pageCount} >>`;
	if (firstPageAnnotations.length) {
		const refs = firstPageAnnotations.map((_, index) => `${objects.length + index + 1} 0 R`).join(' ');
		objects[2] = objects[2].replace(/>>$/, `/Annots [${refs}] >>`);
		objects.push(...firstPageAnnotations);
	}
	if (withOutline) {
		const root = objects.length + 1;
		objects[0] = objects[0].replace(/>>$/, `/Outlines ${root} 0 R >>`);
		objects.push(
			`<< /Type /Outlines /First ${root + 1} 0 R /Last ${root + 5} 0 R /Count 5 >>`,
			`<< /Title (Introduction) /Parent ${root} 0 R /Next ${root + 2} 0 R /Dest [3 0 R /Fit] >>`,
			`<< /Title (Results) /Parent ${root} 0 R /Prev ${root + 1} 0 R /Next ${root + 5} 0 R /First ${root + 3} 0 R /Last ${root + 4} 0 R /Count 2 >>`,
			`<< /Title (Section start) /Parent ${root + 2} 0 R /Next ${root + 4} 0 R /Dest [6 0 R /Fit] >>`,
			`<< /Title (Lower section) /Parent ${root + 2} 0 R /Prev ${root + 3} 0 R /A << /S /GoTo /D [6 0 R /XYZ 0 220 null] >> >>`,
			`<< /Title (External reference) /Parent ${root} 0 R /Prev ${root + 2} 0 R /A << /S /URI /URI (https://example.com) >> >>`,
		);
	}
	if (options?.markerPage) {
		const marker = 'BT /F1 18 Tf 30 220 Td (Unique marker) Tj ET';
		const index = options.markerPage === 1 ? 2 : options.markerPage + 3;
		objects[index] = objects[index].replace('/Contents 5 0 R', `/Contents ${objects.length + 1} 0 R /Rotate 90`);
		objects.push(`<< /Length ${marker.length} >>\nstream\n${marker}\nendstream`);
	}
	if (options?.form) {
		const ref = objects.length + 1;
		const fields = [`${ref} 0 R`, `${ref + 1} 0 R`];
		objects[2] = objects[2].replace(/>>$/, `/Annots [${ref} 0 R ${ref + 1} 0 R] >>`);
		objects.push('<< /Type /Annot /Subtype /Widget /FT /Tx /T (Name) /V (Initial) /Rect [30 170 260 192] /P 3 0 R /Ff 2 >>',
			'<< /Type /Annot /Subtype /Widget /FT /Tx /T (Reference) /V (Read only) /Rect [30 110 260 132] /P 3 0 R /Ff 1 >>');
		if (options.form === 'allPages') {
			for (let page = 2; page <= pageCount; page++) {
				const widget = `${objects.length + 1} 0 R`;
				const index = page + 3;
				fields.push(widget);
				objects[index] = objects[index].replace(/>>$/, `/Annots [${widget}] >>`);
				objects.push(`<< /Type /Annot /Subtype /Widget /FT /Tx /T (Page ${page}) /Rect [30 170 260 192] /P ${index + 1} 0 R >>`);
			}
		}
		if (options.form === 'controls') {
			// A choice label can differ from its export value. The two radio
			// widgets share one field and use separate on-state names.
			const add = (value: string) => `${objects.push(value)} 0 R`;
			const appearance = (draw: string) => add(`<< /Type /XObject /Subtype /Form /BBox [0 0 16 16] /Length ${draw.length} >>\nstream\n${draw}\nendstream`);
			const off = appearance('1 1 14 14 re S');
			const on = appearance('1 1 14 14 re S 3 3 10 10 re f');
			const state = (name: string) => `/AP << /N << /Off ${off} /${name} ${on} >> >>`;
			const widget = '/Type /Annot /Subtype /Widget /P 6 0 R';
			const consent = add(`<< ${widget} /Rect [30 350 46 366] /FT /Btn /T (Consent) /V /Off /AS /Off ${state('Yes')} >>`);
			const city = add(`<< ${widget} /Rect [30 300 260 326] /FT /Ch /Ff 131072 /T (City) /Opt [[(LON) (London)] [(BER) (Berlin)]] /V (LON) >>`);
			const notes = add(`<< ${widget} /Rect [30 80 260 162] /FT /Tx /Ff 4096 /T (Notes) >>`);
			const method = `${objects.length + 3} 0 R`;
			const email = add(`<< ${widget} /Rect [30 258 46 274] /Parent ${method} /AS /Email ${state('Email')} >>`);
			const phone = add(`<< ${widget} /Rect [100 258 116 274] /Parent ${method} /AS /Off ${state('Phone')} >>`);
			add(`<< /FT /Btn /T (Method) /Ff 49152 /Kids [${email} ${phone}] /V /Email >>`);
			fields.push(consent, city, method, notes);
			objects[5] = objects[5].replace(/>>$/, `/Annots [${consent} ${city} ${email} ${phone} ${notes}] >>`);
		}
		objects[0] = objects[0].replace(/>>$/, `/AcroForm << /Fields [${fields.join(' ')}] >> >>`);
	}
	if (options?.signed) {
		const ref = objects.length + 1;
		objects[0] = options.form
			? objects[0].replace('] >> >>', ` ${ref} 0 R] /SigFlags 3 >> >>`)
			: objects[0].replace(/>>$/, `/AcroForm << /Fields [${ref} 0 R] /SigFlags 3 >> >>`);
		objects.push('<< /FT /Sig /V << /Type /Sig /Contents (fixture) /ByteRange [0 10 20 30] >> >>');
	}
	if (options?.privateData) {
		const payload = (type: string, value: string) => objects.push(`<< /Type /${type} /Length ${value.length} >>\nstream\n${value}\nendstream`);
		const file = payload('EmbeddedFile', 'CONFIDENTIALFILE');
		const spec = objects.push(`<< /Type /Filespec /F (internal.txt) /EF << /F ${file} 0 R >> >>`);
		const xmp = payload('Metadata /Subtype /XML', '<x:xmpmeta xmlns:x="adobe:ns:meta/">SENSITIVEXMP</x:xmpmeta>');
		objects[0] = objects[0].replace(/>>$/, `/Metadata ${xmp} 0 R /Names << /EmbeddedFiles << /Names [(internal.txt) ${spec} 0 R] >> >> /OpenAction [3 0 R /Fit] >>`);
	}
	let text = '%PDF-1.4\n'; const offsets: number[] = [];
	for (const [index, object] of objects.entries()) { offsets.push(text.length); text += `${index + 1} 0 obj\n${object}\nendobj\n`; }
	const start = text.length;
	text += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
	return Buffer.from(text);
}

/** Distinct visible and hidden markers for checking exported copies. */
export function sharingPdf(pages = 3): Buffer {
	return pdfFixture(pages, undefined, 'BT /F1 18 Tf 30 220 Td (REVIEWTOKEN) Tj 0 -70 Td (Public notice) Tj ET', [
		'<< /Type /Annot /Subtype /Text /Rect [200 100 215 120] /Contents (INTERNALNOTE) >>',
		'<< /Type /Annot /Subtype /Link /Rect [15 120 80 140] /A << /S /URI /URI (https://example.invalid/INTERNALLINK) >> >>',
	], false, '300 400', { privateData: true });
}
