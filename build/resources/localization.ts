import ts from 'typescript';
import type { Plugin } from 'vite';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { resolve, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { LanguagePackCatalog, LanguagePackMetadata } from '../../src/ash/platform/languagePacks/common/languagePackContract.ts';
import { ASH_LOCALIZATION_CATALOG_VERSION, validateLanguagePackCatalog } from '../../src/ash/platform/languagePacks/common/languagePackContract.ts';
import { watchRebuild } from '../lib/watchRebuild.ts';
import { fingerprintPaths, PreparedInputs, readJsonCache, writeJsonCache } from '../lib/preparedInputs.ts';
import { readBuiltinLanguages } from './languagePacks.ts';
import { readExtensionUiTargets } from '../builtin/extensionManifest.ts';

const repository = resolve(import.meta.dirname, '../..');
const localizationInputs = new PreparedInputs(resolve(repository, '.build/localization-inputs.json'));
const localizationDirectory = resolve(repository, '.build/desktop/localization');
const baselinePath = resolve(repository, '.build/localization-baseline.json');
const pendingPath = resolve(repository, '.build/localization-pending.json');
const sourceMessagesPath = resolve(repository, '.build/localization-source-messages.json');
export const localizationWatchRoots = ['src/ash', 'localization', 'extensions'].map(path => resolve(repository, path));

export function isLocalizationInput(path: string): boolean {
	const file = resolve(path);
	const [sources, translations, extensions] = localizationWatchRoots;
	return file.startsWith(`${translations}${sep}`) && file.endsWith('.json')
		|| file.startsWith(`${extensions}${sep}`) && (file.endsWith('.json') || clientEditorSource(file)) && !relative(extensions, file).split(sep).some(part => ['node_modules', 'test', 'generated', '.git', 'target'].includes(part))
		|| file.startsWith(`${sources}${sep}`) && sourceInput(file, false);
}

/** Product-compiled client components keep their existing NLS keys after package extraction. */
function clientEditorSource(path: string): boolean {
	return /^[^/]+\/(?:browser|common)\//u.test(relative(resolve(repository, 'extensions'), path).split(sep).join('/'))
		&& sourceInput(path, false);
}

function sourceInput(path: string, directory: boolean): boolean {
	return !relative(resolve(repository, 'src/ash'), path).split(sep).some(part => part === 'test' || part === 'generated')
		&& (directory || path.endsWith('.ts') && !path.endsWith('.test.ts'));
}

async function localizationFingerprint(): Promise<string> {
	return (await fingerprintPaths([resolve(repository, 'src/ash')], sourceInput)) + await fingerprintPaths([
		resolve(repository, 'localization'), resolve(repository, 'extensions'),
		resolve(repository, '.build/protocol/typescript/ApprovalModes.ts'),
		resolve(repository, '.build/protocol/typescript/ProductSlashCommands.ts'),
		fileURLToPath(import.meta.url), resolve(repository, 'src/ash/platform/languagePacks/common/languagePackContract.ts'), resolve(repository, 'build/resources/languagePacks.ts'), resolve(repository, 'build/builtin/extensionManifest.ts'), resolve(repository, 'build/lib/preparedInputs.ts'), resolve(repository, 'pnpm-lock.yaml'),
	], (path, directory) => directory ? !['node_modules', 'test', 'generated', '.git', 'target'].includes(path.split(sep).at(-1)!) : path.startsWith(`${resolve(repository, 'extensions')}${sep}`) ? path.endsWith('.json') || clientEditorSource(path) : /\.(json|ts|yaml)$/.test(path));
}

type Bundles = Record<string, Record<string, string>>;
export interface LocalizationSource { readonly path: string; readonly text: string; }
type RecordMessageLocation = (id: string, path: string, line: number, column: number) => void;

/** Stable bundle/key IDs are retained when source files move between domains. */
export function extractLocalizationMessages(
	sources: readonly LocalizationSource[],
	recordLocation?: RecordMessageLocation,
	recordSourceMessages?: (path: string, messages: Bundles) => void,
): Bundles {
	const bundles: Bundles = {};
	for (const input of sources) {
		// Escapes can spell either an NLS import or registerColor, so keep those files on the parser path.
		if (!/nls\.js|localizationService\.js|localizationKey|ariaLabelKey|registerColor|\\/u.test(input.text)) { continue; }
		const source = ts.createSourceFile(input.path, input.text, ts.ScriptTarget.Latest, true);
		const sourceMessages: Bundles | undefined = recordSourceMessages && {};
		const declareMessage = (bundle: string, key: string, message: string, node: ts.Node): void => {
			addMessage(bundles, bundle, key, message, input.path);
			if (sourceMessages) { addMessage(sourceMessages, bundle, key, message, input.path); }
			if (recordLocation) {
				const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
				recordLocation(`${bundle}/${key}`, input.path, line + 1, character + 1);
			}
		};
		const names = new Map<string, string>();
		const namespaces = new Set<string>();
		const serviceTypes = new Set<string>();
		const colorDeclarations = new Map<string, number>();
		for (const statement of source.statements) {
			if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) { continue; }
			const serviceImport = /\/localization\/common\/localizationService\.js$/u.test(statement.moduleSpecifier.text);
			if (!serviceImport && !/\/nls\.js$/u.test(statement.moduleSpecifier.text)) { continue; }
			const imports = statement.importClause?.namedBindings;
			if (imports && ts.isNamedImports(imports)) {
				for (const item of imports.elements) {
					const name = item.propertyName?.text ?? item.name.text;
					if (serviceImport) {
						if (name === 'ILocalizationService') serviceTypes.add(item.name.text);
						if (name === 'localize') names.set(item.name.text, 'serviceLocalize');
					} else names.set(item.name.text, name);
				}
			} else if (!serviceImport && imports && ts.isNamespaceImport(imports)) { namespaces.add(imports.name.text); }
		}
		// Color descriptions are declared by the theme owner and translated by its registry.
		if (input.text.includes('registerColor')) {
			const inspect = (node: ts.Node): void => {
				if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && ts.isArrowFunction(node.initializer)) {
					const parameters = node.initializer.parameters.map(parameter => parameter.name.getText(source));
					const inspectBody = (body: ts.Node): void => {
						if (ts.isCallExpression(body) && body.expression.getText(source) === 'registerColor' && body.arguments[2] && ts.isObjectLiteralExpression(body.arguments[2])) {
							const description = body.arguments[2].properties.find(property => (ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property)) && property.name.getText(source) === 'description');
							if (description && (ts.isPropertyAssignment(description) || ts.isShorthandPropertyAssignment(description))) {
								const name = ts.isPropertyAssignment(description) ? description.initializer.getText(source) : description.name.text;
								const index = parameters.indexOf(name);
								if (index >= 0) { colorDeclarations.set(node.name.getText(source), index); }
							}
						}
						ts.forEachChild(body, inspectBody);
					};
					inspectBody(node.initializer.body);
				}
				ts.forEachChild(node, inspect);
			};
			inspect(source);
		}
		interface MessageCall { readonly bundle: string; readonly key: ts.Expression; readonly message: ts.Expression; }
		const keyReference = (key: ts.Expression): { prefix: string; parameter: string; } | undefined => {
			if (ts.isIdentifier(key)) return { prefix: '', parameter: key.text };
			if (ts.isTemplateExpression(key) && key.templateSpans.length === 1 && ts.isIdentifier(key.templateSpans[0].expression) && !key.templateSpans[0].literal.text) {
				return { prefix: key.head.text, parameter: key.templateSpans[0].expression.text };
			}
			return undefined;
		};
		const messageCall = (node: ts.CallExpression, services: ReadonlySet<string>): MessageCall | undefined => {
			const expression = node.expression;
			if (ts.isPropertyAccessExpression(expression) && expression.name.text === 'translate' && services.has(expression.expression.getText(source))) {
				const bundle = literal(node.arguments[0]);
				if (bundle && node.arguments[1] && node.arguments[2]) return { bundle, key: node.arguments[1], message: node.arguments[2] };
			}
			const name = ts.isIdentifier(expression) ? names.get(expression.text)
				: ts.isPropertyAccessExpression(expression) && ts.isIdentifier(expression.expression) && namespaces.has(expression.expression.text) ? expression.name.text : undefined;
			const offset = name === 'serviceLocalize' ? 1 : 0;
			if (!['localize', 'localize2', 'serviceLocalize'].includes(name ?? '')) return undefined;
			const info = node.arguments[offset];
			const message = node.arguments[offset + 1];
			if (!info || !message) return undefined;
			if (!ts.isObjectLiteralExpression(info)) return name === 'serviceLocalize' ? undefined : { bundle: 'ash', key: info, message };
			const property = (name: string) => info.properties.find(property => ts.isPropertyAssignment(property) && property.name.getText(source) === name) as ts.PropertyAssignment | undefined;
			const key = property('key')?.initializer;
			const bundleProperty = property('bundle');
			const bundle = bundleProperty ? literal(bundleProperty.initializer) : 'ash';
			return bundle && key ? { bundle, key, message } : undefined;
		};
		interface ForwardedCall { readonly bundle: string; readonly prefix: string; readonly key: number; readonly message: number; }
		// Only follow same-class methods that forward parameters to the NLS API or a
		// typed localization service. Unrelated methods with the same name are ignored.
		const visit = (node: ts.Node, services: ReadonlySet<string> = new Set(), wrappers: ReadonlyMap<string, readonly ForwardedCall[]> = new Map()): void => {
			if (ts.isObjectLiteralExpression(node)) {
				const property = (name: string) => node.properties.find(property => ts.isPropertyAssignment(property) && property.name.getText(source) === name) as ts.PropertyAssignment | undefined;
				// View and region descriptors already own both a stable NLS key and
				// its English fallback; extract that contract without evaluating UI code.
				for (const [keyProperty, textProperty] of [['localizationKey', 'title'], ['ariaLabelKey', 'ariaLabel'], ['viewsAriaLabelKey', 'viewsAriaLabel']] as const) {
					const info = property(keyProperty)?.initializer;
					const message = literal(property(textProperty)?.initializer);
					if (!info || !ts.isObjectLiteralExpression(info) || message === undefined) continue;
					const fields = info.properties.filter(ts.isPropertyAssignment);
					const bundle = literal(fields.find(field => field.name.getText(source) === 'bundle')?.initializer);
					const key = literal(fields.find(field => field.name.getText(source) === 'key')?.initializer);
					if (bundle && key) declareMessage(bundle, key, message, info);
				}
			}
			if (ts.isClassDeclaration(node) || ts.isClassExpression(node)) {
				const classServices = new Set<string>();
				const isService = (type: ts.TypeNode | undefined): boolean => !!type && (ts.isTypeReferenceNode(type) && serviceTypes.has(type.typeName.getText(source)) || ts.isUnionTypeNode(type) && type.types.some(isService));
				for (const member of node.members) {
					if (ts.isPropertyDeclaration(member) && isService(member.type)) classServices.add(`this.${member.name.getText(source)}`);
					if (ts.isConstructorDeclaration(member)) {
						for (const parameter of member.parameters) {
							if (isService(parameter.type) && ts.isIdentifier(parameter.name)) {
								classServices.add(parameter.name.text);
								if (parameter.modifiers?.some(modifier => [ts.SyntaxKind.PrivateKeyword, ts.SyntaxKind.ProtectedKeyword, ts.SyntaxKind.PublicKeyword, ts.SyntaxKind.ReadonlyKeyword].includes(modifier.kind))) classServices.add(`this.${parameter.name.text}`);
							}
						}
					}
				}
				const classWrappers = new Map<string, ForwardedCall[]>();
				const methods: { name: string; parameters: string[]; calls: ts.CallExpression[]; }[] = [];
				for (const member of node.members) {
					if (!ts.isMethodDeclaration(member) || !member.body || !ts.isIdentifier(member.name)) continue;
					const method = { name: member.name.text, parameters: member.parameters.map(parameter => parameter.name.getText(source)), calls: [] as ts.CallExpression[] };
					const inspect = (body: ts.Node): void => {
						if (ts.isFunctionLike(body) || ts.isClassDeclaration(body) || ts.isClassExpression(body)) return;
						if (ts.isCallExpression(body)) method.calls.push(body);
						ts.forEachChild(body, inspect);
					};
					inspect(member.body);
					methods.push(method);
				}
				// Resolve forwarding chains such as setStatus → label → translate,
				// independent of declaration order, with a bound on traversal depth.
				for (let depth = 0; depth < methods.length; depth++) {
					let changed = false;
					for (const method of methods) {
						for (const node of method.calls) {
							const direct = messageCall(node, classServices);
							const calls: (MessageCall & { prefix: string; })[] = direct ? [{ ...direct, prefix: '' }] : [];
							if (!direct && ts.isPropertyAccessExpression(node.expression) && node.expression.expression.kind === ts.SyntaxKind.ThisKeyword) {
								for (const wrapper of classWrappers.get(node.expression.name.text) ?? []) {
									if (node.arguments[wrapper.key] && node.arguments[wrapper.message]) calls.push({ bundle: wrapper.bundle, prefix: wrapper.prefix, key: node.arguments[wrapper.key], message: node.arguments[wrapper.message] });
								}
							}
							for (const call of calls) {
								const reference = keyReference(call.key);
								if (!reference || !ts.isIdentifier(call.message)) continue;
								const key = method.parameters.indexOf(reference.parameter), message = method.parameters.indexOf(call.message.text);
								if (key < 0 || message < 0) continue;
								const declaration = { bundle: call.bundle, prefix: call.prefix + reference.prefix, key, message };
								const declarations = classWrappers.get(method.name) ?? [];
								if (declarations.some(value => value.bundle === declaration.bundle && value.prefix === declaration.prefix && value.key === key && value.message === message)) continue;
								declarations.push(declaration);
								classWrappers.set(method.name, declarations);
								changed = true;
							}
						}
					}
					if (!changed) break;
				}
				for (const member of node.members) visit(member, classServices, classWrappers);
				return;
			}
			if (ts.isCallExpression(node)) {
				const expression = node.expression;
				if (ts.isIdentifier(expression)) {
					const id = literal(node.arguments[0]);
					let description: string | undefined;
					const index = colorDeclarations.get(expression.text);
					if (index !== undefined) { description = literal(node.arguments[index]); }
					if (expression.text === 'registerColor' && node.arguments[2] && ts.isObjectLiteralExpression(node.arguments[2])) {
						const property = node.arguments[2].properties.find(property => ts.isPropertyAssignment(property) && property.name.getText(source) === 'description');
						if (property && ts.isPropertyAssignment(property)) { description = literal(property.initializer); }
					}
					if (id && description !== undefined) { declareMessage('ash', `color.${id}`, description, node); }
				}
				const call = messageCall(node, services);
				if (!call && ts.isPropertyAccessExpression(expression) && expression.expression.kind === ts.SyntaxKind.ThisKeyword) {
					for (const wrapper of wrappers.get(expression.name.text) ?? []) {
						const key = literal(node.arguments[wrapper.key]), message = literal(node.arguments[wrapper.message]);
						if (key && message !== undefined) declareMessage(wrapper.bundle, wrapper.prefix + key, message, node);
					}
				}
				if (call) {
					const key = literal(call.key), message = literal(call.message);
					if (key && message !== undefined) declareMessage(call.bundle, key, message, node);
				}
			}
			ts.forEachChild(node, child => visit(child, services, wrappers));
		};
		visit(source);
		if (sourceMessages && Object.keys(sourceMessages).length > 0) recordSourceMessages?.(input.path, sourceMessages);
	}
	return bundles;
}

export function validateLocalizationTranslation(english: Bundles, translations: Bundles, locale: string): { missing: readonly string[]; unchanged: number; } {
	let unchanged = 0;
	for (const [bundle, messages] of Object.entries(translations)) {
		for (const [key, message] of Object.entries(messages)) {
			const original = english[bundle]?.[key];
			if (original === undefined) { throw new Error(`Unknown translation: ${locale}/${bundle}/${key}`); }
			if (placeholders(original) !== placeholders(message)) { throw new Error(`Translation parameters differ: ${locale}/${bundle}/${key}`); }
			if (original === message) { unchanged++; }
		}
	}
	const missing = Object.entries(english).flatMap(([bundle, messages]) => Object.keys(messages).filter(key => translations[bundle]?.[key] === undefined).map(key => `${bundle}/${key}`));
	return { missing, unchanged };
}

/** Validates sources; check mode does not require or write build outputs. */
export async function generateLocalization(check = false, reportMissing = false): Promise<boolean> {
	if (check || reportMissing) { return generate(check, reportMissing); }
	return localizationInputs.prepare(localizationFingerprint,
		() => fingerprintPaths([localizationDirectory, sourceMessagesPath, baselinePath, pendingPath]), () => generate(false));
}

async function generate(check: boolean, reportMissing = false): Promise<boolean> {
	// Load only after protocol preparation, including a changed contract in a long-lived dev server.
	const approvalModes = resolve(repository, '.build/protocol/typescript/ApprovalModes.ts');
	const { APPROVAL_MODE_DEFINITIONS } = await import(`${pathToFileURL(approvalModes).href}?v=${await fingerprintPaths([approvalModes])}`) as typeof import('../../.build/protocol/typescript/ApprovalModes.ts');
	const slashCommands = resolve(repository, '.build/protocol/typescript/ProductSlashCommands.ts');
	const { PRODUCT_SLASH_COMMANDS } = await import(`${pathToFileURL(slashCommands).href}?v=${await fingerprintPaths([slashCommands])}`) as typeof import('../../.build/protocol/typescript/ProductSlashCommands.ts');
	const sourceRoot = resolve(repository, 'src/ash');
	const resourceRoot = resolve(repository, 'localization');
	const sources = await readSources(sourceRoot, repository);
	const editorLocales: string[] = [];
	for (const entry of await readdir(resolve(repository, 'extensions'), { withFileTypes: true })) {
		if (!entry.isDirectory()) continue;
		const packageRoot = resolve(repository, 'extensions', entry.name);
		const manifest = await readFile(resolve(packageRoot, 'package.json'), 'utf8').catch(error => {
			if (error.code === 'ENOENT') return undefined;
			throw error;
		});
		// Independent Browser extensions own their SDK l10n bundles; only product-compiled
		// editor clients contribute messages to the host's language catalogs.
		const descriptor = manifest && JSON.parse(manifest);
		if (typeof descriptor?.browser === 'string') continue;
		const client = await readFile(resolve(packageRoot, 'browser/editor.ts'), 'utf8').catch(error => {
			if (error.code === 'ENOENT') return undefined;
			throw error;
		});
		if (client === undefined) continue;
		if (descriptor?.ashBuiltinEditor) {
			editorLocales.push(resolve(packageRoot, 'browser/l10n'));
		}
		for (const directory of ['browser', 'common']) {
			sources.push(...await readSources(resolve(packageRoot, directory), repository).catch(error => {
				if (error.code === 'ENOENT') return [];
				throw error;
			}));
		}
	}
	const locations = !check || reportMissing ? new Map<string, MessageLocation[]>() : undefined;
	const recordLocation = (id: string, path: string, line?: number, column?: number) => {
		const relativePath = path.split(sep).join('/');
		if (!locations) return;
		const location = { path: relativePath, line, column };
		const previous = locations.get(id);
		if (previous) previous.push(location);
		else locations.set(id, [location]);
	};
	const sourceMessages: Record<string, string> = Object.create(null);
	const english = extractLocalizationMessages(sources, recordLocation, check ? undefined : (path, messages) => {
		sourceMessages[path] = messageSignature(messages);
	});
	const declarations = await readDomains(resolve(resourceRoot, 'en')).catch(error => {
		if (error.code === 'ENOENT') return {};
		throw error;
	});
	for (const [bundle, messages] of Object.entries(declarations)) {
		for (const key of Object.keys(messages)) {
			throw new Error(`English declaration must live in its owning source module: ${bundle}/${key}`);
		}
	}
	for (const definition of APPROVAL_MODE_DEFINITIONS) {
		addMessage(english, 'ash', definition.label.key, definition.label.english, 'ApprovalModes');
		addMessage(english, 'ash', definition.description.key, definition.description.english, 'ApprovalModes');
		recordLocation(`ash/${definition.label.key}`, 'crates/protocol/src/approval_mode.rs');
		recordLocation(`ash/${definition.description.key}`, 'crates/protocol/src/approval_mode.rs');
	}
	// The clients translate these shared product descriptions; their English
	// originals are owned by protocol metadata and follow its generation lifecycle.
	for (const id of ['permission', 'guardian', 'side'] as const) {
		addMessage(english, 'ash', `slash.${id}.description`, PRODUCT_SLASH_COMMANDS[id].description, 'ProductSlashCommands');
		recordLocation(`ash/slash.${id}.description`, 'crates/slash-commands/src/definition.rs');
	}
	const languages = await readBuiltinLanguages();
	const languagePacks: LanguagePackSource[] = [];
	for (const entry of (await readdir(resolve(repository, 'extensions'), { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
		if (!entry.isDirectory()) continue;
		const packageRoot = resolve(repository, 'extensions', entry.name);
		const source = await readFile(resolve(packageRoot, 'package.json'), 'utf8').catch(error => {
			if (error.code === 'ENOENT') return undefined;
			throw error;
		});
		if (!source) continue;
		const manifest = JSON.parse(source);
		if (!manifest?.contributes || manifest.contributes.localizations === undefined) continue;
		const language = validateLanguagePackManifest(manifest, entry.name);
		if ([...languages, ...languagePacks.map(extension => extension.language)].some(value => value.locale.toLowerCase() === language.locale.toLowerCase())) {
			throw new Error(`Duplicate language pack: ${language.locale}`);
		}
		languagePacks.push({ id: `${manifest.publisher}.${manifest.name}`, packageRoot, manifest, language });
	}
	const catalogs: LanguagePackCatalog[] = [];
	const sync = check ? undefined : new TranslationSync(await readJsonCache(baselinePath));
	for (const language of [...languages, ...languagePacks.map(extension => extension.language)]) {
		const extension = languagePacks.find(value => value.language.locale === language.locale);
		const domains: TranslationDomains = { files: new Map(), prefixes: new Map() };
		const translations = extension ? resolve(extension.packageRoot, 'translations') : resolve(resourceRoot, language.locale);
		const bundles = language.locale === 'en' ? english : await readDomains(translations, domains);
		if (language.locale === 'zh-CN') {
			for (const definition of APPROVAL_MODE_DEFINITIONS) {
				addMessage(bundles, 'ash', definition.label.key, definition.label.chinese, 'ApprovalModes');
				addMessage(bundles, 'ash', definition.description.key, definition.description.chinese, 'ApprovalModes');
			}
		}
		if (language.locale !== 'en') {
			sync?.track(language.locale, english, bundles, domains);
			for (const directory of editorLocales) {
				await readDomains(resolve(directory, language.locale), undefined, bundles).catch(error => {
					if (error.code !== 'ENOENT') throw error;
				});
			}
			const { missing, unchanged } = validateLocalizationTranslation(english, bundles, language.locale);
			console.log(`Localization ${language.locale}: ${missing.length} missing locale entries; ${unchanged} entries unchanged from source.`);
			if (locations) {
				for (const id of missing) {
					const declarations = locations.get(id) ?? [];
					const sources = declarations.map(({ path, line, column }) => line === undefined ? path : `${path}:${line}:${column}`);
					const file = suggestTranslationFile(language.locale, id, declarations, domains);
					const owner = resolve(translations, file);
					const target = relative(repository, owner).split(sep).join('/');
					const separator = id.indexOf('/');
					const original = english[id.slice(0, separator)]![id.slice(separator + 1)]!;
					sync?.pending.push({ locale: language.locale, id, file: target, original });
					if (reportMissing) console.log(`${id}\t${[...new Set(sources)].join(', ')}\t-> ${target}`);
				}
			}
		}
		const extensionTranslations: Record<string, { package: Record<string, string>; bundle: Record<string, string>; }> = {};
		const targets = extension ? extension.manifest.contributes.localizations[0].translations : await builtinExtensionTranslations(translations);
		for (const target of targets) {
			if (target.id === 'ash') continue;
			const translation = JSON.parse(await readFile(resolve(extension?.packageRoot ?? translations, target.path), 'utf8'));
			const contents = translation.contents;
			if (!isRecord(contents) || ![contents.package, contents.bundle].every(messages => isRecord(messages) && Object.values(messages).every(message => typeof message === 'string'))) { throw new Error(`Invalid extension translation: ${target.path}`); }
			extensionTranslations[target.id] = { package: contents.package as Record<string, string>, bundle: contents.bundle as Record<string, string> };
		}
		const catalog = { schemaVersion: 1, ...language, catalogVersion: ASH_LOCALIZATION_CATALOG_VERSION, bundles: sortBundles(bundles), ...(Object.keys(extensionTranslations).length ? { extensionTranslations } : {}) };
		try {
			catalogs.push(validateLanguagePackCatalog(catalog));
		} catch (error) {
			throw new Error(`Invalid localization catalog ${language.locale}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
		}
	}
	if (!sync) { return false; }
	await sync.commit();
	const contract = '../../../src/ash/platform/languagePacks/common/languagePackContract.js';
	const header = `// Generated by build/resources/localization.ts. Edit feature NLS declarations or localization sources instead.\nimport type { LanguagePackCatalog } from '${contract}';\n`;
	// Optional catalogs are standalone packages only; hosts import the explicit product defaults.
	const startupCatalogs = catalogs.filter(catalog => languages.some(language => language.locale === catalog.locale));
	const outputs: { file: string; text: string; }[] = [];
	for (const catalog of startupCatalogs) {
		const serialized = JSON.stringify(catalog, null, '\t');
		if (Buffer.byteLength(serialized) <= 200_000) {
			outputs.push({ file: `localizationCatalog.${catalog.locale}.ts`, text: `${header}\nexport const languagePackCatalog: LanguagePackCatalog = ${serialized};\n` });
			continue;
		}
		// Message data grows independently of catalog metadata. Bound each module in UTF-8 bytes,
		// then let the renderer keep those modules separate instead of merging a whole locale.
		const imports: string[] = [], bundles: string[] = [];
		let part = 0;
		for (const [bundle, messages] of Object.entries(catalog.bundles)) {
			const names: string[] = [];
			let chunk: Record<string, string> = {}, bytes = 0;
			const emit = () => {
				const name = `messages${part}`, file = `localizationMessages.${catalog.locale}.${part++}`;
				outputs.push({ file: `${file}.ts`, text: `// Generated localization messages.\nexport const messages: Record<string, string> = ${JSON.stringify(chunk, null, '\t')};\n` });
				imports.push(`import { messages as ${name} } from './${file}.js';`); names.push(name);
				chunk = {}; bytes = 0;
			};
			for (const [key, message] of Object.entries(messages)) {
				const size = Buffer.byteLength(JSON.stringify({ [key]: message })) + 8;
				if (bytes && bytes + size > 160_000) { emit(); }
				chunk[key] = message; bytes += size;
			}
			if (bytes) { emit(); }
			const messagesExpression = names.length === 1 ? names[0] : `{ ${names.map(name => `...${name}`).join(', ')} }`;
			bundles.push(`${JSON.stringify(bundle)}: ${messagesExpression}`);
		}
		const { bundles: _bundles, ...metadata } = catalog;
		outputs.push({ file: `localizationCatalog.${catalog.locale}.ts`, text: `${header}${imports.join('\n')}\nexport const languagePackCatalog: LanguagePackCatalog = { ...${JSON.stringify(metadata)}, bundles: { ${bundles.join(', ')} } };\n` });
	}
	// Tests that inspect multiple catalogs synchronously use the eager fixture index.
	outputs.push({
		file: 'localizationCatalogs.ts',
		text: `${header}${startupCatalogs.map((catalog, index) => `import { languagePackCatalog as catalog${index} } from './localizationCatalog.${catalog.locale}.js';`).join('\n')}\n\nexport const productLanguagePackCatalogs: readonly LanguagePackCatalog[] = [${startupCatalogs.map((_, index) => `catalog${index}`).join(', ')}];\n`,
	});
	const englishCatalog = startupCatalogs.find(catalog => catalog.locale === 'en')!;
	const { bundles: _sourceBundles, ...sourceMetadata } = englishCatalog;
	const catalogSource = ({ locale, languageName, localizedLanguageName }: LanguagePackCatalog) =>
		`{ ...${JSON.stringify({ locale, languageName, localizedLanguageName })}, load: async () => (await import('./localizationCatalog.${locale}.js')).languagePackCatalog }`;
	outputs.push({
		file: 'localizationLanguages.ts',
		text: `// Generated language metadata; configuration does not need message catalogs.\nexport const productLanguages = ${JSON.stringify(startupCatalogs.map(({ locale, localizedLanguageName }) => ({ locale, localizedLanguageName })))};\n`,
	});
	outputs.push({
		file: 'localizationCatalogLoader.ts',
		text: `${header}import type { LanguagePackCatalogSource } from '${contract}';\n\nexport const fallbackLanguagePackCatalog: LanguagePackCatalog = { ...${JSON.stringify(sourceMetadata)}, bundles: {} };\nexport const builtinLanguagePackSources: readonly LanguagePackCatalogSource[] = [\n${startupCatalogs.map(catalog => `\t${catalogSource(catalog)},`).join('\n')}\n];\n\nexport async function loadProductLanguagePackCatalog(locale: unknown): Promise<LanguagePackCatalog> {\n\treturn (builtinLanguagePackSources.find(source => source.locale === locale) ?? builtinLanguagePackSources[0]).load();\n}\n`,
	});
	for (const extension of languagePacks) {
		const { manifest, language } = extension;
		const packageRoot = `extensions/${extension.id}`;
		const distribution = {
			schemaVersion: 2, packageType: 'localization', source: 'thirdParty', id: `${manifest.publisher}/${manifest.name}`,
			version: manifest.version, displayName: manifest.displayName, description: manifest.description, license: manifest.license,
			uiTargets: readExtensionUiTargets(manifest.ashUiTargets),
			capabilities: [{ kind: 'asset', id: language.locale, path: 'localization' }], localizations: [language],
		};
		for (const target of manifest.contributes.localizations[0].translations) {
			if (target.id !== 'ash') { outputs.push({ file: `${packageRoot}/${target.path}`, text: await readFile(resolve(extension.packageRoot, target.path), 'utf8') }); }
		}
		for (const [file, value] of [
			['package.json', manifest],
			['localization/package.json', catalogs.find(catalog => catalog.locale === language.locale)],
			['manifest.json', distribution],
		] as const) {
			outputs.push({ file: `${packageRoot}/${file}`, text: JSON.stringify(value, null, 2) + '\n' });
		}
	}
	let changed = false;
	// A language moved into the product must also disappear from previously generated packages.
	const packageDirectory = resolve(localizationDirectory, 'extensions');
	for (const entry of await readdir(packageDirectory, { withFileTypes: true }).catch(error => {
		if (error.code === 'ENOENT') return [];
		throw error;
	})) {
		if (!entry.isDirectory() || languagePacks.some(pack => pack.id === entry.name)) continue;
		const directory = resolve(packageDirectory, entry.name);
		if (!directory.startsWith(packageDirectory + sep)) continue;
		const manifest = await readJsonCache(resolve(directory, 'manifest.json'));
		if (manifest?.packageType !== 'localization' || manifest.id !== entry.name.replace('.', '/')) continue;
		await rm(directory, { recursive: true, force: true });
		changed = true;
	}
	for (const file of await readdir(localizationDirectory).catch(error => {
		if (error.code === 'ENOENT') return [];
		throw error;
	})) {
		if (/^localization(?:Catalog|Messages)\..+\.ts$/u.test(file) && !outputs.some(output => output.file === file)) {
			await rm(resolve(localizationDirectory, file));
			changed = true;
		}
	}
	for (const output of outputs) {
		const target = resolve(localizationDirectory, output.file);
		const current = await readFile(target, 'utf8').catch(error => { if (error.code === 'ENOENT') return ''; throw error; });
		if (current === output.text) continue;
		await mkdir(resolve(target, '..'), { recursive: true });
		await writeFile(target, output.text);
		changed = true;
	}
	// The watcher only parses files that change after these catalogs were generated.
	await writeJsonCache(sourceMessagesPath, sourceMessages);
	return changed;
}

async function builtinExtensionTranslations(directory: string): Promise<{ id: string; path: string; }[]> {
	const files = await readdir(resolve(directory, 'extension-translations')).catch(error => {
		if (error.code === 'ENOENT') return [];
		throw error;
	});
	return files.filter(file => file.endsWith('.json')).sort().map(file => {
		const id = file.slice(0, -5);
		if (!/^[a-z0-9][a-z0-9-]*\.[a-z0-9][a-z0-9-]*$/u.test(id)) throw new Error(`Invalid extension translation file: ${file}`);
		return { id, path: `extension-translations/${file}` };
	});
}

interface LanguagePackManifest {
	readonly name: string; readonly publisher: string; readonly version: string;
	readonly ashUiTargets?: readonly ('ide' | 'agents')[];
	readonly displayName: string; readonly description: string; readonly license: string;
	readonly contributes: { readonly localizations: readonly { readonly translations: readonly { readonly id: string; readonly path: string; }[]; }[]; };
}
interface LanguagePackSource {
	readonly id: string; readonly packageRoot: string; readonly manifest: LanguagePackManifest; readonly language: LanguagePackMetadata;
}

function validateLanguagePackManifest(manifest: unknown, directory: string): LanguagePackMetadata {
	const invalid = (): never => { throw new Error(`Invalid Ash language pack: ${directory}`); };
	if (!isRecord(manifest) || !isRecord(manifest.contributes) || !Array.isArray(manifest.contributes.localizations)
		|| manifest.contributes.localizations.length !== 1) return invalid();
	readExtensionUiTargets(manifest.ashUiTargets);
	const language = manifest.contributes.localizations[0];
	if (!['publisher', 'name'].every(key => typeof manifest[key] === 'string' && /^[a-z0-9][a-z0-9-]*$/u.test(manifest[key] as string))
		|| !['version', 'displayName', 'description', 'license'].every(key => typeof manifest[key] === 'string' && manifest[key])
		|| !isRecord(manifest.engines) || typeof manifest.engines.ash !== 'string'
		|| manifest.main !== undefined || manifest.browser !== undefined || manifest.ashRuntime !== undefined
		|| !isRecord(language) || typeof language.languageId !== 'string' || !/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/u.test(language.languageId)
		|| typeof language.languageName !== 'string' || !language.languageName || typeof language.localizedLanguageName !== 'string' || !language.localizedLanguageName
		|| !Array.isArray(language.translations) || !language.translations.length || language.translations.length > 2048) return invalid();
	const targets = new Set<string>();
	for (const target of language.translations) {
		if (!isRecord(target) || typeof target.id !== 'string' || (target.id !== 'ash' && !/^[a-z0-9][a-z0-9-]*\.[a-z0-9][a-z0-9-]*$/u.test(target.id))
			|| targets.has(target.id) || typeof target.path !== 'string' || !target.path.endsWith('.json')
			|| target.path.includes('\\') || target.path.includes(':') || target.path.split('/').some(segment => !segment || segment === '.' || segment === '..')) return invalid();
		targets.add(target.id);
		if (target.id === 'ash' && target.path !== 'localization/package.json') return invalid();
	}
	if (!targets.has('ash')) return invalid();
	return { locale: language.languageId, languageName: language.languageName, localizedLanguageName: language.localizedLanguageName };
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Compare saved product sources with the messages seen at the last successful preparation. */
export async function createLocalizationWatchFilter(): Promise<(paths: ReadonlySet<string>, prepare: () => Promise<boolean>) => Promise<boolean>> {
	await generateLocalization();
	const snapshot = await readJsonCache(sourceMessagesPath);
	if (!snapshot) throw new Error('Missing localization source messages after preparation');
	const [sourceRoot] = localizationWatchRoots;
	const messages = new Map<string, string>();
	for (const [path, value] of Object.entries(snapshot)) {
		if (typeof value !== 'string' || !/^[a-f0-9]{64}$/u.test(value)) throw new Error('Invalid localization source message signature');
		messages.set(resolve(repository, path), value);
	}
	const empty = messageSignature({});
	return async (paths, prepare) => {
		const updates = new Map<string, string>();
		let changed = false;
		for (const path of paths) {
			const file = resolve(path);
			if (!isLocalizationInput(file)) continue;
			if (!file.startsWith(sourceRoot + sep)) {
				changed = true;
				continue;
			}
			const text = await readFile(file, 'utf8').catch(error => {
				if (error.code === 'ENOENT') return '';
				throw error;
			});
			const value = messageSignature(extractLocalizationMessages([{ path: relative(repository, file), text }]));
			if (value !== (messages.get(file) ?? empty)) updates.set(file, value);
		}
		if (!changed && updates.size === 0) return false;
		const published = await prepare();
		for (const [file, value] of updates) {
			if (value === empty) messages.delete(file);
			else messages.set(file, value);
		}
		return published;
	};
}

function messageSignature(messages: Bundles): string {
	return createHash('sha256').update(JSON.stringify(sortBundles(messages))).digest('hex');
}

/** Rebuild the startup resource when a feature declaration or translation changes. */
export function localizationPlugin(options: { watch?: boolean; } = {}): Plugin {
	let stopWatching: (() => Promise<void>) | undefined;
	let development = false;
	let filter: Awaited<ReturnType<typeof createLocalizationWatchFilter>> | undefined;
	return {
		name: 'ash-localization',
		async config(_config, environment) {
			development = environment.command === 'serve';
			// Failed replacement preparation must not retire a still-serving dev server.
			if (development) {
				if (options.watch !== false) filter = await createLocalizationWatchFilter();
				else await generateLocalization();
			}
		},
		async buildStart() {
			if (!development) { await generateLocalization(); }
		},
		async closeBundle() { await stopWatching?.(); },
		async configureServer(server) {
			if (options.watch === false) { return; }
			server.watcher.add(localizationWatchRoots);
			const shouldPrepare = filter ?? await createLocalizationWatchFilter();
			stopWatching = watchRebuild(server, isLocalizationInput, paths => shouldPrepare(paths, generateLocalization));
		},
	};
}

function validateJsonProperties(path: string, text: string): void {
	const source = ts.parseJsonText(path, text);
	const visit = (node: ts.Node): void => {
		if (ts.isObjectLiteralExpression(node)) {
			const names = new Set<string>();
			for (const property of node.properties) {
				if (!ts.isPropertyAssignment(property)) continue;
				const key = literal(property.name)!;
				if (names.has(key)) throw new Error(`Duplicate translation property: ${path}/${key}`);
				names.add(key);
			}
		}
		ts.forEachChild(node, visit);
	};
	visit(source);
}

function literal(node: ts.Node | undefined): string | undefined {
	return node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) ? node.text : undefined;
}

function addMessage(bundles: Bundles, bundle: string, key: string, message: string, source: string): void {
	const messages = bundles[bundle] ??= {};
	if (Object.hasOwn(messages, key) && messages[key] !== message) { throw new Error(`Conflicting English declaration: ${bundle}/${key} in ${source}`); }
	messages[key] = message;
}

function placeholders(message: string): string {
	return [...new Set([...message.matchAll(/\{([\w.-]+)\}/gu)].map(match => match[1]))].sort().join(',');
}

function sortBundles(bundles: Bundles): Bundles {
	return Object.fromEntries(Object.entries(bundles).sort(([a], [b]) => a.localeCompare(b)).map(([bundle, messages]) => [bundle, Object.fromEntries(Object.entries(messages).sort(([a], [b]) => a.localeCompare(b)))]));
}

interface MessageLocation {
	readonly path: string;
	readonly line?: number;
	readonly column?: number;
}

interface TranslationDomains {
	readonly files: Map<string, { path: string; text: string; value: Bundles; }>;
	readonly prefixes: Map<string, string | null>;
}

function* messagePrefixes(id: string): Iterable<string> {
	const bundleEnd = id.indexOf('/');
	for (let end = id.lastIndexOf('.'); end > bundleEnd; end = id.lastIndexOf('.', end - 1)) {
		yield id.slice(0, end);
	}
}

function chineseTranslationDomain(path: string): string {
	if (/^src\/ash\/(?:platform\/terminal|workbench\/contrib\/terminal(?:Contrib)?)\//u.test(path)) return 'workbench-terminal';
	if (path.startsWith('src/ash/workbench/contrib/chat/')) {
		return path.startsWith('src/ash/workbench/contrib/chat/browser/widget/input/') ? 'chat-input' : 'chat';
	}
	if (path.startsWith('src/ash/sessions/contrib/chat/')) return 'sessions-chat';
	if (/^src\/ash\/sessions\/contrib\/(?:changes|github)\//u.test(path)) return 'sessions-changes';
	if (/^src\/ash\/sessions\/contrib\/(?:automations|symphony)\//u.test(path)) return 'sessions-automations';
	if (path.startsWith('src/ash/sessions/contrib/workspace/')) return 'sessions-workspaces';
	if (/^src\/ash\/sessions\/contrib\/(?:artifact|canvasEditor|table)\//u.test(path)) return 'artifacts';
	if (path.startsWith('src/ash/sessions/')) return 'sessions';
	if (path.startsWith('src/ash/editor/')) return 'editor';
	return 'workbench';
}

function suggestTranslationFile(locale: string, id: string, locations: readonly MessageLocation[], domains: TranslationDomains): string {
	// Existing translations determine how a feature is subdivided. A prefix
	// shared by several files gives no evidence for any of them.
	for (const prefix of messagePrefixes(id)) {
		const file = domains.prefixes.get(prefix);
		if (file !== undefined) {
			if (file !== null) return file;
			break;
		}
	}
	if (locale !== 'zh-CN') {
		const onlyFile = domains.files.size === 1 ? domains.files.keys().next().value : undefined;
		return onlyFile ?? 'messages.json';
	}
	const owners = new Set(locations.map(({ path }) => chineseTranslationDomain(path)));
	const owner = owners.size === 1 ? owners.values().next().value : undefined;
	return `${owner ?? 'workbench'}.json`;
}

interface PendingTranslation {
	readonly locale: string;
	readonly id: string;
	readonly file: string;
	readonly original: string;
	readonly previous?: string;
	readonly translation?: string;
}

/** Stage source edits until every language pack has passed catalog and placeholder validation. */
class TranslationSync {
	readonly pending: PendingTranslation[] = [];
	private readonly baseline: Record<string, [string, string]> = {};
	private readonly edits: { path: string; before: string; after: string; }[] = [];

	private readonly previous: Record<string, unknown>;

	constructor(previous: Record<string, unknown> = {}) { this.previous = previous; }

	track(locale: string, english: Bundles, translations: Bundles, domains: TranslationDomains): void {
		for (const { path, text, value } of domains.files.values()) {
			const file = relative(repository, path).split(sep).join('/');
			let changed = false;
			for (const [bundle, messages] of Object.entries(value)) {
				for (const [key, translation] of Object.entries(messages)) {
					const original = english[bundle]?.[key];
					if (original === undefined) {
						delete messages[key];
						delete translations[bundle]![key];
						changed = true;
						continue;
					}
					const id = `${bundle}/${key}`;
					const identity = `${locale}/${id}`;
					const last = this.previous[identity];
					// Keep the original that the current translation was written against across rebuilds.
					const previous = Array.isArray(last) && typeof last[0] === 'string' && last[1] === translation ? last[0] : original;
					this.baseline[identity] = [previous, translation];
					if (previous !== original) this.pending.push({ locale, id, file, original, previous, translation });
				}
				if (!Object.keys(messages).length) delete value[bundle];
				if (translations[bundle] && !Object.keys(translations[bundle]).length) delete translations[bundle];
			}
			if (changed) this.edits.push({ path, before: text, after: JSON.stringify(value, null, 2) + '\n' });
		}
	}

	async commit(): Promise<void> {
		for (const { path, before, after } of this.edits) {
			const backup = resolve(repository, '.build/localization-backups', createHash('sha256').update(before).digest('hex') + '.json');
			await mkdir(resolve(backup, '..'), { recursive: true });
			await writeFile(backup, before);
			if (await readFile(path, 'utf8') !== before) throw new Error(`Translation changed during generation: ${path}`);
			await replaceText(path, after);
			console.log(`Pruned obsolete translations in ${relative(repository, path)}. Backup: ${relative(repository, backup)}`);
		}
		await writeJsonCache(baselinePath, this.baseline);
		await replaceText(pendingPath, JSON.stringify(this.pending, null, 2) + '\n');
		if (this.pending.length) console.log(`${this.pending.length} translations pending: ${relative(repository, pendingPath)}`);
	}
}

async function replaceText(path: string, text: string): Promise<void> {
	const temporary = path + '.' + randomUUID();
	try {
		await writeFile(temporary, text);
		await rename(temporary, path);
	} finally {
		await rm(temporary, { force: true });
	}
}

async function readDomains(directory: string, domains?: TranslationDomains, bundles: Bundles = {}): Promise<Bundles> {
	for (const name of (await readdir(directory)).filter(name => name.endsWith('.json')).sort()) {
		const path = resolve(directory, name);
		const text = await readFile(path, 'utf8');
		validateJsonProperties(path, text);
		const value = JSON.parse(text);
		domains?.files.set(name, { path, text, value });
		for (const [bundle, messages] of Object.entries(value)) {
			if (!messages || typeof messages !== 'object' || Array.isArray(messages)) { throw new Error(`Invalid translation bundle: ${path}/${bundle}`); }
			for (const [key, message] of Object.entries(messages)) {
				if (typeof message !== 'string' || !key) { throw new Error(`Invalid translation: ${path}/${bundle}/${key}`); }
				if (Object.hasOwn(bundles[bundle] ?? {}, key)) { throw new Error(`Duplicate translation: ${path}/${bundle}/${key}`); }
				addMessage(bundles, bundle, key, message, path);
				if (domains) {
					for (const prefix of messagePrefixes(`${bundle}/${key}`)) {
						const previous = domains.prefixes.get(prefix);
						domains.prefixes.set(prefix, previous === undefined || previous === name ? name : null);
					}
				}
			}
		}
	}
	return bundles;
}

async function readSources(sourceRoot: string, pathRoot = sourceRoot): Promise<LocalizationSource[]> {
	const files: string[] = [];
	async function collect(directory: string): Promise<void> {
		for (const entry of (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
			const path = resolve(directory, entry.name);
			if (entry.isDirectory()) {
				if (sourceInput(path, true)) { await collect(path); }
			} else if (sourceInput(path, false)) {
				files.push(path);
			}
		}
	}
	await collect(sourceRoot);
	const sources: LocalizationSource[] = [];
	// Bound open files while preserving traversal order for conflict diagnostics and generated catalogs.
	for (let offset = 0; offset < files.length; offset += 32) {
		sources.push(...await Promise.all(files.slice(offset, offset + 32).map(async path => ({ path: relative(pathRoot, path), text: await readFile(path, 'utf8') }))));
	}
	return sources;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
	await generateLocalization(process.argv.includes('--check'), process.argv.includes('--report-missing'));
}
