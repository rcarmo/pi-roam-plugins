// The corresponding ES module also runs directly in the issue workflow.
interface Maintainer {
	login: string;
	url?: string;
}
interface CatalogEntry {
	slug: string;
	pluginName?: string;
	title?: string;
	description?: string;
	tags?: readonly string[];
	owner?: Maintainer | null;
	contributors?: readonly Maintainer[];
}
interface RoadmapIcon {
	slug: string;
	pluginName?: string;
	title?: string;
	tierLabel?: string;
	subtitle?: string;
	summary?: string;
}
interface Target {
	slug: string;
	pluginName: string;
	title: string;
	description: string;
	tags: readonly string[];
	owner: Maintainer | null;
	contributors: readonly Maintainer[];
	shipped: boolean;
}
interface Issue {
	title?: string;
	body?: string;
	author?: string;
	labels?: readonly string[];
}
type Rank = { plugin: { slug: string }; score: number };
type TargetRank = Rank & { plugin: Target };
export const TRIAGE_THRESHOLD: number;
export const LABEL_COLOURS: readonly string[];
export function tokenize(input: string): string[];
export function labelColorForSlug(slug: string): string;
export function buildTriageTargets(
	catalog: { plugins?: readonly CatalogEntry[] },
	iconManifest?: { icons?: readonly RoadmapIcon[] } | null,
): Target[];
export function scoreTarget(target: Target, issue: Issue): number;
export function triageIssue(
	targets: readonly Target[],
	issue: Issue,
	threshold?: number,
): {
	matched: boolean;
	top: TargetRank | null;
	ranked: TargetRank[];
	labelName: string | null;
	comment: string | null;
	ownerLogin: string | null;
};
export function formatTriageComment(input: {
	plugin: { slug: string; pluginName: string; owner: Maintainer };
	ranked: readonly Rank[];
	issueAuthor?: string;
}): string;
