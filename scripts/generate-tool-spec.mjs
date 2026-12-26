// Regenerate the parameter reference from the schema used by the App Server.
// The current tool table owns the grouping, short Chinese definitions and links.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const root = fileURLToPath(new URL('../', import.meta.url));
const catalog = readFileSync(root + 'docs/tools/tool-catalog.md', 'utf8');
const plan = readFileSync(root + 'docs/tools/tool-plan.md', 'utf8');
const path = root + 'docs/agent-tools-spec.md';
const previous = readFileSync(path, 'utf8');
const check = process.argv[2] === '--check';
if (process.argv.length !== (check ? 3 : 2)) {
	throw new Error('Usage: node scripts/generate-tool-spec.mjs [--check]');
}

const definitions = parse(execFileSync('just', ['export-built-in-tools'], {
	cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
}));
const remaining = new Map(definitions.map(tool => [tool.name, tool]));
if (remaining.size !== definitions.length) {
	throw new Error('Duplicate tool in App Server export');
}

// A proposal becomes a modification once its name exists in the native catalog.
const changes = new Set();
for (const section of plan.split(/^## /m)) {
	if (section.startsWith('拟新增的工具\n')) {
		for (const [, name] of section.matchAll(/^\|\s*`([\w-]+)`\s*\|/gm)) {
			if (remaining.has(name)) {
				throw new Error('Proposed addition is already exported: ' + name);
			}
		}
	}
	if (section.startsWith('拟修改的工具\n')) {
		for (const [, name] of section.matchAll(/^\|\s*\[`([\w-]+)`\]/gm)) {
			if (!remaining.has(name)) {
				throw new Error('Proposed modification has no current definition: ' + name);
			}
			changes.add(name);
		}
	}
}

function signature(schema, indent = '') {
	const { type, properties, required = [], additionalProperties, items, anyOf,
		enum: choices, title, description, ...constraints } = schema;
	const limits = Object.entries(constraints).map(([key, value]) => key + '=' + JSON.stringify(value));
	const suffix = limits.length ? '  (' + limits.join(', ') + ')' : '';
	if (anyOf) {
		return anyOf.map(branch => signature(branch, indent)).join(' | ') + suffix;
	}
	if (choices) {
		return choices.map(value => JSON.stringify(value)).join(' | ') + suffix;
	}
	const types = Array.isArray(type) ? type : [type];
	const result = types.map(kind => {
		if (kind === 'array') {
			return 'array<' + signature(items, indent) + '>';
		}
		if (kind !== 'object') {
			return kind;
		}
		if (additionalProperties === true) {
			return 'object (additionalProperties=true)';
		}
		if (additionalProperties !== false) {
			throw new Error('Unexpected open schema: ' + JSON.stringify(schema));
		}
		// Put the discriminator before the potentially long body of each variant.
		const fields = Object.keys(properties).sort((a, b) =>
			Number(!!properties[b].enum) - Number(!!properties[a].enum));
		if (!fields.length) {
			return '{}';
		}
		const inner = indent + '  ';
		return '{\n' + fields.map(key => {
			const optional = required.includes(key) ? '' : '?';
			return inner + key + optional + ': ' + signature(properties[key], inner);
		}).join('\n') + '\n' + indent + '}';
	});
	return result.join(' | ') + suffix;
}

function* parameterNotes(schema, fieldPath = '') {
	// Skip the generic App Tools placeholder, keeping specific parameter guidance.
	const key = fieldPath.split('.').at(-1);
	if (schema.description && !schema.description.startsWith(key + ' for this operation;')) {
		yield fieldPath + ': ' + schema.description;
	}
	for (const [name, field] of Object.entries(schema.properties ?? {})) {
		yield* parameterNotes(field, fieldPath ? fieldPath + '.' + name : name);
	}
	if (schema.items) {
		yield* parameterNotes(schema.items, fieldPath + '[]');
	}
	for (const branch of schema.anyOf ?? []) {
		const tag = branch.properties?.type?.enum?.[0];
		yield* parameterNotes(branch, tag ? fieldPath + '[' + tag + ']' : fieldPath);
	}
}

function render(tool, purpose, notes) {
	const { name, description, parameters, strict } = tool;
	const fields = [...parameterNotes(parameters)].join('\n');
	const details = [description, fields].filter(Boolean).join('\n\n');
	const proposal = changes.has(name) ? ' [查看现有差异与修改建议](tools/tool-plan.md#拟修改的工具)' : '';
	return [
		'#### `' + name + '`',
		purpose + '。' + notes + '。' + proposal,
		'```text\n' + signature(parameters) + '\n```',
		'<details>\n<summary>模型说明（strict=' + strict + '）</summary>',
		'```text\n' + details + '\n```',
		'</details>',
	].join('\n\n');
}

const sections = [];
for (const group of catalog.split(/^## /m).slice(1)) {
	const rows = group.matchAll(/^\|\s*\[`([\w-]+)`\]\(\.\.\/agent-tools-spec\.md#\1\)\s*\|([^|]+)\|([^|]+)\|$/gm);
	const tools = [];
	for (const [, name, purpose, notes] of rows) {
		const tool = remaining.get(name);
		if (!tool) {
			throw new Error('Unknown or duplicate tool in current table: ' + name);
		}
		tools.push(render(tool, purpose.trim(), notes.trim()));
		remaining.delete(name);
	}
	if (tools.length) {
		sections.push('### ' + group.split('\n')[0], ...tools);
	}
}
if (remaining.size) {
	throw new Error('Missing tool or invalid link in current table: ' + [...remaining.keys()].join(', '));
}
if (!catalog.includes('**' + definitions.length + ' 个内置工具定义**')) {
	throw new Error('Update the current tool count to ' + definitions.length);
}

const marker = '<!-- Generated by scripts/generate-tool-spec.mjs -->';
const [intro, generated] = previous.split(marker);
if (generated === undefined) {
	throw new Error('Missing generation marker in ' + path);
}
const next = intro + marker + '\n\n' + sections.join('\n\n') + '\n';
if (check && next !== previous) {
	throw new Error('Tool reference is stale. Run node scripts/generate-tool-spec.mjs');
}
if (!check && next !== previous) {
	writeFileSync(path, next);
}
console.log(definitions.length + ' tool definitions ' + (check ? 'verified' : 'rendered'));
