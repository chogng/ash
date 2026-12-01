import type { Icon } from '../../base/common/icon.js';
import { Lxicon } from '../../base/common/lxicons.js';

export const builtinFileIcons: ReadonlyMap<string, Icon> = new Map([
	['csv', Lxicon.csvGreen],
	['doc', Lxicon.docxBlue],
	['docx', Lxicon.docxBlue],
	['pdf', Lxicon.pdfRed],
	['xls', Lxicon.xlsGreen],
	['xlsx', Lxicon.xlsGreen],
]);

const downloadFileIcons: ReadonlyMap<string, Icon> = new Map([
	['txt', Lxicon.fileText],
	['log', Lxicon.fileText],
	['md', Lxicon.fileText],
	['zip', Lxicon.archive],
	['tar', Lxicon.archive],
	['gz', Lxicon.archive],
	['tgz', Lxicon.archive],
	['bz2', Lxicon.archive],
	['xz', Lxicon.archive],
	['7z', Lxicon.archive],
	['rar', Lxicon.archive],
	['c', Lxicon.fileCode],
	['cpp', Lxicon.fileCode],
	['cs', Lxicon.fileCode],
	['css', Lxicon.fileCode],
	['go', Lxicon.fileCode],
	['h', Lxicon.fileCode],
	['hpp', Lxicon.fileCode],
	['html', Lxicon.fileCode],
	['java', Lxicon.fileCode],
	['js', Lxicon.fileCode],
	['jsx', Lxicon.fileCode],
	['json', Lxicon.fileCode],
	['kt', Lxicon.fileCode],
	['mjs', Lxicon.fileCode],
	['cjs', Lxicon.fileCode],
	['php', Lxicon.fileCode],
	['py', Lxicon.fileCode],
	['rb', Lxicon.fileCode],
	['rs', Lxicon.fileCode],
	['sh', Lxicon.fileCode],
	['sql', Lxicon.fileCode],
	['swift', Lxicon.fileCode],
	['ts', Lxicon.fileCode],
	['tsx', Lxicon.fileCode],
	['xml', Lxicon.fileCode],
	['yaml', Lxicon.fileCode],
	['yml', Lxicon.fileCode],
]);

export function getBuiltinFileIcon(name: string): Icon {
	const dot = name.lastIndexOf('.');
	if (dot < 0) return Lxicon.file;
	const extension = name.slice(dot + 1).toLowerCase();
	return builtinFileIcons.get(extension) ?? downloadFileIcons.get(extension) ?? Lxicon.file;
}
