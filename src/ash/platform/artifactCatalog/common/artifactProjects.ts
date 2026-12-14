export const artifactProjectsChannel = 'artifactProjects';

export interface ArtifactProject {
	readonly id: string;
	readonly title: string;
	readonly linked: boolean;
	readonly createdAt: number;
}
