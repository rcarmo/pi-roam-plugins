import { verifiedBundleCommand } from "./release-download.ts";

export function validExecutionUser(user: string) {
	return user === "" || (/^[a-z_][a-z0-9_-]{0,31}$/.test(user) && user !== "root" && user !== "pi-hydra-link");
}

// A namespace label names one master's link on a shared machine. It is a
// filesystem path component, a systemd instance name and a socket filename
// on the guest, so it follows the installer's rules exactly: 1-32 lowercase
// letters, digits or hyphens, starting with a letter or digit, never ending
// with a hyphen, and never a reserved release-pointer name.
export function validNamespaceLabel(label: string) {
	return (
		/^[a-z0-9][a-z0-9-]{0,31}$/.test(label) && !label.endsWith("-") && label !== "current" && label !== "previous"
	);
}

// Slug an instance display name into a label, or undefined when nothing
// usable remains (including a reserved word).
export function slugNamespaceLabel(displayName: string | undefined) {
	if (!displayName) return undefined;
	const slug = displayName
		.normalize("NFKD")
		.replace(/[\u0300-\u036f]/g, "")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 32)
		.replace(/-+$/, "");
	return validNamespaceLabel(slug) ? slug : undefined;
}

// The suggested label for this instance: a slug of its display name when one
// exists, else the parent endpoint ID prefix the installer itself derives.
// Empty only when neither source yields a valid label.
export function suggestedNamespaceLabel(displayName: string | undefined, parentEndpointId: string) {
	const derived = parentEndpointId.slice(0, 8);
	return slugNamespaceLabel(displayName) ?? (validNamespaceLabel(derived) ? derived : "");
}

// Blank and the managed account name both keep the default installer behaviour,
// including reuse of a retained binding and support for old bundles. A blank
// label likewise leaves the installer to derive or reuse the namespace.
export function installerCommand(user: string, label = "") {
	const account = user && user !== "pi-hydra" ? ` --user ${user}` : "";
	const namespace = label ? ` --name ${label}` : "";
	return `sh ./install.sh${account}${namespace}`;
}

export type ArchiveDistribution = { readonly base: string; readonly x64: string; readonly arm64: string };

// Both installation paths use the same release names, download and digest check.
// These inputs are validated literals for the settings paste block, and fixed
// positional references in the server's private-stdin operation.
export function archivePreparation({ base, x64, arm64 }: ArchiveDistribution) {
	return [
		`case $(uname -m) in`,
		`  x86_64) a=x64 h=${x64} ;;`,
		`  aarch64|arm64) a=arm64 h=${arm64} ;;`,
		`  *) echo 'Unsupported architecture' >&2; exit 1 ;;`,
		`esac`,
		`d=$(mktemp -d); trap 'rm -rf -- "$d"' EXIT`,
		`cd "$d"`,
		`base="${base}"`,
		...verifiedBundleCommand("https"),
	];
}
