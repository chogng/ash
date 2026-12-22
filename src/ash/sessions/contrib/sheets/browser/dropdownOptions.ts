import { localize } from '../../../../nls.js';
import type { DropdownOption } from '../../table/common/sheetDropdowns.js';
import type { DropdownError } from '../common/dropdownValues.js';
import { sheetAccentColors } from './sheetColorMenu.js';

export const dropdownLabel = localize({ bundle: 'ash.artifacts', key: 'sheetDropdown' }, 'Dropdown');
export const editOptions = localize({ bundle: 'ash.artifacts', key: 'sheetDropdownEdit' }, 'Edit options');
export const addOption = localize({ bundle: 'ash.artifacts', key: 'sheetDropdownAdd' }, 'Add option');
export const removeDropdown = localize({ bundle: 'ash.artifacts', key: 'sheetDropdownRemove' }, 'Remove dropdown');
export const presetsLabel = localize({ bundle: 'ash.artifacts', key: 'sheetDropdownPresets' }, 'Presets');
export const optionName = localize({ bundle: 'ash.artifacts', key: 'sheetDropdownName' }, 'Option name');

export const dropdownErrors: Record<DropdownError, string> = {
	conflict: localize({ bundle: 'ash.artifacts', key: 'sheetDropdownConflict' }, 'This range overlaps another dropdown. Choose a different range.'),
	formula: localize({ bundle: 'ash.artifacts', key: 'sheetDropdownFormula' }, 'Choose cells without formulas.'),
	limit: localize({ bundle: 'ash.artifacts', key: 'sheetDropdownLimit' }, 'A dropdown can have up to 100 options.'),
	invalid: localize({ bundle: 'ash.artifacts', key: 'sheetDropdownInvalid' }, 'Choose a valid range with at least one data row and one option.'),
	name: localize({ bundle: 'ash.artifacts', key: 'sheetDropdownInvalidName' }, 'Enter a single-line option name that does not start with =.'),
	duplicate: localize({ bundle: 'ash.artifacts', key: 'sheetDropdownDuplicate' }, 'Each option needs a different name.'),
};

const [red, orange, yellow, green, teal, blue, purple] = sheetAccentColors;
export const dropdownColors = [
	{ label: localize({ bundle: 'ash.artifacts', key: 'sheetGray' }, 'Gray'), text: '#818181' },
	...sheetAccentColors,
];

export const dropdownPresets: readonly { label: string; options: DropdownOption[]; }[] = [
	{
		label: localize({ bundle: 'ash.artifacts', key: 'sheetDropdownStatus' }, 'Status'),
		options: [
			{ label: localize({ bundle: 'ash.artifacts', key: 'sheetDropdownNotStarted' }, 'Not started'), color: dropdownColors[0].text },
			{ label: localize({ bundle: 'ash.artifacts', key: 'sheetDropdownProgress' }, 'In progress'), color: blue.text },
			{ label: localize({ bundle: 'ash.artifacts', key: 'sheetDropdownBlocked' }, 'Blocked'), color: red.text },
			{ label: localize({ bundle: 'ash.artifacts', key: 'sheetDropdownDone' }, 'Done'), color: green.text },
		],
	},
	{
		label: localize({ bundle: 'ash.artifacts', key: 'sheetDropdownPriority' }, 'Priority'),
		options: [
			{ label: localize({ bundle: 'ash.artifacts', key: 'sheetDropdownLow' }, 'Low'), color: teal.text },
			{ label: localize({ bundle: 'ash.artifacts', key: 'sheetDropdownMedium' }, 'Medium'), color: yellow.text },
			{ label: localize({ bundle: 'ash.artifacts', key: 'sheetDropdownHigh' }, 'High'), color: red.text },
		],
	},
	{
		label: localize({ bundle: 'ash.artifacts', key: 'sheetDropdownYesNo' }, 'Yes / No'),
		options: [
			{ label: localize({ bundle: 'ash.artifacts', key: 'sheetDropdownYes' }, 'Yes'), color: green.text },
			{ label: localize({ bundle: 'ash.artifacts', key: 'sheetDropdownNo' }, 'No'), color: red.text },
		],
	},
	{
		label: localize({ bundle: 'ash.artifacts', key: 'sheetDropdownApproval' }, 'Approval'),
		options: [
			{ label: localize({ bundle: 'ash.artifacts', key: 'sheetDropdownPending' }, 'Pending'), color: purple.text },
			{ label: localize({ bundle: 'ash.artifacts', key: 'sheetDropdownApproved' }, 'Approved'), color: green.text },
			{ label: localize({ bundle: 'ash.artifacts', key: 'sheetDropdownRejected' }, 'Rejected'), color: red.text },
		],
	},
	{
		label: localize({ bundle: 'ash.artifacts', key: 'sheetDropdownHealth' }, 'Health'),
		options: [
			{ label: localize({ bundle: 'ash.artifacts', key: 'sheetDropdownOnTrack' }, 'On track'), color: green.text },
			{ label: localize({ bundle: 'ash.artifacts', key: 'sheetDropdownAtRisk' }, 'At risk'), color: yellow.text },
			{ label: localize({ bundle: 'ash.artifacts', key: 'sheetDropdownOffTrack' }, 'Off track'), color: red.text },
		],
	},
	{
		label: localize({ bundle: 'ash.artifacts', key: 'sheetDropdownSize' }, 'Size'),
		options: ['S', 'M', 'L', 'XL'].map((label, index) => ({ label, color: [blue, orange, teal, yellow][index].text })),
	},
];
