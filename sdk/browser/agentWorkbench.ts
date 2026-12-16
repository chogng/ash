/** Messages exchanged by a bundled Agent Window page and its document-scoped Webview. */
export type WorkbenchPick =
	| { kind: 'file'; label: string; extensions: string[] }
	| { kind: 'folder'; label: string };

export type WorkbenchRequest =
	| { type: 'draft'; prompt: string; picks?: WorkbenchPick[]; query?: string }
	| { type: 'refresh' }
	| { type: 'manage'; id: string; name: string };

export type WorkbenchEvent =
	| { type: 'initialize'; language: string; id: string; title: string; version: string }
	| { type: 'theme'; tokens: Record<string, string>; highContrast: boolean }
	| { type: 'status'; installed: string[]; servers: Record<string, string> }
	| { type: 'focus' };
