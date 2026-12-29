import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';

export const horizontalTextAlignments = [
	['left', localize({ bundle: 'ash.artifacts', key: 'alignLeft' }, 'Left'), Lxicon.alignLeft],
	['center', localize({ bundle: 'ash.artifacts', key: 'alignCenter' }, 'Center'), Lxicon.alignCenter],
	['right', localize({ bundle: 'ash.artifacts', key: 'alignRight' }, 'Right'), Lxicon.alignRight],
] as const;

export const paragraphAlignments = [...horizontalTextAlignments, ['justify', localize('sessions.design.textJustify', 'Justify'), Lxicon.menuLarge]] as const;
