import {
	imageLinks,
	Markdown,
	type MarkdownComponents,
	type MarkdownHeadingProps,
	type MarkdownRootComponentProps,
} from "@earendil-works/elanor-markdown/react";
import styles from "./compact-markdown.module.css";

const HEADING_TAG = { 1: "h4", 2: "h4", 3: "h5", 4: "h5", 5: "h6", 6: "h6" } as const;

function CompactHeading({ depth, children }: MarkdownHeadingProps) {
	const Tag = HEADING_TAG[depth];
	return (
		<Tag className={styles.heading} data-depth={depth} dir="auto">
			{children}
		</Tag>
	);
}

function CompactRoot({ onCopy, children }: MarkdownRootComponentProps) {
	return (
		<div className={styles.root} onCopy={onCopy}>
			{children}
		</div>
	);
}

const components: Partial<MarkdownComponents> = {
	...imageLinks,
	root: CompactRoot,
	heading: CompactHeading,
};

export function CompactMarkdown({ text }: { readonly text: string }) {
	return <Markdown breaks components={components} text={text} />;
}
