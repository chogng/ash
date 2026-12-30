import { Lxicon } from '../../../../base/common/lxicons.js';
import { observableValue } from '../../../../base/common/observable.js';
import { URI } from '../../../../base/common/uri.js';
import { artifactProjectsChannel, type ArtifactProject } from '../../../../platform/artifactCatalog/common/artifactProjects.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import { IMainProcessService } from '../../../../platform/ipc/common/mainProcessService.js';
import { localize } from '../../../../nls.js';
import type { ArtifactCard, ArtifactCatalogSource } from '../../artifact/browser/artifactCatalog.js';

export interface IArtifactProjectService extends ArtifactCatalogSource {
	readonly _serviceBrand: undefined;
	save(folder: URI, mode: 'link' | 'copy'): Promise<boolean>;
	folder(id: string): Promise<URI>;
}

export const IArtifactProjectService = createServiceIdentifier<IArtifactProjectService>('projectArtifacts');

export class ArtifactProjectService implements IArtifactProjectService {
	declare readonly _serviceBrand: undefined;
	private readonly channel;
	readonly cards = observableValue<readonly ArtifactCard[]>('projectCards', []);
	readonly error = observableValue<string | undefined>('projectError', undefined);
	readonly isRestoring = observableValue('loadingProjects', false);
	readonly filterKind = 'project';
	private generation = 0;

	constructor(@IMainProcessService main: IMainProcessService) {
		this.channel = main.getChannel(artifactProjectsChannel);
		void this.refresh();
	}

	private async refresh(): Promise<void> {
		const generation = ++this.generation;
		this.isRestoring.set(true, undefined);
		this.error.set(undefined, undefined);
		try {
			const projects = await this.channel.call<ArtifactProject[]>('list');
			if (generation !== this.generation) return;
			this.cards.set(projects.map(project => {
				return {
					title: project.title, kind: 'project', owner: 'you', createdAt: project.createdAt,
					detail: project.linked ? localize({ bundle: 'ash.sessions', key: 'sessions.projects.linked' }, 'Linked folder')
						: localize({ bundle: 'ash.sessions', key: 'sessions.projects.owned' }, 'Independent project'),
					artifactResource: project.id,
					command: { id: 'sessions.artifacts.openProjectInCode', args: [project.id] },
					showDetailWithDate: true,
					contextActions: [{
						id: 'sessions.artifacts.runProjectTask', args: [project.id], icon: Lxicon.code,
						label: localize({ bundle: 'ash.sessions', key: 'sessions.projects.runTask' }, 'Run Task in Code…'),
					}],
				};
			}), undefined);
		} catch (cause) {
			if (generation === this.generation) this.error.set(localize({ bundle: 'ash.sessions', key: 'sessions.projects.loadFailed' }, 'Could not load projects. Check the storage location. {0}', String(cause)), undefined);
		} finally {
			if (generation === this.generation) this.isRestoring.set(false, undefined);
		}
	}

	async save(folder: URI, mode: 'link' | 'copy'): Promise<boolean> {
		const saved = await this.channel.call<boolean>(mode, folder.fsPath);
		if (saved) await this.refresh();
		return saved;
	}

	async folder(id: string): Promise<URI> {
		return URI.file(await this.channel.call<string>('directory', id));
	}
}
