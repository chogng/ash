import type { Page } from '@playwright/test';
import { glob, readFile, writeFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { IStorageEntry, IStorageIdentity, IStorageSnapshot } from '../../src/ash/platform/storage/common/storageIpc.js';
import type { ElectronApplicationLaunchResult } from './playwrightElectron.js';
import type { PlaywrightApplication } from './playwrightDriver.js';

// An update restart restores both window kinds regardless of the selected startup window.
export async function quitForUpdate(session: ElectronApplicationLaunchResult, userDataDirectory: string): Promise<void> {
	const updateRestartVersion = await session.application.evaluate(({ app }) => app.getVersion());
	await session.quit();
	const path = join(userDataDirectory, 'User', 'globalStorage', 'storage.json');
	const state = JSON.parse(await readFile(path, 'utf8'));
	await writeFile(path, JSON.stringify({ ...state, updateRestartVersion }));
}

export async function readDesktopStorage(directory: string): Promise<IStorageSnapshot[]> {
	const snapshots: IStorageSnapshot[] = [];
	const root = join(directory, 'User');
	for await (const file of glob(['globalStorage/state.vscdb', 'profiles/*/globalStorage/state.vscdb', 'workspaceStorage/*/state.vscdb'], { cwd: root })) {
		const db = new DatabaseSync(join(root, file), { readOnly: true });
		try {
			db.exec('PRAGMA busy_timeout = 1000; BEGIN');
			if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'Scopes'").get()) continue;
			for (const row of db.prepare('SELECT scope, revision FROM Scopes').all()) {
				const [scope, id] = JSON.parse(String(row.scope));
				const values = db.prepare('SELECT key, value FROM ItemTable WHERE scope = ?').all(row.scope);
				const entries = Object.fromEntries(values.map(item => [JSON.parse(String(item.key)), JSON.parse(String(item.value))]));
				snapshots.push({ identity: { scope, id }, revision: Number(row.revision), isNew: false, entries });
			}
		} finally { db.close(); }
	}
	return snapshots;
}

export async function readStorageEntries(application: PlaywrightApplication, page: Page, identity: IStorageIdentity): Promise<Readonly<Record<string, IStorageEntry>>> {
	if ('windows' in application) {
		const directory = await application.evaluate(({ app }) => app.getPath('userData'));
		return (await readDesktopStorage(directory)).find(snapshot => snapshot.identity.scope === identity.scope && snapshot.identity.id === identity.id)?.entries ?? {};
	}
	return page.evaluate(identity => {
		const key = `ash.storage.${identity.scope}${identity.scope === 'application' ? '' : `.${encodeURIComponent(identity.id)}`}`;
		const value = localStorage.getItem(key);
		return value ? JSON.parse(value).entries : {};
	}, identity);
}

/** Arranges persisted input before the next renderer reads it, without exposing a test API in production. */
export async function seedStorageOnNextLoad(application: PlaywrightApplication, page: Page, identity: IStorageIdentity, entries: Readonly<Record<string, IStorageEntry | null>>): Promise<void> {
	if ('windows' in application) {
		const modulePath = resolve(import.meta.dirname, '../../.build/desktop/main/src/ash/platform/storage/electron-main/storageMainService.js');
		await application.evaluate((_electron, { modulePath, identity: target, entries }) => {
			const require = process.getBuiltinModule('module').createRequire(modulePath);
			const { StorageMainService } = require(modulePath);
			const original = StorageMainService.prototype.getItems;
			StorageMainService.prototype.getItems = async function (identity: IStorageIdentity) {
				if (identity.scope !== target.scope || identity.id !== target.id) {
					return original.call(this, identity);
				}
				// This fixture is consumed once; subsequent writes and reloads use the unmodified owner.
				StorageMainService.prototype.getItems = original;
				await original.call(this, identity);
				for (const [key, entry] of Object.entries(entries)) { await this.updateItems(identity, key, entry); }
				return original.call(this, identity);
			};
		}, { modulePath, identity, entries });
		return;
	}
	await page.addInitScript(({ identity, entries, marker }) => {
		if (sessionStorage.getItem(marker)) { return; }
		const key = `ash.storage.${identity.scope}${identity.scope === 'application' ? '' : `.${encodeURIComponent(identity.id)}`}`;
		const source = localStorage.getItem(key);
		const document = source ? JSON.parse(source) : { version: 1, entries: {} };
		for (const [key, entry] of Object.entries(entries)) {
			if (entry === null) { delete document.entries[key]; }
			else { document.entries[key] = entry; }
		}
		localStorage.setItem(key, JSON.stringify(document));
		sessionStorage.setItem(marker, 'true');
	}, { identity, entries, marker: `ash-storage-fixture-${randomUUID()}` });
}
