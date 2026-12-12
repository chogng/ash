export {};

declare global {
	interface Window {
		ashChatGPTIntegration: {
			newChat(): void; draft(): string; readSavedMaterial(name: string): string | undefined; openedMaterial(): string | undefined; setOffline(offline: boolean): void; storageKeys(): readonly string[]; dictate(text: string, final: boolean): void; dictationStops(): number; setVisible(visible: boolean): void; setAshChatSelected(selected: boolean): void; setConfiguration(key: string, value: unknown): Promise<void>; showFind(): void; setMathEnabled(enabled: boolean): Promise<void>; setMathMacros(macros: Record<string, string>): Promise<void>; notifications(): readonly { id: number; message: string }[]; retryHistory(): Promise<void>; toggleArchivedProjects(): Promise<void>;
			switchAccount(): void;
			pauseMaterialRead(name: string): void;
			isMaterialReadPaused(): boolean;
			resumeMaterialRead(): Promise<void>;
			writeSavedMaterial(name: string, text: string): Promise<void>;
			openProjects(): Promise<void>;
			showChatSidebar(): Promise<void>;
			seedProjectPdfDraft(name: string): Promise<string>;
			readProjectPdfDraft(uri: string): Promise<{ backup: boolean; conversation: boolean; }>;
		};
	}
}
