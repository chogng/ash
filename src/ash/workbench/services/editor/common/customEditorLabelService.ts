import { Emitter, type Event } from '../../../../base/common/event.js';
import { parse, type ParsedPattern } from '../../../../base/common/glob.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { LRUCache } from '../../../../base/common/map.js';
import { Schemas } from '../../../../base/common/network.js';
import { posix } from '../../../../base/common/path.js';
import { basename, dirname } from '../../../../base/common/resources.js';
import type { URI } from '../../../../base/common/uri.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import { isRemoteResource } from '../../../../platform/remote/common/remote.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import type { IResourceEditorInput } from '../../../common/editor.js';
import { EditorCustomLabelsEnabledConfiguration, EditorCustomLabelsPatternsConfiguration } from '../../../common/configuration.js';

export const ICustomEditorLabelService = createServiceIdentifier<ICustomEditorLabelService>('customEditorLabelService');

export interface ICustomEditorLabelService {
	readonly _serviceBrand: undefined;
	readonly onDidChange: Event<void>;
	getName(resource: URI): string | undefined;
}

/** File pickers may supply the basename explicitly. Preserve titles chosen by other editors. */
export function getCustomEditorLabel(input: IResourceEditorInput, labels: ICustomEditorLabelService): string | undefined {
	const { resource } = input;
	if (resource.scheme !== Schemas.file && !isRemoteResource(resource)) return undefined;
	const name = labels.getName(resource);
	if (!name) return undefined;
	const title = input.label?.trim();
	return !title || title === basename(resource) ? name : undefined;
}

interface LabelRule {
	readonly matches: ParsedPattern;
	readonly absolute: boolean;
	readonly weight: number;
	readonly template: string;
}

function compileRules(patterns: Record<string, string>): LabelRule[] {
	const rules: LabelRule[] = [];
	for (const [key, template] of Object.entries(patterns)) {
		if (!key || !template.trim()) continue;
		const pattern = key.replaceAll('\\', '/').toLowerCase();
		let weight = 0;
		for (const part of pattern.split('/')) {
			if (part) weight += part === '**' ? 1 : part === '*' ? 10 : /[*?]/.test(part) ? 50 : 100;
		}
		try {
			rules.push({ matches: parse(pattern), absolute: posix.isAbsolute(pattern), weight, template });
		} catch (error) {
			// An invalid character range in one glob must not disable the other labels.
			if (!(error instanceof SyntaxError)) throw error;
		}
	}
	return rules.sort((a, b) => b.weight - a.weight);
}

function formatLabel(template: string, path: string): string {
	const folders = path.split('/').filter(Boolean);
	const base = folders.pop() ?? '';
	const stem = /^\.*[^.]*/.exec(base)![0];
	const extension = base.slice(stem.length + 1);
	return template.replace(/\$\{(filename|dirname|extname)(?:\(([+-]?\d+)\))?\}/g, (token, name, index) => {
		if (name === 'filename') return index === undefined && stem ? stem : token;
		if (name === 'extname' && index === undefined) return extension || token;
		const segments = name === 'dirname' ? folders : extension.split('.');
		// Zero counts from the last segment, while -1 counts from the first.
		return segments.at(-1 - Number(index ?? 0)) || token;
	});
}

export class CustomEditorLabelService extends Disposable implements ICustomEditorLabelService {
	declare readonly _serviceBrand: undefined;
	private readonly changed = this._register(new Emitter<void>());
	readonly onDidChange = this.changed.event;
	private readonly cache = new LRUCache<string, string | null>(1000);
	private rules: LabelRule[] = [];

	constructor(
		@IConfigurationService private readonly configuration: IConfigurationService,
		@IWorkspaceContextService private readonly workspace: IWorkspaceContextService,
	) {
		super();
		this.updateRules();
		this._register(configuration.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(EditorCustomLabelsEnabledConfiguration) || event.affectsConfiguration(EditorCustomLabelsPatternsConfiguration)) {
				this.updateRules();
				this.changed.fire();
			}
		}));
		this._register(workspace.onDidChangeWorkspace(() => {
			this.cache.clear();
			if (this.rules.length) this.changed.fire();
		}));
	}

	private updateRules(): void {
		this.cache.clear();
		this.rules = this.configuration.getValue<boolean>(EditorCustomLabelsEnabledConfiguration)
			? compileRules(this.configuration.getValue(EditorCustomLabelsPatternsConfiguration))
			: [];
	}

	getName(resource: URI): string | undefined {
		if (!this.rules.length) return undefined;
		const key = resource.toString();
		const cached = this.cache.get(key);
		if (cached !== undefined) return cached ?? undefined;

		const root = this.workspace.getWorkspaceFolder(resource);
		const relative = root ? posix.relative(dirname(root.uri).path, resource.path) : resource.path;
		const absolutePath = resource.path.toLowerCase();
		const relativePath = relative.toLowerCase();
		const rule = this.rules.find(rule => rule.matches(rule.absolute ? absolutePath : relativePath));
		const label = rule ? formatLabel(rule.template, rule.absolute ? resource.path : relative) : undefined;
		this.cache.set(key, label ?? null);
		return label;
	}
}

registerSingleton(ICustomEditorLabelService, CustomEditorLabelService, InstantiationType.Delayed);
