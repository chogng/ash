import { InputBox, searchBoxOptions, type InputBoxOptions, type SearchBoxVariant } from '../../../../../base/browser/ui/inputbox/inputbox.js';
import { defaultInputBoxStyles } from '../../../../../platform/theme/browser/defaultStyles.js';

type SessionsSearchOptions = Pick<InputBoxOptions, 'ariaControls' | 'placeholder' | 'leadingIcon' | 'enabled' | 'readOnly'> & {
	readonly variant?: SearchBoxVariant;
	readonly type?: 'search' | 'text';
};

export class SessionsSearchBox extends InputBox {
	constructor(container: HTMLElement, label: string, { variant, ...options }: SessionsSearchOptions = {}) {
		super(container, {
			inputBoxStyles: defaultInputBoxStyles,
			type: 'search',
			...searchBoxOptions(container.ownerDocument, variant),
			ariaLabel: label,
			placeholder: label,
			...options,
		});
		if (variant === 'expandable') this.element.classList.add('ash-toolbar-search-field');
	}
}
