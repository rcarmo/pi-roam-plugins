// The bookmarklet a webhook offers: it sends the page it is pressed on (address, title, selection).

import type { WebhookMethod } from "./contract.ts";

/** A bookmarklet posting the page's address, title and selection (no-cors: it needs no answer). */
export function bookmarklet(url: string, methods: readonly WebhookMethod[]): string {
	if (methods.includes("POST")) {
		return `javascript:(()=>{fetch(${JSON.stringify(url)},{method:"POST",mode:"no-cors",headers:{"content-type":"text/plain"},body:JSON.stringify({url:location.href,title:document.title,selection:String(getSelection())})})})()`;
	}
	return `javascript:(()=>{const u=new URL(${JSON.stringify(url)});u.searchParams.set("url",location.href);u.searchParams.set("title",document.title);new Image().src=u.href})()`;
}

/** An opt-in bookmarklet that submits or navigates synchronously into a new tab. */
export function redirectingBookmarklet(url: string, methods: readonly WebhookMethod[]): string {
	const target = JSON.stringify(url);
	const start = [
		"javascript:(()=>{",
		'const cap=(s,n)=>s.replace(/\\r\\n?|\\n/g,"\\r\\n").slice(0,n).replace(/\\r$/,"");',
		'const fields=[["url",cap(location.href,2000)],["title",cap(document.title,200)]];',
	];
	if (methods.includes("POST")) {
		// Check encoded size as well as field lengths: percent-encoded Unicode can expand past the form parser's cap.
		return [
			...start,
			'fields.push(["selection",cap(String(getSelection()),2000)]);',
			"while(new URLSearchParams(fields).toString().length>8192){const field=fields.findLast(([,value])=>value.length>0);field[1]=cap(field[1],Math.max(0,field[1].length-128));}",
			`const form=document.createElement("form");form.method="post";form.action=${target};`,
			'form.target="_blank";form.rel="noopener noreferrer";form.acceptCharset="UTF-8";form.enctype="application/x-www-form-urlencoded";form.hidden=true;',
			'for(const [name,value] of fields){const field=document.createElement("input");field.type="hidden";field.name=name;field.value=value;form.append(field);}',
			"document.body.append(form);form.submit();form.remove();})()",
		].join("");
	}
	return [
		...start,
		`const u=new URL(${target});for(const [name,value] of fields)u.searchParams.set(name,value);`,
		'const link=document.createElement("a");link.href=u.href;link.target="_blank";link.rel="noopener noreferrer";link.hidden=true;',
		"document.body.append(link);link.click();link.remove();})()",
	].join("");
}
