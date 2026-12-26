import { localize } from '../../../../nls.js';
import type { SkillDescriptor, SkillReference } from '../../../../platform/agentHost/common/appServerApi.js';
import type { SkillSelectorDefinition } from '../../../services/chat/common/chatService.js';

const SKILL_NAME = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;
const SKILL_TOKEN = /(^|\s)\$([a-z0-9](?:[a-z0-9-]*[a-z0-9])?)(?=\s|$)/g;

function builtInPresentation(skill: SkillDescriptor): Pick<SkillSelectorDefinition, 'visibility' | 'displayName'> {
	if (skill.sourceKind !== 'builtIn') return {};
	const visibility = skill.metadata?.['composer-visibility'];
	if (visibility === 'hidden') return { visibility };
	if (visibility === 'ide') {
		return { visibility, displayName: skill.id.name === 'ash-extension-development' ? localize('chat.skills.extensionDevelopment', 'Develop an extension') : undefined };
	}
	// GitHub's guide is synchronized verbatim from the external package.
	if (skill.id.name === 'github-workflow') return { visibility: 'github', displayName: localize('chat.skills.github', 'GitHub workflow') };
	if (skill.id.name === 'code-review') return { displayName: localize('chat.skills.codeReview', 'Code review') };
	return {};
}

/** A text selector must resolve to one enabled, compatible, source-qualified revision. */
export function toSkillSelectors(skills: readonly SkillDescriptor[]): readonly SkillSelectorDefinition[] {
	const available = skills.filter(skill => skill.enabled && skill.compatible);
	const counts = new Map<string, number>();
	for (const skill of available) counts.set(skill.id.name, (counts.get(skill.id.name) ?? 0) + 1);
	return available.filter(skill => counts.get(skill.id.name) === 1).map<SkillSelectorDefinition>(skill => ({
		...builtInPresentation(skill),
		name: skill.id.name,
		description: skill.description,
		source: skill.id.source,
		skill: { id: { ...skill.id }, version: { type: 'pinnedDigest', digest: skill.contentDigest } },
	}));
}

/** Owns the enabled Skill snapshot shared by `$` completion and Turn submission. */
export class SkillSelectorCatalog {
	private entriesByName: ReadonlyMap<string, SkillSelectorDefinition> = new Map();
	private entries: readonly SkillSelectorDefinition[] = Object.freeze([]);

	constructor(private readonly available: (context: 'ide' | 'github') => boolean = () => false) { }

	public setSkills(skills: readonly SkillSelectorDefinition[]): void {
		const entriesByName = new Map<string, SkillSelectorDefinition>();
		const entries = skills.map(skill => {
			if (!SKILL_NAME.test(skill.name)) {
				throw new TypeError(`Invalid Skill name: ${skill.name}`);
			}
			if (!skill.description.trim()) {
				throw new TypeError(`Skill $${skill.name} requires a description`);
			}
			if (entriesByName.has(skill.name)) {
				throw new RangeError(`Duplicate Skill selector name: $${skill.name}`);
			}
			const entry = Object.freeze({ ...skill });
			entriesByName.set(entry.name, entry);
			return entry;
		});
		this.entriesByName = entriesByName;
		this.entries = Object.freeze(entries);
	}

	private visible(skill: SkillSelectorDefinition): boolean {
		return !skill.visibility || (skill.visibility !== 'hidden' && this.available(skill.visibility));
	}

	public suggestionFor(reference: SkillReference): SkillSelectorDefinition | undefined {
		const entry = this.entriesByName.get(reference.id.name);
		return entry && entry.skill.id.source === reference.id.source && this.visible(entry) ? entry : undefined;
	}

	public matching(prefix: string): readonly SkillSelectorDefinition[] {
		return this.entries.filter(skill => skill.name.startsWith(prefix) && this.visible(skill));
	}

	public referencesIn(text: string, captured: readonly SkillReference[] = []): readonly SkillReference[] {
		const references: SkillReference[] = [];
		const selectedNames = new Set<string>();
		for (const match of text.matchAll(SKILL_TOKEN)) {
			const name = match[2]!;
			if (selectedNames.has(name)) {
				continue;
			}
			const reference = captured.find(reference => reference.id.name === name) ?? this.entriesByName.get(name)?.skill;
			if (!reference) {
				continue;
			}
			selectedNames.add(name);
			references.push(reference);
		}
		return Object.freeze(references);
	}
}
