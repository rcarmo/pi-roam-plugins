import { Button, Card, Checkbox, Field, Input, Stack, Switch } from "@earendil-works/elanor-react";
import type { Config, SlotComponent } from "@puckeditor/core";
import { type CSSProperties, createContext, type ReactNode, useContext, useState } from "react";
import { MetricCell, MetricGrid } from "../../shared/metric-grid/metric-grid.tsx";
import { ZoomStrip } from "../../shared/navigation-controls/zoom-strip.tsx";
import { sparklinePath } from "../../shared/sparkline/path.ts";
import { Sparkline } from "../../shared/sparkline/sparkline.tsx";
import { TargetPicker } from "../../shared/target-picker/target-picker.tsx";
import {
	type Artboard,
	BLOCKS,
	type Block,
	type Design,
	isContainer,
	resolvePaint,
	type VisualProps,
} from "./model.ts";
import styles from "./puck.module.css";
import { svgImageSource } from "./svg.ts";

// The public require entry is the Chord-compatible distribution for this pin.
const { Render } = require("@puckeditor/core/rsc") as typeof import("@puckeditor/core/rsc");
const PaletteContext = createContext<Pick<Design, "tokens">>({ tokens: [] });
const InFlow = createContext(false);
const Editing = createContext(false);
type RenderProps = VisualProps & { id: string; children?: SlotComponent };
const noop = () => {};

function paintStyle(p: RenderProps, design: Pick<Design, "tokens">): CSSProperties {
	const resolved = (value: string | undefined) => resolvePaint(design, value);
	const paint = resolved(p.fill),
		edge = resolved(p.border);
	return {
		backgroundColor: paint,
		color: resolved(p.ink),
		border: edge && `${p.borderWidth ?? 1}px solid ${edge}`,
		borderRadius: p.radius,
		opacity: p.opacity,
		boxShadow: p.shadow ? "var(--semantic-elevation-shadow-3, 0 2px 6px #0004)" : undefined,
		fontSize: p.fontSize,
		fontWeight: p.bold ? 700 : undefined,
	};
}
function SharedPicker({ label, detail }: { label: string; detail: string }) {
	const [value, setValue] = useState("first");
	return (
		<TargetPicker
			label={label}
			value={value}
			onChange={setValue}
			items={[
				{ value: "first", label },
				{ value: "second", label: detail },
			]}
		/>
	);
}
function ArtComponent({ block, props: p }: { block: Block; props: RenderProps }) {
	const design = useContext(PaletteContext);
	const flow = useContext(InFlow);
	const editing = useContext(Editing);
	if (p.hidden) return null;
	const style = paintStyle(p, design);
	const { name, text = name, detail = "", checked, children: Children } = p;
	const mode = p.layout ?? "free";
	const semantic = p.tone === "danger" ? "negative" : p.tone === "success" ? "positive" : "neutral";
	const buttonTone = p.tone === "info" ? "information" : p.tone === "warning" ? "warning" : undefined;
	const buttonPaint: CSSProperties = buttonTone
		? p.hierarchy === "primary"
			? {
					backgroundColor: `var(--semantic-color-background-fill-primary-${buttonTone})`,
					color: "var(--semantic-color-text-on-primary-fill)",
				}
			: {
					color: `var(--semantic-color-text-${buttonTone})`,
					...(p.hierarchy !== "tertiary" && { borderColor: `var(--semantic-color-border-${buttonTone})` }),
				}
		: {};
	const buttonStyle = { ...buttonPaint };
	for (const [key, value] of Object.entries(style))
		if (value !== undefined) Object.assign(buttonStyle, { [key]: value });
	let element: ReactNode;
	if (Children) {
		const stackStyle: CSSProperties = {
			position: "relative",
			height: "100%",
			boxSizing: "border-box",
			padding: p.padding,
			...(mode === "free" ? {} : { gap: p.gap, alignItems: p.align }),
			...(mode === "grid"
				? { display: "grid", gridTemplateColumns: `repeat(${p.columns ?? 2}, minmax(0, 1fr))` }
				: mode === "free"
					? {}
					: { display: "flex", flexDirection: mode, flexWrap: p.wrap ? "wrap" : "nowrap" }),
		};
		const children = (
			<InFlow.Provider value={mode !== "free"}>
				<Children data-puck-slot={p.id} style={stackStyle} />
			</InFlow.Provider>
		);
		element =
			block === "Card" ? (
				<Card padded={false} style={{ height: "100%", ...style }}>
					{children}
				</Card>
			) : (
				children
			);
	} else
		switch (block) {
			case "Heading":
				element = <strong className={styles.artHeading}>{text}</strong>;
				break;
			case "Text":
				element = <span className={styles.artText}>{text}</span>;
				break;
			case "Rectangle":
			case "Ellipse":
				element = null;
				break;
			case "Divider":
				element = <hr className={styles.artDivider} />;
				break;
			case "Svg":
				element = p.svg ? <img draggable={false} alt={name} src={svgImageSource(p.svg)} /> : null;
				break;
			case "Button":
				element = (
					<Button
						hierarchy={p.hierarchy ?? "secondary"}
						density={p.density}
						semantic={semantic}
						style={{ width: "100%", ...buttonStyle }}
					>
						{text}
					</Button>
				);
				break;
			case "Input":
				element = (
					<Field.Root>
						<Field.Label>{text}</Field.Label>
						<Input placeholder={detail} />
					</Field.Root>
				);
				break;
			case "Switch":
				element = (
					<Stack direction="row" align="center" gap="small">
						<Switch.Root aria-label={text} defaultChecked={checked}>
							<Switch.Thumb />
						</Switch.Root>
						<span aria-hidden="true">{text}</span>
					</Stack>
				);
				break;
			case "Checkbox":
				element = (
					<Stack direction="row" align="center" gap="small">
						<Checkbox.Root aria-label={text} defaultChecked={checked}>
							<Checkbox.Indicator />
						</Checkbox.Root>
						<span aria-hidden="true">{text}</span>
					</Stack>
				);
				break;
			case "Sparkline": {
				const path = sparklinePath((p.values ?? "3,5,4,8").split(",").map(Number), p.width, p.height);
				element = (
					<span role="img" aria-label={name}>
						<Sparkline
							width={p.width}
							height={p.height}
							strokePath={path}
							tone={p.tone === "info" ? "cpu" : "neutral"}
							severity={p.tone === "danger" ? "critical" : p.tone === "warning" ? "warning" : "normal"}
						/>
					</span>
				);
				break;
			}
			case "MetricGrid":
				element = (
					<MetricGrid>
						<MetricCell label={text} value={detail || "128"} />
					</MetricGrid>
				);
				break;
			case "TargetPicker":
				element = <SharedPicker label={text} detail={detail || "Alternative"} />;
				break;
			case "ZoomStrip":
				element = (
					<ZoomStrip
						value="100%"
						labels={{ group: name, zoomIn: "Zoom in", zoomOut: "Zoom out", fit: "Fit" }}
						onStep={noop}
						onFit={noop}
						canZoomIn={false}
						canZoomOut={false}
					/>
				);
				break;
			default:
				element = null;
		}
	const inline = block === "Button" || block === "Card";
	return (
		<div
			data-puck-node={p.id}
			data-puck-block={block}
			className={styles.artNode}
			style={{
				...(!inline ? style : {}),
				...((block === "Rectangle" || block === "Ellipse") && !style.backgroundColor
					? { backgroundColor: "var(--semantic-surface-accent, #4682b4)" }
					: {}),
				...(block === "Ellipse" ? { borderRadius: "50%" } : {}),
				position: flow ? "relative" : "absolute",
				...(!flow ? { left: p.x, top: p.y } : {}),
				width: p.width,
				height: p.height,
			}}
		>
			{editing && !Children ? (
				<div inert className={styles.inertControl}>
					{element}
				</div>
			) : (
				element
			)}
		</div>
	);
}

const registry: Config = {
	components: Object.fromEntries(
		BLOCKS.map((block) => {
			const render = (props: Record<string, unknown>) => (
				<ArtComponent block={block} props={props as unknown as RenderProps} />
			);
			return [block, { ...(isContainer(block) ? { fields: { children: { type: "slot" as const } } } : {}), render }];
		}),
	),
};

export function RenderArtboard({
	board,
	tokens,
	editing,
}: {
	board: Artboard;
	tokens: Design["tokens"];
	editing: boolean;
}) {
	return (
		<PaletteContext.Provider value={{ tokens }}>
			<Editing.Provider value={editing}>
				<Render config={registry} data={board.data} />
			</Editing.Provider>
		</PaletteContext.Provider>
	);
}
