# Ash UI localization

Ash ships the interface languages listed in `localization/languages.json` with the application.
English and Simplified Chinese work offline in the IDE and Agent Window. Neither has an extension
identity. Users can install additional languages through the Rust Extensions Manager.

Build and test preparation generate the official catalogs in
`.build/desktop/localization/`. The generated loader lists languages using metadata and loads
one JSON asset for the selected language. Renderer entry points share the same asset URLs.
Tests that need synchronous access to multiple catalogs use the `localizationCatalogs.ts` fixture
entry point. `pnpm localization:check` validates source declarations and translations without
requiring or writing generated catalogs.

## Ownership

| Surface                                                              | Owner                                                                           | Contract                                                         |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Core English fallback                                                | Feature NLS declarations + shared protocol metadata                             | Always available                                                 |
| Built-in Simplified Chinese                                          | `localization/zh-CN/`                                                           | Product catalog, available offline                               |
| Language-pack discovery, acquisition, leases, and catalog projection | `platform/languagePacks`                                                        | `ILanguagePackService`; Extensions `packageType: "localization"` |
| Locale selection and persistence                                     | `workbench/services/localization/common/locale.ts` + `browser/localeService.ts` | `ILocaleService`, local-profile `workbench.locale`               |
| Message lookup and NLS resolution                                    | `workbench/services/localization` + `src/ash/nls.ts`                            | Selected catalog → caller's English source message               |
| Remote package discovery and distribution                            | Extensions distribution                                                         | `packageType: "localization"` and `localization/package.json`    |
| Installed package lease and resource reads                           | Ash Extensions Manager                                                          | A localization capability exposes one static JSON catalog        |

The Extensions Manager treats language packs as static data and leases the validated resource
to each client window. The window's `platform/languagePacks` adapter reads the resource,
validates the Ash catalog contract, and passes the result to its Workbench services.

The shared service contract is `platform/languagePacks/common/languagePacks.ts`; its
Desktop and Web implementation is `browser/languagePacks.ts`. Ash retains
`common/languagePackContract.ts` for the versioned catalog data,
`common/languagePackCatalog.ts` for boundary validation and startup fallback, and
`common/languagePackStore.ts` plus `browser/languagePackStore.ts` for profile-local
startup resources. Settings derives language options from the same service-owned catalogs.
The service does not retain a second installed-package list or own package search and installation.

`getAvailableLanguages()` and gallery-extension metadata remain unimplemented because the
Extensions package summary does not expose a locale. Package names are not treated as locale IDs.
The browser adapter serves both hosts; no Node language-pack service or test-driver-only
`localizedStrings.ts` is needed by the current production call chain.

## Built-in languages

Add official languages to [languages.json](../localization/languages.json) and keep English first.
Put domain translation files under `localization/<locale>/`. The same metadata controls which
Chromium language resources ship with the desktop app. Official translations update with Ash.
English source messages belong to their feature declarations. The generator extracts static
`localize`/`localize2` calls (including lazy data-table getters), typed localization-service calls,
same-class forwarding chains, and paired view/region localization metadata. Enum dictionaries and
dynamic-key tables declare their English originals with static `localize2(...).original` calls;
their consumers continue to translate through the appropriate window service. Approval-mode and
product Slash Command descriptions come from generated protocol metadata. English JSON dictionaries
no longer supply catalog entries; nonempty declarations in `localization/en` fail validation.

`pnpm localization:generate` validates the translation sources and builds a lazy loader per language.
A third-party pack under `extensions/` with `contributes.localizations` generates a standalone
distribution in `.build/desktop/localization/extensions/<publisher>.<name>/`. It stays out of the
host imports and built-in extension snapshots. Publish these packages through Extensions.

## Extension translations

For built-in languages, `localization/<locale>/extension-translations/<publisher>.<name>.json`
provides translations for a specific extension. Simplified Chinese includes Git, Remote SSH,
Media Preview and Markdown. Third-party packs declare their targets in
`contributes.localizations[].translations`. Both sources use `contents.package` for manifest
labels and `contents.bundle` for SDK messages. The generated catalog embeds these under
`extensionTranslations`. Built-in languages resolve these labels directly. Optional languages
wait for the profile's local catalog index.

`MainThreadLocalization` resolves these resources from the active catalog. Manifest
`%key%` labels use the pack's `package` dictionary after the extension's own English and locale
resources. The SDK receives its `ash.l10n` bundle before module evaluation. Missing messages retain
their English source and formatting arguments. Absent or damaged pack resources fall back to the
extension's own regional/base `l10n` bundles. The shared
`extensionNls.localizeManifest` helper owns recursive manifest substitution.

## Catalog shape

The Extensions manifest declares one locale per package. Its payload uses:

```json
{
  "schemaVersion": 1,
  "locale": "fr",
  "languageName": "French",
  "localizedLanguageName": "Français",
  "catalogVersion": "ash-1",
  "bundles": {
    "ash.settings": {
      "displayLanguage.title": "Display Language"
    }
  }
}
```

Bundle IDs and keys remain data owned by the consuming product. The Ash renderer accepts only
`catalogVersion: "ash-1"`, validates locale/name/message bounds, and ignores malformed or
product-mismatched catalogs without preventing other installed locales from loading. A future Ash
catalog contract can reject a catalog without changing the generic Extensions schema.

## Runtime behavior

`WebLanguagePacksService` exposes the built-in languages immediately and discovers additional
locales through extension capability leases. Built-in languages take precedence over installed
packages and legacy cached copies, including updates from the former Chinese extension. The browser
startup index records locale, package ID, version and digest alongside the validated catalog. When multiple
installed providers supply the same normalized locale, that locale is excluded from discovery and
does not overwrite saved resources; other locales remain available. Removing the duplicate provider
allows the remaining catalog to load. Unreadable resources release their leases and do not prevent
other providers from loading.

`WorkbenchLocaleService` saves the profile preference. Electron and Web resolve their startup
catalog before importing Workbench contributions. For built-in languages, Electron sends the
locale ID to Main, which loads its own catalog for native menus. Concurrent loads share one read. The loader keeps only a weak reference to the parsed
catalog after that read finishes, so inactive translations can be garbage collected. Only downloaded languages need a local copy in IndexedDB
(`ash-language-packs`) and a full catalog sent to Main. Rust extension management owns installed packages.

Resolution normalizes the requested locale, tries an exact
match, then successively less specific locales, and finally built-in English. Missing, damaged or
incompatible language resources do not block startup. The preference remains saved so reinstalling a
valid pack can restore it on a later startup. `WorkbenchLocalizationService` and direct `nls.ts` calls
share the active catalog. Missing messages use the caller's English source message.

The Command Palette provides **Configure Display Language** and **Clear Display Language Preference**.
The picker displays local language metadata immediately and refreshes installed locales through
`ILanguagePackService.getInstalledLanguages()` in the background. It searches for additional
language packs through `IExtensionManagementService`. Selecting a package installs it, refreshes
the language catalogs, and selects its new locale. The Extensions entry opens the package browser.

Settings and the Command Palette apply selections in order. All windows sharing a profile follow
changes to `workbench.locale` through the existing user settings watcher. Each window resolves the
latest saved catalog without rewriting the preference or reloading the window. Clearing the
preference restores English. Electron also updates native menus.

The extension service refreshes translated declarations using the cached package catalog. Changing a
command's title or category preserves in-flight calls. Running SDK extensions receive a versioned
language and bundle update over the existing workspace event channel. Subsequent reads of
`ash.env.language`, `ash.l10n.bundle`, `ash.l10n.uri` and `ash.l10n.t()` use that update. Extensions
can [subscribe to `ash.env.onDidChangeLanguage`](../sdk/typescript/README.md#display-language-changes)
to rebuild cached strings and refresh their views once the new translations are available.
When the window supplies no translation bundle, the Node host checks the extension’s own
`l10n` directory at activation and on each language change. It tries the requested locale
and its base language before falling back to the source message.

Command titles registered with `localize2` resolve their value against the active catalog. Views that
keep rendered strings subscribe to `onDidChangeLanguage` and refresh their labels in place so that
focus, scroll position and unsent drafts survive the switch.

A successful installed-package refresh replaces the startup index atomically and removes uninstalled,
conflicting or damaged providers. Removing an optional language restores the fallback on the next startup. An unavailable backend
preserves the last validated startup index. Refreshing the index alone leaves the active catalog unchanged.

The [French example package](../localization/examples/fr/manifest.json) uses the Ash `ash-1` catalog
contract and translates a small part of the shell and display-language settings. Its static resource
is [localization/package.json](../localization/examples/fr/localization/package.json). The example is
not published; installation uses the existing signed Extensions distribution flow. It does not adapt
VS Code language-pack payloads.

The [Desktop language-pack smoke test](../test/smoke/areas/windows/display-language.spec.ts) installs a
French example package through Extensions, updates it to a second release and uninstalls it.
The next startup restores English UI and Git command labels.
Its isolated signed HTTPS source serves TUF metadata and both releases. The scenario asserts successful
HTTPS archive downloads with their actual lengths; the production Rust manager
verifies and extracts the packages, persists installations and serves localization capability resources.
The fixture never seeds the source cache, installation records or browser language index. Its test CA is
pinned only by the isolated product-services configuration, with TLS verification enabled and no system
trust changes. No public Marketplace upload is required. Separate scenarios cover
missing and damaged indexes, while the installation scenario also checks English fallback for an absent
message. No production Node language-pack path is involved.

The selected catalog is consumed by the Workbench menu/action layer, core View Container and
ViewPane titles, CompositeBar overflow labels, region accessibility labels, Settings navigation,
and Extensions discovery chrome. Domain-specific editor welcome text, chat content, terminal
profile names, diagnostics, and arbitrary server/user data remain English or source-provided until
their owners add stable bundle/key metadata. This is an explicit migration boundary, not a fallback
from Extensions.

Desktop and
browser profiles store their own display-language preference. The App Server remains locale-neutral
because it serves multiple clients. Extension hosts receive the initial language in the per-window
initialization snapshot. Terminal processes inherit the POSIX `locale` environment independently
of `workbench.locale`.

## Chromium display-language resources

Desktop packaging retains the locales in `localization/languages.json`, mapping `en` to `en-US`.
The filter runs on the extracted official Electron distribution before code signing. ICU data
remains available for international text and formatting. Other Ash display-language packs are
static product catalogs installed by Rust; they do not modify Chromium resources inside the
signed application. Chromium UI uses its available fallback language when the system locale is
not shipped.

A signed registry can be checked through the production Rust manager without launching an
extension process. Use an empty temporary state directory; the check installs the partial French
package, reads its catalog through a lease, then releases the lease and uninstalls the package:

```bash
./scripts/.venv/bin/python -B scripts/cargo.py run -p ash-core-plugins \
  --example localization_distribution_smoke -- \
  https://chogng.github.io/extensions/ \
  resources/product-services/extensions-root.json /absolute/path/to/empty-test-state
```

The first argument also accepts a locally signed distribution directory for release rehearsals.
