import type { ResolvedKeybinding } from '../../../../base/common/keybindings.js';
import type { Event } from '../../../../base/common/event.js';
import type { URI } from '../../../../base/common/uri.js';
import type { Icon } from '../../../../base/common/icon.js';
import type { IAction } from '../../../../base/common/actions.js';

/** Service-owned data and actions presented by Settings. */
export interface ManagementFormModel {
	/** Null renders a standalone section with its title above the card. */
	readonly groupId?: string | null;
	readonly groupTitle?: string;
	/** A single record with actions, or a searchable catalog with expandable groups and entries. */
	readonly presentation?: 'row' | 'catalog' | 'catalog-group' | 'catalog-entry' | 'catalog-template';
	/** Omit the grouped card's inner heading when its enclosing group already supplies the title. */
	readonly hideInnerTitle?: boolean;
	readonly itemId?: string;
	readonly keywords?: readonly string[];
	readonly settingIds?: readonly string[];
	readonly categoryId: string;
	readonly title: string;
	readonly description: string;
	/** Shows descriptive copy in a standalone card and associates it with the card for accessibility. */
	readonly showDescription?: boolean;
	/** Present this item as a disclosure while retaining its form controls. */
	readonly disclosure?: { readonly label: string; readonly ariaLabel?: string; readonly count?: number; readonly expanded: boolean; readonly setExpanded: (expanded: boolean) => void; };
	readonly help: string;
	readonly accessibleContent?: string;
	readonly helpButtonLabel?: string;
	/** Lets a section's heading and accessibility help be reached before its fields. */
	readonly focusable?: boolean;
	readonly ariaBusy?: boolean;
	readonly onDidChange?: Event<void>;
	readonly onDidRequestFieldFocus?: Event<string>;
	readonly onDidRequestReveal?: Event<string | void>;
	readonly loadForSearch?: boolean;
	/** Prefills a field used to find records within this section. */
	readonly sectionQuery?: { readonly fieldId: string; readonly apply: (query: string) => void; };
	/** Field IDs and kinds remain stable for the form’s lifetime; values and actions may change. */
	readonly fields: readonly ManagementFormField[];
	/** Each record projects to an independently searchable disclosure row. IDs persist across refreshes. */
	readonly records?: readonly ManagementFormRecord[];
	/** For sections that load or observe service state while visible. */
	setVisible?(visible: boolean): void;
}

export type ManagementMenuOption =
	| ({ readonly label: string; readonly labelDescription?: string; } & (
		| { readonly value: string; }
		| { readonly id: string; readonly options: readonly ManagementMenuOption[]; /** A local selection independent of the parent menu. */ readonly selectedValue?: string; }))
	| { readonly separator: true; };

export interface ManagementFormListRow {
	readonly id?: string;
	/** Stable identity for a record projected into the settings tree. */
	readonly nodeId?: string;
	readonly keywords?: readonly string[];
	readonly shortcut?: {
		readonly bindings: readonly ResolvedKeybinding[];
		readonly modifiedLabel?: string;
		readonly unassignedLabel?: string;
	};
	/** Inline icon actions and the shared More / row context menu. */
	readonly toolbar?: {
		readonly primary: readonly IAction[];
		readonly moreLabel: string;
		readonly menu: readonly IAction[];
	};
	/** Groups projected rows under a searchable Settings heading. */
	readonly group?: { readonly id: string; readonly label: string; };
	readonly label: string;
	readonly description?: string;
	/** Makes the title and description a single keyboard-accessible navigation target. */
	readonly open?: { readonly ariaLabel: string; readonly run: () => Promise<void>; };
	readonly actions: readonly {
		readonly label: string;
		readonly ariaLabel: string;
		readonly tone?: 'danger';
		readonly run: () => Promise<void>;
	}[];
}

export type ManagementReportBlock =
	| { readonly kind: 'paragraph'; readonly text: string; }
	| { readonly kind: 'heading'; readonly text: string; }
	| { readonly kind: 'preformatted'; readonly label: string; readonly text: string; }
	| { readonly kind: 'list'; readonly rows: readonly { readonly title?: string; readonly text: string; }[]; };

export interface ManagementFormRecord {
	readonly id: string;
	readonly title: string;
	readonly description: string;
	readonly keywords?: readonly string[];
	readonly blocks: readonly ManagementReportBlock[];
	readonly action?: { readonly label: string; readonly resource: URI; readonly formatError: (error: unknown) => string; };
}

export type ManagementTableCell =
	| { readonly kind: 'text'; readonly text: string; readonly detail?: string; }
	| { readonly kind: 'status'; readonly text: string; readonly success: boolean; }
	| { readonly kind: 'actions'; readonly actions: readonly { readonly label: string; readonly icon: Icon; readonly run: () => void; }[]; }
	| { readonly kind: 'toggle'; readonly label: string; readonly value: boolean; readonly setValue: (value: boolean) => void; };

export type ManagementFormField = {
	readonly description?: string;
	/** A service-backed tree node ID, separate from a configuration key. */
	readonly nodeId?: string;
	/** ID of an earlier group field, or of a breakdown whose header hosts this action. */
	readonly parent?: string;
	/** Stable ID for a field that can be located and edited independently in Settings. */
	readonly settingId?: string;
} & (
		| { readonly id: string; readonly kind: 'status'; readonly text: string; readonly error?: boolean; }
		| { readonly id: string; readonly kind: 'group'; readonly label?: string; readonly disclosure?: boolean; readonly initiallyExpanded?: boolean; readonly hidden?: boolean; }
		| { readonly id: string; readonly kind: 'table'; readonly label: string; readonly columns: readonly string[]; readonly rows: readonly { readonly id: string; readonly cells: readonly ManagementTableCell[]; }[]; readonly enabled: boolean; }
		| {
			readonly id: string;
			readonly kind: 'checkboxList';
			readonly label: string;
			readonly enabled: boolean;
			readonly options: readonly { readonly id: string; readonly label: string; readonly checked: boolean; }[];
			readonly setChecked: (id: string, checked: boolean) => void;
		}
		| {
			readonly id: string;
			readonly kind: 'secret';
			readonly label: string;
			readonly ariaLabel: string;
			readonly placeholder: string;
			readonly enabled: boolean;
		} & ({
			/** Keep a new credential in the form until the user submits it. */
			readonly draft: true;
			readonly onEdit: (value: string) => void;
		} | {
			readonly draft?: false;
			readonly configured: boolean;
			readonly onEdit?: () => void;
			readonly save: (value: string) => Promise<void>;
			readonly afterSave?: () => Promise<void>;
			readonly reportError: (error: unknown, committed: boolean) => string;
		})
		| { readonly id: string; readonly kind: 'progress'; readonly label: string; readonly value?: number; readonly hidden?: boolean; }
		| { readonly id: string; readonly kind: 'report'; readonly label: string; readonly blocks: readonly ManagementReportBlock[]; }
		| { readonly id: string; readonly kind: 'list'; readonly label: string; readonly rows: readonly ManagementFormListRow[]; readonly searchRows?: readonly ManagementFormListRow[]; readonly projectRows?: boolean; readonly showTitle?: boolean; readonly actionsEnabled?: boolean; }
		| { readonly id: string; readonly kind: 'details'; readonly label: string; readonly expandedLabel?: string; readonly lines: readonly string[]; }
		| {
			readonly id: string;
			readonly kind: 'breakdown';
			readonly label: string;
			readonly total?: string;
			readonly entries: readonly { readonly label: string; readonly value: string; readonly weight: number; }[];
		}
		| { readonly id: string; readonly kind: 'boolean'; readonly label: string; readonly value: boolean; readonly enabled: boolean; readonly busy?: boolean; readonly hidden?: boolean; readonly presentation?: 'heading'; readonly setValue: (value: boolean) => void; }
		| { readonly id: string; readonly kind: 'tabs'; readonly placement?: 'content'; readonly label: string; readonly value: string; readonly options: readonly { readonly id: string; readonly label: string; readonly ariaDescription?: string; readonly tooltip?: string; }[]; readonly setValue: (value: string) => void; }
		| { readonly id: string; readonly kind: 'headingMenu'; readonly checked?: boolean; readonly textOnly?: boolean; readonly label: string; readonly icon?: Icon; readonly actions: readonly IAction[]; readonly hidden?: boolean; }
		| {
			readonly id: string;
			readonly kind: 'text';
			readonly label: string;
			readonly value: string;
			readonly placeholder: string;
			readonly enabled: boolean;
			readonly multiline?: boolean;
			readonly validationMessage?: string;
			readonly inputType?: 'number' | 'search';
			readonly headingSearch?: {
				readonly atMenuId?: string;
				readonly token?: { readonly label: string; readonly removeLabel: string; readonly remove: () => void; };
				readonly clear: () => void;
			};
			readonly help?: { readonly label: string; readonly content: string; };
			readonly onEdit?: (value: string) => void;
			/** Commit when leaving a modified field, or on Enter in a single-line field. */
			readonly commitOnChange?: boolean;
			readonly setValue: (value: string) => void;
		}
		| { readonly id: string; readonly kind: 'select'; readonly label: string; readonly value: string | undefined; readonly options: readonly { readonly value: string; readonly label: string; readonly separatorBefore?: boolean; }[]; readonly enabled: boolean; readonly setValue: (value: string) => void; }
		| { readonly id: string; readonly kind: 'menu'; readonly label: string; readonly value: string; readonly valueLabel: string; readonly valueDescription?: string; readonly options: readonly ManagementMenuOption[]; readonly enabled: boolean; readonly setValue: (value: string) => void; }
		| {
			readonly id: string;
			readonly kind: 'action';
			readonly label: string;
			readonly actionLabel?: string;
			readonly valueLabel?: string;
			readonly ariaLabel?: string;
			readonly ariaDescription?: string;
			readonly hasPopup?: 'dialog';
			readonly enabled: boolean;
			readonly hidden?: boolean;
			readonly presentation?: 'setting' | 'inline' | 'heading';
			readonly tone?: 'danger' | 'quiet' | 'primary';
			readonly icon?: Icon;
			readonly iconOnly?: boolean;
			/** Keep the accessible name when the editor toolbar hides the caption. */
			readonly collapseToIcon?: boolean;
			readonly confirm?: () => Promise<boolean>;
			readonly commitFields?: readonly string[];
			readonly run: () => Promise<void>;
		});
