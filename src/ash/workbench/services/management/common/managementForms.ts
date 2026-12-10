import type { Event } from '../../../../base/common/event.js';

/** Data and actions for standalone management views. */
export interface ManagementFormModel {
	/** Null renders a standalone section with its title above the card. */
	readonly groupId?: string | null;
	readonly groupTitle?: string;
	/** Omit the grouped card's inner heading when its enclosing group already supplies the title. */
	readonly hideInnerTitle?: boolean;
	readonly itemId?: string;
	readonly keywords?: readonly string[];
	readonly settingIds?: readonly string[];
	readonly categoryId: string;
	readonly title: string;
	readonly description: string;
	readonly help: string;
	readonly onDidChange?: Event<void>;
	/** Field IDs and kinds remain stable for the form’s lifetime; values and actions may change. */
	readonly fields: readonly ManagementFormField[];
	/** For sections that load or observe service state while visible. */
	setVisible?(visible: boolean): void;
}

export type ManagementMenuOption =
	| ({ readonly label: string; readonly labelDescription?: string; } & (
		| { readonly value: string; }
		| { readonly id: string; readonly options: readonly ManagementMenuOption[]; /** A local selection independent of the parent menu. */ readonly selectedValue?: string; }))
	| { readonly separator: true; };

export interface ManagementFormListRow {
	readonly label: string;
	readonly actions: readonly {
		readonly label: string;
		readonly ariaLabel: string;
		readonly run: () => Promise<void>;
	}[];
}

export type ManagementFormField = { readonly description?: string; } & (
	| { readonly id: string; readonly kind: 'status'; readonly text: string; }
	| { readonly id: string; readonly kind: 'list'; readonly label: string; readonly rows: readonly ManagementFormListRow[]; readonly actionsEnabled?: boolean; }
	| { readonly id: string; readonly kind: 'details'; readonly label: string; readonly lines: readonly string[]; }
	| {
		readonly id: string;
		readonly kind: 'breakdown';
		readonly label: string;
		readonly total?: string;
		readonly entries: readonly { readonly label: string; readonly value: string; readonly weight: number; }[];
	}
	| { readonly id: string; readonly kind: 'boolean'; readonly label: string; readonly value: boolean; readonly enabled: boolean; readonly setValue: (value: boolean) => void; }
	| {
		readonly id: string;
		readonly kind: 'text';
		readonly label: string;
		readonly value: string;
		readonly placeholder: string;
		readonly enabled: boolean;
		readonly multiline?: boolean;
		readonly validationMessage?: string;
		/** Commit when leaving a modified field, or on Enter in a single-line field. */
		readonly commitOnChange?: boolean;
		readonly setValue: (value: string) => void;
	}
	| { readonly id: string; readonly kind: 'select'; readonly label: string; readonly value: string | undefined; readonly options: readonly { readonly value: string; readonly label: string; readonly separatorBefore?: boolean; }[]; readonly enabled: boolean; readonly setValue: (value: string) => void; }
	| { readonly id: string; readonly kind: 'menu'; readonly label: string; readonly value: string; readonly valueLabel: string; readonly valueDescription?: string; readonly options: readonly ManagementMenuOption[]; readonly enabled: boolean; readonly setValue: (value: string) => void; }
	| { readonly id: string; readonly kind: 'action'; readonly label: string; readonly actionLabel?: string; readonly ariaLabel?: string; readonly enabled: boolean; readonly hidden?: boolean; readonly presentation?: 'setting'; readonly run: () => Promise<void>; });
