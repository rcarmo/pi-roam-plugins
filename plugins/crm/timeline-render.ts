#!/usr/bin/env node
/** Render bounded, redacted CRM interaction snapshots as self-contained timeline widgets. */

import { mkdirSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const INTERACTION_KINDS = ["job", "review", "engagement", "relationship", "other"] as const;
export const EVENT_TYPES = [
	"email",
	"meeting",
	"call",
	"note",
	"pipeline",
	"shipment",
	"publication",
	"other",
] as const;
export const DIRECTIONS = ["in", "out", "neutral"] as const;
export const SOURCES = ["crm", "calendar", "attachment", "user", "derived", "other"] as const;

export type InteractionKind = (typeof INTERACTION_KINDS)[number];
export type EventType = (typeof EVENT_TYPES)[number];
export type Direction = (typeof DIRECTIONS)[number];
export type EventSource = (typeof SOURCES)[number];

export interface InteractionEvent {
	id: string;
	occurredAt: string;
	direction: Direction;
	type: EventType;
	actor: string;
	summary: string;
	source: EventSource;
	sourceId?: string | number | null;
}

export interface InteractionThread {
	id: string;
	title: string;
	kind: InteractionKind;
	context?: string | null;
	status?: string | null;
	events: InteractionEvent[];
}

export interface InteractionSnapshot {
	title: string;
	subtitle?: string | null;
	generatedAt: string;
	timezone: string;
	threads: InteractionThread[];
}

/** Escape text before placing it into HTML. */
export function escapeHtml(value: unknown): string {
	return String(value ?? "")
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;")
		.replaceAll("'", "&#39;");
}

/** Escape JSON so it cannot terminate an HTML script element. */
export function safeJson(value: unknown): string {
	return JSON.stringify(value)
		.replaceAll("<", "\\u003c")
		.replaceAll("\u2028", "\\u2028")
		.replaceAll("\u2029", "\\u2029");
}

function requiredText(value: unknown, label: string): string {
	if (typeof value !== "string" || !value.trim()) throw new Error(`${label} must be a non-empty string`);
	return value.trim();
}

function optionalText(value: unknown, label: string): string | null | undefined {
	if (value === undefined || value === null) return value;
	if (typeof value !== "string") throw new Error(`${label} must be a string`);
	return value.trim() || null;
}

function validDate(value: unknown, label: string): string {
	const text = requiredText(value, label);
	if (!Number.isFinite(Date.parse(text))) throw new Error(`${label} must be an ISO-like date`);
	return text;
}

/** Validate and normalize a redacted interaction snapshot. */
export function validateSnapshot(value: unknown): InteractionSnapshot {
	if (!value || typeof value !== "object") throw new Error("snapshot must be an object");
	const raw = value as Record<string, unknown>;
	const timezone = requiredText(raw.timezone, "timezone");
	try {
		new Intl.DateTimeFormat("en", { timeZone: timezone }).format(new Date());
	} catch {
		throw new Error("timezone must be a valid IANA timezone");
	}
	if (!Array.isArray(raw.threads)) throw new Error("threads must be an array");
	if (raw.threads.length > 100) throw new Error("snapshot cannot contain more than 100 threads");

	const threadIds = new Set<string>();
	const eventIds = new Set<string>();
	const threads = raw.threads.map((item, threadIndex) => {
		if (!item || typeof item !== "object") throw new Error(`thread ${threadIndex} must be an object`);
		const thread = item as Record<string, unknown>;
		const id = requiredText(thread.id, `thread ${threadIndex} id`);
		if (threadIds.has(id)) throw new Error(`duplicate thread id ${id}`);
		threadIds.add(id);
		if (!INTERACTION_KINDS.includes(thread.kind as InteractionKind)) throw new Error(`thread ${id} has invalid kind`);
		if (!Array.isArray(thread.events)) throw new Error(`thread ${id} events must be an array`);
		if (thread.events.length > 500) throw new Error(`thread ${id} cannot contain more than 500 events`);

		const events = thread.events
			.map((entry, eventIndex) => {
				if (!entry || typeof entry !== "object")
					throw new Error(`thread ${id} event ${eventIndex} must be an object`);
				const event = entry as Record<string, unknown>;
				const eventId = requiredText(event.id, `thread ${id} event ${eventIndex} id`);
				if (eventIds.has(eventId)) throw new Error(`duplicate event id ${eventId}`);
				eventIds.add(eventId);
				if (!DIRECTIONS.includes(event.direction as Direction))
					throw new Error(`event ${eventId} has invalid direction`);
				if (!EVENT_TYPES.includes(event.type as EventType)) throw new Error(`event ${eventId} has invalid type`);
				if (!SOURCES.includes(event.source as EventSource)) throw new Error(`event ${eventId} has invalid source`);
				const sourceId = event.sourceId;
				if (
					sourceId !== undefined &&
					sourceId !== null &&
					typeof sourceId !== "string" &&
					typeof sourceId !== "number"
				) {
					throw new Error(`event ${eventId} has invalid sourceId`);
				}
				return {
					id: eventId,
					occurredAt: validDate(event.occurredAt, `event ${eventId} occurredAt`),
					direction: event.direction as Direction,
					type: event.type as EventType,
					actor: requiredText(event.actor, `event ${eventId} actor`),
					summary: requiredText(event.summary, `event ${eventId} summary`),
					source: event.source as EventSource,
					sourceId: sourceId as string | number | null | undefined,
				} satisfies InteractionEvent;
			})
			.sort((a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt));

		return {
			id,
			title: requiredText(thread.title, `thread ${id} title`),
			kind: thread.kind as InteractionKind,
			context: optionalText(thread.context, `thread ${id} context`),
			status: optionalText(thread.status, `thread ${id} status`),
			events,
		} satisfies InteractionThread;
	});

	return {
		title: requiredText(raw.title, "title"),
		subtitle: optionalText(raw.subtitle, "subtitle"),
		generatedAt: validDate(raw.generatedAt ?? new Date().toISOString(), "generatedAt"),
		timezone,
		threads,
	};
}

/** Generate a responsive, searchable interaction timeline. */
export function renderTimeline(snapshot: InteractionSnapshot): string {
	const data = safeJson(snapshot);
	const pageTitle = escapeHtml(snapshot.title);
	const subtitle = escapeHtml(snapshot.subtitle ?? "Atomic CRM interactions in chronological order");
	return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${pageTitle}</title>
<style>
:root{color-scheme:light dark;--bg:var(--semantic-color-background-surface,light-dark(#fff,#20201f));--text:var(--semantic-color-text-primary,light-dark(#171716,#f2f2ee));--muted:var(--semantic-color-text-secondary,light-dark(#575752,#a8a8a2));--line:var(--semantic-color-border-secondary,light-dark(#cccac3,#51514a));--out:light-dark(#175c84,#74c4eb);--in:light-dark(#633b91,#c8a9ef);--activity:light-dark(#775218,#edc381);--space:var(--semantic-dimension-space-gap-small,.625rem)}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:16px/1.5 "Niphra Sans",system-ui,sans-serif;overflow-wrap:anywhere}main{max-width:65rem;margin:auto;padding:clamp(.75rem,4vw,2rem)}h1{font-size:1.35rem;margin:0}h2{font-size:1.05rem;margin:0}p{margin:.25rem 0}.meta,.sub,.gap,.source,footer{color:var(--muted);font-size:.875rem}.controls{margin:1rem 0;display:grid;gap:var(--space);max-width:38rem}.filters{display:flex;flex-wrap:wrap;gap:var(--space)}input,button{font:inherit;color:inherit;background:var(--bg);border:1px solid var(--muted);border-radius:.375rem;padding:.375rem .625rem}input{width:100%;min-width:0}button{cursor:pointer}button[aria-pressed=true]{border-color:currentColor;font-weight:650}button:focus-visible,input:focus-visible{outline:2px solid currentColor;outline-offset:2px}.thread{border-top:1px solid var(--line);padding:.75rem 0;margin-top:1rem}.timeline{display:grid;gap:var(--space);padding:0;list-style:none}.item{display:grid;grid-template-columns:11rem minmax(0,1fr);gap:var(--space);border-left:2px solid var(--line);padding-left:.625rem}.item.out{border-color:var(--out)}.item.in{border-color:var(--in)}.item.neutral{border-color:var(--activity)}time{color:var(--muted);font-variant-numeric:tabular-nums;font-size:.875rem}.who{font-weight:650}.desc{margin:0}.source{margin-left:var(--space)}footer{margin-top:1rem} @media(max-width:510px){.item{grid-template-columns:1fr;gap:0}}
</style></head><body><main><h1>${pageTitle}</h1><p class="sub">${subtitle}</p>
<div class="controls"><div><label for="search">Search threads and summaries</label><input id="search" type="search"></div><div class="filters" id="filters" role="group" aria-label="Filter by thread kind"></div></div>
<p class="meta" id="shown" role="status"></p><div id="grid"></div><footer id="foot"></footer></main>
<script id="crm-interactions" type="application/json">${data}</script><script>
const source = JSON.parse(document.getElementById('crm-interactions').textContent);
const kinds = ['all', ...new Set(source.threads.map(t => t.kind))];
const search = document.getElementById('search'), grid = document.getElementById('grid');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const when = new Intl.DateTimeFormat(undefined, {timeZone: source.timezone, year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'});
const day = new Intl.DateTimeFormat(undefined, {timeZone: source.timezone, year: 'numeric', month: 'short', day: 'numeric'});
const direction = {in:'Incoming', out:'Outgoing', neutral:'Activity'};
let active = 'all';
function duration(ms) {
  const mins = Math.floor(ms / 60000), hours = Math.floor(mins / 60), days = Math.floor(hours / 24);
  if (!mins) return '<1 min';
  if (!hours) return mins + ' min';
  if (!days) return hours + ' h' + (mins%60 ? ' ' + mins%60 + ' min' : '');
  return days + ' d' + (hours%24 ? ' ' + hours%24 + ' h' : '');
}
function row(e, i, events) {
  const at = new Date(e.occurredAt), prev = i ? Date.parse(events[i-1].occurredAt) : null;
  return '<li class="item '+esc(e.direction)+'"><time datetime="'+esc(e.occurredAt)+'">'+esc(when.format(at))+'</time><div><span class="who">'+esc(e.actor)+'</span><span class="source">'+esc(direction[e.direction]+' · '+e.type+' · '+e.source+(e.sourceId!=null?' #'+e.sourceId:''))+'</span><p class="desc">'+esc(e.summary)+'</p>'+(prev!==null?'<span class="gap">'+esc(duration(at-prev))+' after previous</span>':'')+'</div></li>';
}
function render() {
  const q = search.value.trim().toLowerCase();
  const visible = source.threads.filter(t => (active==='all'||t.kind===active) && (!q || [t.title,t.context,t.status,...t.events.flatMap(e=>[e.actor,e.summary,e.type])].join(' ').toLowerCase().includes(q)));
  document.getElementById('shown').textContent = visible.length ? visible.length+' of '+source.threads.length+' threads' : 'No matching interaction threads';
  grid.innerHTML = visible.map(t => {
    const count=t.events.length, elapsed = count>1 ? duration(Date.parse(t.events[count-1].occurredAt)-Date.parse(t.events[0].occurredAt))+' end-to-end' : '';
    return '<section class="thread"><h2>'+esc(t.title)+'</h2><p class="meta">'+esc([t.kind,t.context,t.status,count+' interaction'+(count===1?'':'s'),elapsed].filter(Boolean).join(' · '))+'</p>'+(count?'<ol class="timeline">'+t.events.map(row).join('')+'</ol>':'')+'</section>';
  }).join('');
}
const buttons = kinds.map(k => {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = k[0].toUpperCase()+k.slice(1);
  button.setAttribute('aria-pressed', String(k===active));
  button.onclick = () => {active=k; buttons.forEach((b,i)=>b.setAttribute('aria-pressed',String(kinds[i]===active))); render();};
  document.getElementById('filters').append(button);
  return button;
});
document.getElementById('foot').textContent='Snapshot '+day.format(new Date(source.generatedAt))+' · '+source.timezone+' · raw message bodies and private meeting details omitted';
search.addEventListener('input', render);
render();
</script></body></html>`;
}

function arg(name: string): string | undefined {
	const index = process.argv.indexOf(name);
	return index >= 0 ? process.argv[index + 1] : undefined;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const input = arg("--input");
	const output = arg("--output");
	if (!input || !output) throw new Error("Usage: timeline-render.ts --input snapshot.json --output timeline.html");
	const snapshot = validateSnapshot(JSON.parse(await readFile(resolve(input), "utf8")));
	const target = resolve(output);
	mkdirSync(dirname(target), { recursive: true });
	await writeFile(target, renderTimeline(snapshot), { mode: 0o600 });
	// biome-ignore lint/suspicious/noConsole: The standalone CLI returns JSON on stdout.
	console.log(
		JSON.stringify({
			output: target,
			threads: snapshot.threads.length,
			events: snapshot.threads.reduce((n, thread) => n + thread.events.length, 0),
		}),
	);
}
