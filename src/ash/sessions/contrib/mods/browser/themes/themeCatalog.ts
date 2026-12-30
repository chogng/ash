import { StringSHA1 } from '../../../../../base/common/hash.js';
import { localize } from '../../../../../nls.js';
import type { SlashCommandParameter, SlashCommandValues } from '../../../../../workbench/contrib/chat/common/slashCommandParameters.js';
import { isSceneCoverage, type SceneCoverage } from '../../../../../workbench/services/extensions/common/modArtwork.js';
import type { ProjectScope, ProjectSummary } from '../../../../../platform/projects/common/projectService.js';
import { StorageScope, StorageTarget, type IStorageService } from '../../../../../platform/storage/common/storage.js';
import { parseThemeRecipe, validThemeName, type ThemeRecipe, type ThemeScope } from './themeRecipe.js';

const recipePrefix = 'recipe/';
const itemPrefix = 'sessions.themeLibrary.';

export function storedRecipe(value: string | undefined): ThemeRecipe | undefined {
	return value?.startsWith(recipePrefix) ? parseThemeRecipe(value.slice(recipePrefix.length)) : undefined;
}

// Scope is a suggestion for the first preview, not part of a theme's identity.
export function recipeId(recipe: ThemeRecipe): string {
	return recipePrefix + JSON.stringify({ ...recipe, scope: 'global' });
}

// A recipe keeps its identity across renames. A deleted entry only retains the
// fingerprint so rendering a historical reply will not import the artwork again.
function itemKey(id: string): string {
	const fingerprint = new StringSHA1();
	fingerprint.update(id);
	return itemPrefix + fingerprint.digest();
}

interface PersonalTheme {
	readonly id: string;
	readonly name: string;
	readonly added: number;
}

export class ThemeLibrary {
	constructor(private readonly storage: IStorageService) { }

	static isEntry(key: string): boolean {
		return key.startsWith(itemPrefix);
	}

	has(id: string): boolean {
		return !!this.storage.get(itemKey(id), StorageScope.PROFILE);
	}

	private entry(key: string): PersonalTheme | undefined {
		const raw = this.storage.get(key, StorageScope.PROFILE);
		if (!raw) return undefined;
		try {
			const { id, name, added } = JSON.parse(raw);
			if (typeof id === 'string' && storedRecipe(id) && itemKey(id) === key
				&& typeof name === 'string' && validThemeName(name) && Number.isFinite(added)) return { id, name, added };
		} catch { /* A damaged item should not hide the rest of the library. */ }
		return undefined;
	}

	get(id: string): PersonalTheme | undefined {
		return this.entry(itemKey(id));
	}

	read(): PersonalTheme[] {
		const entries: PersonalTheme[] = [];
		for (const key of this.storage.keys(StorageScope.PROFILE, StorageTarget.MACHINE)) {
			if (!key.startsWith(itemPrefix)) continue;
			const entry = this.entry(key);
			if (entry) entries.push(entry);
		}
		return entries.sort((a, b) => b.added - a.added);
	}

	add(ids: readonly string[], restore = false): void {
		const added = Date.now();
		for (const [index, id] of ids.entries()) {
			const recipe = storedRecipe(id);
			if (!recipe) continue;
			const key = itemKey(id);
			const previous = this.storage.get(key, StorageScope.PROFILE);
			if (previous !== undefined && !(restore && previous === '')) continue;
			this.store(key, { id, name: recipe.name, added: added - index });
		}
	}

	rename(id: string, name: string): void {
		const entry = this.get(id);
		if (entry && validThemeName(name)) this.store(itemKey(id), { ...entry, name: name.trim() });
	}

	remove(id: string): void {
		this.store(itemKey(id), undefined);
	}

	private store(key: string, entry: PersonalTheme | undefined): void {
		this.storage.store(key, entry ? JSON.stringify(entry) : '', StorageScope.PROFILE, StorageTarget.MACHINE);
	}
}

/** An empty id disables the background. An absent selection inherits the entire parent preference. */
export interface SceneSelection {
	readonly id: string;
	readonly coverage?: SceneCoverage;
}

export type CoverageChoice = SceneCoverage | 'default';

/** Keep a saved override when reselecting the same theme. New themes start with their own default. */
export function selectScene(id: string | undefined, previous: SceneSelection | undefined, choice?: CoverageChoice): SceneSelection | undefined {
	if (id === undefined) return undefined;
	if (!id) return { id: '' };
	const coverage = choice ?? (previous?.id === id ? previous.coverage : undefined);
	return { id, coverage: coverage === 'default' ? undefined : coverage };
}

// Keep the override with the selected id so a scope change is one write and never changes library identity.
export function encodeScene({ id, coverage }: SceneSelection): string {
	return id ? (coverage ?? 'default') + ':' + id : '';
}

export function storedScene(value: string | undefined): SceneSelection | undefined {
	if (value === undefined) return undefined;
	if (!value) return { id: '' };
	const separator = value.indexOf(':');
	if (separator < 0 || separator === value.length - 1) return undefined;
	const coverage = value.slice(0, separator);
	if (coverage !== 'default' && !isSceneCoverage(coverage)) return undefined;
	return selectScene(value.slice(separator + 1), undefined, coverage);
}

export function resolveScene(project: SceneSelection | undefined, mode: SceneSelection | undefined, global: SceneSelection): SceneSelection {
	return project ?? mode ?? global;
}

type ThemeCommand = { readonly error: 'theme' | 'project' | 'ambiguous' | 'arguments'; }
	| { readonly scope: ThemeScope; readonly project?: string; readonly value: string | undefined; readonly coverage?: CoverageChoice; };

export interface ThemeChoice {
	readonly id: string;
	readonly key: string;
	readonly label: string;
}

export function normalizeThemeName(text: string): string {
	return text.trim().replace(/\s+/gu, ' ').toLowerCase();
}

const themeCommands = ['off', 'inherit'];
function reserved(name: string): boolean {
	return themeCommands.includes(normalizeThemeName(name));
}

export function themeMode(value: string | undefined): ProjectScope | undefined {
	const mode = value?.toLowerCase();
	return mode === 'chat' || mode === 'code' ? mode : undefined;
}

export function themeParameters(themes: () => readonly string[], projects: (mode?: ProjectScope) => Promise<readonly string[]>): readonly SlashCommandParameter[] {
	const allowOption = (values: SlashCommandValues) => !!values.theme && !values.scope;
	return [
		{
			name: 'theme', description: localize('sessions.scene.themeArgument', 'Theme'),
			choices: () => [...themes().filter(name => !reserved(name)), ...themeCommands],
			matchesUnquoted: name => reserved(name) || themes().some(theme => normalizeThemeName(theme) === normalizeThemeName(name)),
		},
		{
			name: 'scope', description: localize('sessions.scene.scope', 'Apply to'), rest: true,
			suggestWhen: values => !values.mode && !values.project,
			choices: async () => ['global', 'chat', 'code',
				...(await projects()).map(name => /^(chat|code|global|@.*)$/iu.test(name) ? '@' + name : name)],
		},
		{
			name: 'project', kind: 'option', description: localize('sessions.scene.projectArgument', 'Project name'),
			choices: values => projects(themeMode(values.mode)), suggestWhen: allowOption,
		},
		{ name: 'mode', kind: 'option', description: localize('sessions.scene.modeArgument', 'Chat or Code'), choices: ['chat', 'code'], suggestWhen: allowOption },
		{
			name: 'coverage', kind: 'option', description: localize('sessions.scene.coverage', 'Background coverage'),
			choices: ['content', 'window', 'default'],
			suggestWhen: values => !!values.theme && !reserved(values.theme),
		},
	];
}

/** Match the longest full theme name first, so both names can contain spaces. */
export function resolveThemeCommand(parsed: SlashCommandValues | undefined, scenes: readonly ThemeChoice[], projects: readonly Pick<ProjectSummary, 'id' | 'name' | 'archived'>[]): ThemeCommand {
	if (!parsed?.theme) return { error: 'arguments' };
	const mode = themeMode(parsed.mode);
	if (parsed.mode !== undefined && !mode) return { error: 'arguments' };
	const project = parsed.project && normalizeThemeName(parsed.project);
	const input = normalizeThemeName([parsed.theme, parsed.scope].filter(Boolean).join(' '));
	const candidates = new Map<string, Set<string | undefined>>();
	const add = (name: string, value: string | undefined) => {
		const key = normalizeThemeName(name);
		if (!key || (input !== key && (mode || project || !input.startsWith(key + ' ')))) return;
		const matches = candidates.get(key) ?? new Set();
		matches.add(value);
		candidates.set(key, matches);
	};
	add('off', '');
	add('inherit', undefined);
	for (const scene of scenes) {
		if (!reserved(scene.label)) add(scene.label, scene.id);
		if (!reserved(scene.key)) add(scene.key, scene.id);
	}
	const name = [...candidates.keys()].sort((a, b) => b.length - a.length)[0];
	if (!name) return { error: 'theme' };
	const values = candidates.get(name)!;
	if (values.size !== 1) return { error: 'ambiguous' };
	const [value] = values;
	const coverage = parsed.coverage?.toLowerCase();
	if (coverage !== undefined && (!value || coverage !== 'default' && !isSceneCoverage(coverage))) return { error: 'arguments' };
	const override = coverage ? { coverage } as const : {};
	const suffix = input.slice(name.length).trim();
	if (!project) {
		if (mode) return { scope: mode, value, ...override };
		if (!suffix || suffix === 'global') return { scope: 'global', value: value ?? '', ...override };
		if (suffix === 'chat' || suffix === 'code') return { scope: suffix, value, ...override };
	}
	const projectName = project ?? suffix.replace(/^@/u, '');
	const matches = projects.filter(project => !project.archived && normalizeThemeName(project.name) === projectName);
	if (matches.length !== 1) return { error: matches.length ? 'ambiguous' : 'project' };
	return { scope: mode ? `project-${mode}` : 'project', project: matches[0].id, value, ...override };
}
