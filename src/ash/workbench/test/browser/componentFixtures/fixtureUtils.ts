import type { DisposableStore } from '../../../../base/common/lifecycle.js';
import { darkColorTheme, lightColorTheme, highContrastDarkColorTheme, highContrastLightColorTheme } from '../../../../platform/theme/common/colorTheme.js';
import type { IColorTheme } from '../../../../platform/theme/common/themeService.js';

export interface ComponentFixtureContext {
	readonly parameters?: URLSearchParams;
	readonly container: HTMLElement;
	readonly disposableStore: DisposableStore;
	readonly theme: IColorTheme;
}

export type FixtureControls = Readonly<Record<string, boolean | readonly [string, ...string[]]>>;

interface ComponentFixture {
	readonly description?: string;
	readonly source?: string;
	readonly keyboard?: string;
	readonly playground?: {
		readonly controls: FixtureControls;
		readonly example: (parameters: URLSearchParams) => string;
		readonly mount: (context: ComponentFixtureContext) => void;
	};
	readonly labels?: readonly string[];
	readonly render: (context: ComponentFixtureContext) => readonly HTMLElement[] | Promise<readonly HTMLElement[]>;
}

export interface ThemedFixture extends ComponentFixture {
	readonly id: string;
	readonly name: string;
	readonly theme: IColorTheme;
}

/** Marks actual component roots for computed-style and screenshot sampling. */
export function defineComponentFixture(options: ComponentFixture): ComponentFixture {
	return {
		...options,
		render: async context => {
			const roots = await options.render(context);
			if (!roots.length) throw new Error('A component fixture must expose at least one rendered root');
			for (const [index, root] of roots.entries()) {
				if (!root.isConnected || root.ownerDocument !== context.container.ownerDocument) throw new Error('Fixture roots must belong to the rendered document');
				root.dataset.fixtureTarget = String(index);
			}
			return roots;
		},
	};
}

/** Expands each named scenario across all four product color schemes. */
export function defineThemedFixtureGroup(options: { readonly path: string; }, scenarios: Readonly<Record<string, ComponentFixture>>): readonly ThemedFixture[] {
	return Object.entries(scenarios).flatMap(([name, fixture]) =>
		[darkColorTheme, lightColorTheme, highContrastDarkColorTheme, highContrastLightColorTheme].map(theme => ({
			...fixture, id: `${options.path}${name}/${theme.id}`, name, theme,
		})));
}

/** Only declared choices can enter a fixture or its copyable example through a shared URL. */
export function controlValue(control: FixtureControls[string], requested: string | null): string | boolean {
	if (typeof control === 'boolean') return requested === 'true' || requested === 'false' ? requested === 'true' : control;
	return requested !== null && control.includes(requested) ? requested : control[0];
}

type ControlValues<T extends FixtureControls> = {
	readonly [K in keyof T]: T[K] extends readonly string[] ? T[K][number] : boolean;
};

/** A fresh preview and its usage example share the same typed, validated options. */
export function definePlayground<const T extends FixtureControls>(options: {
	readonly source: string;
	readonly description: string;
	readonly keyboard?: string;
	readonly controls: T;
	readonly create: (values: ControlValues<T>) => {
		readonly example: string;
		readonly mount: (context: ComponentFixtureContext) => void;
	};
}): ComponentFixture {
	const { controls, create, ...docs } = options;
	const configure = (parameters?: URLSearchParams) => create(Object.fromEntries(
		Object.entries(controls).map(([key, control]) => [key, controlValue(control, parameters?.get(key) ?? null)]),
	) as ControlValues<T>);
	const mount = (context: ComponentFixtureContext) => configure(context.parameters).mount(context);
	return defineComponentFixture({
		...docs,
		playground: { controls, example: parameters => configure(parameters).example, mount },
		render: context => {
			mount(context);
			return [context.container];
		},
	});
}
