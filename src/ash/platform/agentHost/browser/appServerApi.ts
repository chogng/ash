import { localize } from '../../../nls.js';
import { OperatingSystem } from '../../../base/common/platform.js';
import type { IAppServerApi, IAppServerConnectionRecovery, IAppServerSkillApi, IAppServerHookApi, HookSource, IResourceApi, IServerEventApi, SkillCatalog, SkillDescriptor, SkillPackageRelease, ResourceMetadataResult } from '../common/appServerApi.js';
import { createAppServerExtensionManagementApi } from '../../extensionManagement/browser/extensionManagementApi.js';
import { Event } from '../../../base/common/event.js';
import { CancellationError } from '../../../base/common/errors.js';
import { generateUuid } from '../../../base/common/uuid.js';
import { decodeBase64, VSBuffer } from '../../../base/common/buffer.js';
import { throwIfCancelled } from '../../../base/common/cancellation.js';
import { inertSubscription, type UnavailableOperation } from '../../agentHost/browser/disconnectedAppServer.js';
import type { AppServerProtocolClient } from './appServerProtocolClient.js';
import { APP_SERVER_METHODS, type SkillDto, type SkillListResult } from '../../../../../.build/protocol/typescript/index.js';
import { appServerRequest, voidResult } from './appServerRequest.js';

export function createDisconnectedAppServerApi(unavailable: UnavailableOperation, isAvailable = false): IAppServerApi {
	return {
		_serviceBrand: undefined,
		isAvailable,
		connectionGeneration: 0,
		getConnectionState: () => Promise.resolve('stopped'),
		getSlashCommands: () => unavailable('appServer.getSlashCommands'),
		onConnectionState: inertSubscription,
	};
}

export function createDisconnectedResourceApi(unavailable: UnavailableOperation): IResourceApi {
	return {
		connectionGeneration: 0,
		metadata: () => unavailable('resource.metadata'),
		read: () => unavailable('resource.read'),
		release: () => unavailable('resource.release'),
	};
}

export function createDisconnectedServerEventApi(): IServerEventApi {
	return { _serviceBrand: undefined, subscribe: inertSubscription };
}

export function createAppServerAppServerApi(connection: AppServerProtocolClient, recovery?: IAppServerConnectionRecovery): IAppServerApi {
	return {
		_serviceBrand: undefined,
		isAvailable: true,
		get connectionGeneration() { return connection.generation; },
		recovery,
		agentTools: {
			list: async () => (await appServerRequest(connection, 'agentTools/list', {})).tools,
			update: async (runtime, operation) => (await connection.request(APP_SERVER_METHODS['agentTools/update'], { runtime, operation }, { timeoutMs: 660_000 })).tools,
		},
		get operatingSystem() { return connection.operatingSystem; },
		get userHome() { return connection.userHome; },
		getConnectionState: () => Promise.resolve(connection.state),
		getSlashCommands: () => Promise.resolve(connection.slashCommands),
		onConnectionState: (listener) => connection.onStateChange(listener),
	};
}

export function createAppServerResourceApi(connection: AppServerProtocolClient): IResourceApi {
	return {
		get connectionGeneration() { return connection.generation; },
		metadata: (params) => appServerRequest(connection, 'resource/metadata', params),
		read: (params) => appServerRequest(connection, 'resource/read', params),
		release: (params) => voidResult(appServerRequest(connection, 'resource/release', params)),
	};
}

export function createAppServerServerEventApi(connection: AppServerProtocolClient): IServerEventApi {
	return { _serviceBrand: undefined, subscribe: (listener) => connection.onNotification(listener) };
}

/** Consumes a resource from its opening connection and releases it on every terminal path. */
export async function readAppServerResource(api: IResourceApi, resource: ResourceMetadataResult, maximum: number, signal?: AbortSignal, generation = api.connectionGeneration): Promise<Uint8Array> {
	let failed = false;
	const assertCurrent = () => {
		if (api.connectionGeneration !== generation) throw new Error('Resource belongs to a retired connection');
		if (signal) throwIfCancelled(signal);
	};
	try {
		assertCurrent();
		if (Object.keys(resource).sort().join(',') !== 'mimeType,resourceId,sha256,size' || typeof resource.resourceId !== 'string' || resource.resourceId.length === 0 || resource.resourceId.length > 256 || /[\r\n]/u.test(resource.resourceId) || typeof resource.mimeType !== 'string' || resource.mimeType.length === 0 || resource.mimeType.length > 256 || /[\r\n]/u.test(resource.mimeType)) throw new TypeError('Resource metadata shape is invalid');
		if (!Number.isSafeInteger(resource.size) || resource.size < 0 || resource.size > maximum) throw new TypeError('Resource size exceeds the read limit');
		if (!/^sha256:[0-9a-f]{64}$/u.test(resource.sha256)) throw new TypeError('Resource digest is invalid');
		const chunks: VSBuffer[] = [];
		let offset = 0;
		while (offset < resource.size) {
			assertCurrent();
			const chunk = await api.read({ resourceId: resource.resourceId, offset, maxBytes: Math.min(262_144, resource.size - offset) });
			assertCurrent();
			if (Object.keys(chunk).sort().join(',') !== 'dataBase64,decodedLength,eof,offset,resourceId') throw new TypeError('Resource chunk shape is invalid');
			if (typeof chunk.dataBase64 !== 'string' || chunk.dataBase64.length > 512 * 1024) throw new TypeError('Resource chunk data exceeds the read limit');
			const bytes = decodeBase64(chunk.dataBase64);
			if (chunk.resourceId !== resource.resourceId || chunk.offset !== offset || chunk.decodedLength !== bytes.byteLength || bytes.byteLength === 0 || bytes.byteLength > Math.min(262_144, resource.size - offset)) throw new TypeError('Resource chunk is inconsistent');
			offset += bytes.byteLength;
			if (chunk.eof !== (offset === resource.size)) throw new TypeError('Resource EOF marker is inconsistent');
			chunks.push(bytes);
		}
		const bytes = VSBuffer.concat(chunks).buffer;
		const digest = await globalThis.crypto.subtle.digest('SHA-256', Uint8Array.from(bytes));
		const actual = `sha256:${[...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('')}`;
		if (actual !== resource.sha256) throw new Error('Resource digest does not match its metadata');
		assertCurrent();
		return bytes;
	} catch (error) {
		failed = true;
		throw error;
	} finally {
		// Closing the old connection already releases its resources; never target a replacement.
		if (api.connectionGeneration === generation) {
			try { await api.release({ resourceId: resource.resourceId }); }
			// A failed read keeps its original cause even if the connection also rejects cleanup.
			catch (error) { if (!failed) throw error; }
		}
	}
}

export function createDisconnectedSkillOperations(unavailable: UnavailableOperation): IAppServerSkillApi {
	return { _serviceBrand: undefined, onDidChangeSkills: Event.None, list: () => unavailable('skills.list'), read: () => unavailable('skills.read'), setEnabled: () => unavailable('skills.setEnabled'), registerSource: () => unavailable('skills.registerSource'), readTextResource: () => unavailable('skills.readTextResource') };
}

export function createAppServerSkillOperations(connection: AppServerProtocolClient): IAppServerSkillApi {
	return {
		_serviceBrand: undefined,
		onDidChangeSkills: Event.any(
			(listener, thisArgs) => connection.onNotification(event => { if (event.method === 'skills/changed' || event.method === 'config/changed') listener.call(thisArgs); }),
			(listener, thisArgs) => connection.onStateChange(state => { if (state === 'ready') listener.call(thisArgs); }),
		),
		list: async (reload, sessionId) => normalizeSkillCatalog(await appServerRequest(connection, 'skills/list', { reload, sessionId })),
		read: async (sessionId) => {
			const [config, catalog] = await Promise.all([appServerRequest(connection, 'config/read', {}), appServerRequest(connection, 'skills/list', { reload: 'refresh', sessionId })]);
			return { revision: config.revision, catalog: normalizeSkillCatalog(catalog, connection), diagnostics: catalog.diagnostics.map(entry => ({ source: entry.source, subject: entry.subject ?? undefined, message: entry.message })) };
		},
		readTextResource: async (reference, path, signal, sessionId) => {
			throwIfCancelled(signal);
			const resources = createAppServerResourceApi(connection);
			const generation = resources.connectionGeneration;
			const opened = await appServerRequest(connection, 'skill/resource/open', { sessionId, skillId: reference.id, skillContentDigest: reference.version.digest, path });
			const bytes = await readAppServerResource(resources, opened.resource, 256 * 1024, signal, generation);
			throwIfCancelled(signal);
			if (!opened.resource.mimeType.startsWith('text/')) throw new TypeError('Skill resource is not text');
			return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
		},
		setEnabled: async (skillId, enabled, expectedRevision, sessionId) => {
			await appServerRequest(connection, 'skill/enablement/set', { commandId: generateUuid(), expectedRevision, skillId, enablement: enabled ? 'enabled' : 'disabled', sessionId });
		},
		registerSource: async rootReference => {
			const config = await appServerRequest(connection, 'config/read', {});
			const existing = Object.values(config.skillSources).find(source => source.rootReference === rootReference);
			if (existing?.enablement === 'enabled') return;
			if (existing) {
				await appServerRequest(connection, 'skill/source/enablement/set', {
					commandId: generateUuid(), expectedRevision: config.revision, sourceId: existing.id, enablement: 'enabled',
				});
			} else {
				await appServerRequest(connection, 'skill/source/add', {
					commandId: generateUuid(), expectedRevision: config.revision,
					source: { id: `user:skill-source:customize-${generateUuid()}`, rootReference, enablement: 'enabled' },
				});
			}
		},
	};
}

function normalizeSkillCatalog(catalog: SkillListResult, connection?: AppServerProtocolClient): SkillCatalog {
	if (!Number.isSafeInteger(catalog.generation) || catalog.generation < 0) { throw new TypeError('Skill catalog generation is invalid'); }
	return Object.freeze({
		generation: catalog.generation,
		skills: Object.freeze(catalog.skills.map(skill => normalizeSkill(skill, connection))),
	});
}

/** Only managed catalogs need package attribution. Pin reads to this host across session switches. */
function skillPackage(connection: AppServerProtocolClient, { id: { source, name }, sourceKind }: SkillDto): SkillDescriptor['package'] {
	if (sourceKind !== 'plugin' && sourceKind !== 'extensions') { return undefined; }
	// The exact source ID follows PluginSkillRoot::source_id.
	const prefix = sourceKind === 'plugin' ? 'plugin-' : 'extension_packages-';
	const suffix = `:skill-source:${name}`;
	if (!source.startsWith(prefix) || !source.endsWith(suffix)) { return undefined; }
	const id = source.slice(prefix.length, -suffix.length);
	if (!id) { return undefined; }
	const generation = connection.generation;
	return Object.freeze({
		id,
		async loadRelease(): Promise<SkillPackageRelease | undefined> {
			if (connection.generation !== generation) { return undefined; }
			if (sourceKind === 'plugin') {
				const { packages } = await appServerRequest(connection, 'plugin/list', {});
				const plugin = packages.find(entry => entry.effective && entry.id === id);
				if (!plugin || connection.generation !== generation) { return undefined; }
				return { developer: plugin.developer, version: plugin.version, updatedAt: plugin.updatedAt };
			}
			const extensions = createAppServerExtensionManagementApi(connection);
			const { packages } = await extensions.listInstalled();
			const installed = packages.find(entry => entry.state === 'installed' && entry.package.id === id
				&& entry.capabilities.some(capability => capability.kind === 'skill' && capability.id === name));
			if (!installed || connection.generation !== generation) { return undefined; }
			const { version, digest } = installed.package;
			const listing = await extensions.get({ packageId: id, version }).catch(() => undefined);
			if (connection.generation !== generation) { return undefined; }
			const local = { version, installedSizeBytes: installed.installedSizeBytes };
			if (!listing || listing.package.id !== id || listing.package.version !== version || listing.package.digest !== digest) { return local; }
			return {
				...local, developer: listing.developer, updatedAt: listing.updatedAt,
				...(listing.source === 'offline' && { offline: true }),
			};
		},
	});
}

function normalizeSkill(skill: SkillDto, connection: AppServerProtocolClient | undefined): SkillDescriptor {
	const source = boundedText(skill.id.source, 'Skill source', 256);
	const name = boundedText(skill.id.name, 'Skill name', 64);
	const description = boundedText(skill.description, 'Skill description', 1024);
	const metadata = Object.entries(skill.metadata ?? {});
	if (metadata.length > 64 || metadata.some(([key, value]) => !key || [...key].length > 128 || [...value].length > 1024)) {
		throw new TypeError('Skill metadata is invalid');
	}
	const contentDigest = boundedText(skill.contentDigest, 'Skill digest', 96);
	const owner = connection && skillPackage(connection, skill);
	return Object.freeze({
		id: Object.freeze({ source, name }), sourceKind: skill.sourceKind, description,
		...(skill.firstInstalledAt !== undefined && { firstInstalledAt: skill.firstInstalledAt }),
		...(owner && { package: owner }),
		metadata: Object.freeze(Object.fromEntries(metadata)), contentDigest,
		enabled: skill.enablement === 'enabled', compatible: skill.compatibility.type === 'compatible',
	});
}

function boundedText(value: unknown, owner: string, maximum: number): string {
	if (typeof value !== 'string' || value.length === 0 || value.length > maximum) throw new TypeError(`${owner} is invalid`);
	return value;
}

export function createAppServerHookOperations(connection: AppServerProtocolClient): IAppServerHookApi {
	return {
		_serviceBrand: undefined,
		onDidChangeHooks: (listener, thisArgs) => connection.onNotification(event => {
			if (event.method === 'config/changed' || event.method === 'hook/project/changed') listener.call(thisArgs);
		}),
		async captureClaudeHookImport() {
			const generation = connection.generation;
			const current = () => connection.state === 'ready' && generation === connection.generation;
			if (!current() || (connection.operatingSystem !== OperatingSystem.Linux && connection.operatingSystem !== OperatingSystem.Macintosh)) {
				throw new Error(localize('prompt.hooks.posixRequired', 'Connect to a POSIX host to import Claude Hooks.'));
			}
			const config = await appServerRequest(connection, 'config/read', {});
			return async (commands, isCurrent) => {
				let revision = config.revision;
				let imported = 0;
				let existing = 0;
				for (const entry of commands) {
					if (!current() || !isCurrent()) break;
					if (Object.hasOwn(config.hooks, entry.id)) {
						existing++;
						continue;
					}
					try {
						const result = await appServerRequest(connection, 'hook/upsert', {
							commandId: generateUuid(),
							expectedRevision: revision,
							hook: {
								id: entry.id, event: 'preToolUse', enablement: 'disabled',
								matcher: { toolNames: [] },
								action: { type: 'process', program: entry.program, args: [...entry.args] },
								claudePreToolUse: { timeoutSeconds: entry.timeoutSeconds },
							},
						});
						revision = result.revision;
						imported++;
					} catch (error) {
						return { imported, existing, error };
					}
				}
				return { imported, existing };
			};
		},
		list: async sessionId => {
			const generation = connection.generation;
			const result = await appServerRequest(connection, 'hook/list', sessionId ? { sessionId } : {});
			return result.sources.map(source => {
				const target = source.enablementTarget;
				const assertCurrent = () => {
					if (connection.state !== 'ready' || generation !== connection.generation) throw new CancellationError();
				};
				return {
					namespace: source.namespace,
					configPath: source.configPath,
					pausedEvents: source.pausedEvents,
					setEnablement: target && (target.type === 'user' || sessionId) ? async (hookId, enabled) => {
						assertCurrent();
						const enablement = enabled ? 'enabled' : 'disabled';
						if (target.type === 'user') {
							await appServerRequest(connection, 'hook/enablement/set', {
								commandId: generateUuid(), expectedRevision: target.revision, hookId, enablement,
							});
						} else if (sessionId) {
							await appServerRequest(connection, 'hook/project/enablement/set', {
								sessionId, dirId: target.dirId, expectedRevision: target.revision, hookId, enablement,
							});
						}
					} : undefined,
					setEventEnablement: target && (target.type === 'user' || sessionId) ? async (event, enabled) => {
						assertCurrent();
						const enablement = enabled ? 'enabled' : 'disabled';
						if (target.type === 'user') {
							await appServerRequest(connection, 'hook/event/enablement/set', {
								commandId: generateUuid(), expectedRevision: target.revision, event, enablement,
							});
						} else if (sessionId) {
							await appServerRequest(connection, 'hook/project/event/enablement/set', {
								sessionId, dirId: target.dirId, expectedRevision: target.revision, event, enablement,
							});
						}
					} : undefined,
					hooks: source.hooks.map(hook => ({
						id: hook.id,
						...(hook.builtin && { builtin: hook.builtin }),
						event: hook.event,
						enabled: hook.enablement === 'enabled',
						toolNames: hook.matcher.toolNames,
						...(hook.action.type === 'recipe'
							? { recipe: hook.action.recipe, program: `Ash / ${hook.action.recipe}`, args: hook.action.message ? [hook.action.message] : [] }
							: { program: hook.action.type === 'runtime' ? `Ash / ${hook.action.runtime}` : hook.action.program, args: hook.action.args }),
					})),
				} satisfies HookSource;
			});
		},
	};
}

export function createDisconnectedHookOperations(unavailable: UnavailableOperation): IAppServerHookApi {
	return { _serviceBrand: undefined, onDidChangeHooks: Event.None, list: () => unavailable('hooks.list') };
}
