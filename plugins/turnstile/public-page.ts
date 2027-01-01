import { SIGN_IN_STORAGE } from "@earendil-works/pi-roam/v1";
import { PATH, PREFERENCES_PATH, RETURN_KEY } from "./contract.ts";

export function turnstilePage(nonce: string, passkeys: boolean): string {
	if (!/^[A-Za-z0-9+/_-]+=*$/.test(nonce)) throw new Error("Invalid nonce");
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover,interactive-widget=resizes-content">
<meta name="color-scheme" content="light dark">
<title>Turnstile · Sign in to Pi Roam</title>
<link rel="stylesheet" href="/fonts/elanor/niphra-sans.css">
<link rel="stylesheet" href="/fonts/elanor/niphra-mono.css">
<link rel="stylesheet" href="/tokens.css">
<style nonce="${nonce}">
/* Host tokens take precedence. The fallback palette also works without the public assets. */
:root {
 color-scheme: light dark;
 --fb-sans: "Niphra Sans", "Helvetica Neue", Arial, sans-serif;
 --fb-mono: "Niphra Mono", "SFMono-Regular", ui-monospace, Menlo, Monaco, Consolas, monospace;
 --semantic-font-family-ui: var(--primitive-font-family-sans-serif, var(--fb-sans));
 --fb-canvas: oklch(99.14% 0 0);
 --fb-ink: oklch(17.76% 0 0);
 --fb-muted: oklch(48.15% 0 0);
 --fb-primary: oklch(48.15% 0.075 231.49);
 --fb-primary-hover: oklch(44.62% 0.0663 231.49);
 --fb-primary-active: oklch(41.07% 0.0571 231.49);
 --fb-on-primary: oklch(97.31% 0 0);
 --fb-secondary: oklch(94.85% 0 0);
 --fb-secondary-hover: oklch(93.13% 0 0);
 --fb-info: oklch(48.15% 0.075 231.49);
 --fb-ghost-hover: oklch(48.15% 0.075 231.49 / 0.08);
 --fb-ghost-active: oklch(48.15% 0.075 231.49 / 0.14);
 --fb-edge: oklch(17.76% 0 0 / 0.1);
 --fb-focus-ring: oklch(56.88% 0.0921 231.49);
 --fb-focus-halo: oklch(56.88% 0.0921 231.49 / 0.35);
 --fb-neg-bg: oklch(94.85% 0.0065 25);
 --fb-neg-fg: oklch(48.15% 0.1571 25);
}
@media (prefers-color-scheme: dark) {
 :root {
  --fb-canvas: oklch(22.27% 0 0);
  --fb-ink: oklch(97.31% 0 0);
  --fb-muted: oklch(74.2% 0 0);
  --fb-primary-hover: oklch(51.65% 0.0828 231.49);
  --fb-primary-active: oklch(55.14% 0.0894 231.49);
  --fb-secondary: oklch(30.15% 0 0);
  --fb-secondary-hover: oklch(32.94% 0 0);
  --fb-info: oklch(74.2% 0.077 231.49);
  --fb-ghost-hover: oklch(65.56% 0.0959 231.49 / 0.08);
  --fb-ghost-active: oklch(65.56% 0.0959 231.49 / 0.14);
  --fb-edge: oklch(97.31% 0 0 / 0.12);
  --fb-focus-ring: oklch(65.56% 0.0959 231.49);
  --fb-focus-halo: oklch(65.56% 0.0959 231.49 / 0.5);
  --fb-neg-bg: oklch(30.15% 0.0508 25);
  --fb-neg-fg: oklch(82.81% 0.0491 25);
 }
}
*, *::before, *::after { box-sizing: border-box; }
[hidden] { display: none !important; }
body {
 --gutter: var(--semantic-dimension-space-gap-large, 1.5rem);
 margin: 0;
 min-block-size: 100vh;
 min-block-size: 100dvh;
 display: grid;
 place-items: center;
 padding-block: max(var(--gutter), env(safe-area-inset-top, 0px)) max(var(--gutter), env(safe-area-inset-bottom, 0px));
 padding-inline: max(var(--gutter), env(safe-area-inset-left, 0px)) max(var(--gutter), env(safe-area-inset-right, 0px));
 background: var(--semantic-color-background-canvas, var(--fb-canvas));
 color: var(--semantic-color-text-primary, var(--fb-ink));
 font: var(--semantic-typography-ui-primary, 400 1rem/1.5 var(--fb-sans));
}
main {
 inline-size: min(100%, 22rem);
 min-inline-size: 0;
 display: flex;
 flex-direction: column;
 gap: var(--semantic-dimension-space-gap-medium, 1rem);
}
h1 {
 margin: 0;
 font: var(--semantic-typography-heading-app-4, 500 1.5rem/1.333333 var(--fb-sans));
 letter-spacing: var(--semantic-typography-heading-app-4-letter-spacing, 0);
 text-wrap: pretty;
 overflow-wrap: anywhere;
}
#keys, form, .field {
 display: flex;
 flex-direction: column;
 gap: var(--semantic-dimension-space-gap-small, 0.5rem);
 min-inline-size: 0;
 margin: 0;
}
label { font: var(--semantic-typography-ui-label, 500 1rem/1.5 var(--fb-sans)); }
input, .primary {
 inline-size: 100%;
 min-block-size: var(--semantic-dimension-size-x-large, 3rem);
 padding-inline: var(--semantic-dimension-space-control-padding-inline-medium, 0.75rem);
}
input, button {
 border-radius: var(--semantic-dimension-radius-small, 0.1875rem);
 font: var(--semantic-typography-ui-primary, 400 1rem/1.5 var(--fb-sans));
 touch-action: manipulation;
}
input {
 min-inline-size: 0;
 padding-block: calc(var(--semantic-dimension-space-control-padding-block-small, 0.25rem) - var(--semantic-dimension-border-width-default, 1px));
 border: var(--semantic-dimension-border-width-default, 1px) solid var(--semantic-color-border-edge, var(--fb-edge));
 background: var(--semantic-color-background-fill-secondary, var(--fb-secondary));
 color: var(--semantic-color-text-primary, var(--fb-ink));
 transition: background-color var(--semantic-transition-feedback, 150ms ease-out), border-color var(--semantic-transition-feedback, 150ms ease-out);
}
input::placeholder { color: var(--semantic-color-text-secondary, var(--fb-muted)); }
input:focus { border-color: var(--semantic-color-focus-ring, var(--fb-focus-ring)); }
button {
 display: inline-flex;
 align-items: center;
 padding-block: var(--semantic-dimension-space-control-padding-block-small, 0.25rem);
 border: 0;
 cursor: pointer;
 user-select: none;
 -webkit-user-select: none;
 -webkit-tap-highlight-color: transparent;
 transition: background-color var(--semantic-transition-feedback, 150ms ease-out);
}
input:focus-visible, button:focus-visible {
 outline: var(--semantic-dimension-border-width-focus-halo, 0.1875rem) solid var(--semantic-color-focus-halo, var(--fb-focus-halo));
 outline-offset: 0;
}
button:disabled, input:disabled { cursor: not-allowed; opacity: var(--semantic-number-opacity-disabled, 0.4); }
.primary {
 justify-content: center;
 box-shadow: inset 0 0 0 var(--semantic-dimension-border-width-default, 1px) var(--semantic-color-border-edge, var(--fb-edge));
 background: var(--semantic-color-background-fill-primary, var(--fb-primary));
 color: var(--semantic-color-text-on-primary-fill, var(--fb-on-primary));
 white-space: nowrap;
}
.tertiary {
 align-self: flex-start;
 min-block-size: var(--semantic-dimension-size-medium, 2rem);
 margin-inline-start: calc(var(--semantic-dimension-space-control-padding-inline-small, 0.5rem) * -1);
 padding-inline: var(--semantic-dimension-space-control-padding-inline-small, 0.5rem);
 background: var(--semantic-color-background-fill-ghost, transparent);
 color: var(--semantic-color-text-information, var(--fb-info));
}
@media (hover: hover) {
 input:hover:not(:disabled, :focus) { background: var(--semantic-color-background-fill-secondary-hover, var(--fb-secondary-hover)); }
 .primary:hover:not(:disabled) { background: var(--semantic-color-background-fill-primary-hover, var(--fb-primary-hover)); }
 .tertiary:hover:not(:disabled) { background: var(--semantic-color-background-fill-ghost-hover, var(--fb-ghost-hover)); }
}
.primary:active:not(:disabled) { background: var(--semantic-color-background-fill-primary-active, var(--fb-primary-active)); }
.tertiary:active:not(:disabled) { background: var(--semantic-color-background-fill-ghost-active, var(--fb-ghost-active)); }
.otp-row {
 display: grid;
 grid-template-columns: minmax(0, 1fr) auto;
 gap: var(--semantic-dimension-space-gap-small, 0.5rem);
 align-items: center;
}
.otp-row .primary { inline-size: auto; padding-inline: var(--semantic-dimension-space-padding-x-large, 1rem); }
#code {
 font: 500 1.125rem/1.333333 var(--semantic-font-family-code, var(--fb-mono));
 font-variant-numeric: tabular-nums;
 letter-spacing: 0.18em;
}
.code-actions {
 display: flex;
 flex-wrap: wrap;
 gap: var(--semantic-dimension-space-gap-x-small, 0.25rem) var(--semantic-dimension-space-gap-medium, 1rem);
 margin-inline-start: calc(var(--semantic-dimension-space-control-padding-inline-small, 0.5rem) * -1);
}
.code-actions .tertiary { margin-inline-start: 0; }
.code-actions:not(:has(> :not([hidden]))) { display: none; }
.code-hint, #status, noscript {
 margin: 0;
 font: var(--semantic-typography-ui-secondary, 400 0.875rem/1.428571 var(--fb-sans));
}
.code-hint, noscript { color: var(--semantic-color-text-secondary, var(--fb-muted)); }
#status {
 padding: var(--semantic-dimension-space-padding-small, 0.375rem) var(--semantic-dimension-space-padding-large, 0.75rem);
 border-radius: var(--semantic-dimension-radius-small, 0.1875rem);
 background: var(--semantic-color-background-fill-secondary-negative, var(--fb-neg-bg));
 color: var(--semantic-color-text-on-secondary-fill-negative, var(--fb-neg-fg));
 overflow-wrap: anywhere;
}
#status:empty { display: none; }
@media (forced-colors: active) {
 button { outline: 1px solid ButtonBorder; outline-offset: -1px; }
 input { border-color: ButtonBorder; }
 input:focus-visible, button:focus-visible { outline-color: Highlight; }
}
</style>
</head><body><main><h1 id="title">Sign in to Pi Roam</h1>
<section id="keys"><button type="button" class="primary" id="key">Use a passkey</button><button type="button" class="tertiary" id="instead">Use a code instead</button></section>
<form id="accounts" autocomplete="off" hidden><div class="field"><label for="account">Account</label><input id="account" type="text" spellcheck="false" autocapitalize="none" autocomplete="off" maxlength="64" required></div><button type="submit" class="primary">Continue</button></form>
<form id="codes" hidden><p id="code-hint" class="code-hint">Use the six digits from your authenticator app.</p><div class="otp-row"><input id="code" type="text" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" placeholder="··· ···" aria-label="Six-digit code" aria-describedby="code-hint" required><button type="submit" class="primary">Verify</button></div></form>
<div class="code-actions"><button type="button" class="tertiary" id="change" hidden>Change account</button><button type="button" class="tertiary" id="back" hidden>Use a passkey</button></div>
<p id="status" role="status" aria-live="polite"></p><noscript>Enable JavaScript to sign in.</noscript></main>
<script nonce="${nonce}">
'use strict';
const $=id=>document.getElementById(id), K=window.PublicKeyCredential;
const policy=document.permissionsPolicy || document.featurePolicy;
let capable=${passkeys}&&!!(isSecureContext && K && navigator.credentials && navigator.credentials.get && window.AbortController);
if(policy && policy.allowsFeature && (!policy.features || policy.features().includes('publickey-credentials-get')) && !policy.allowsFeature('publickey-credentials-get')) capable=false;
let generation=0, controller, attempt, selectedLabel;
function begin(){generation++;if(controller)controller.abort();controller=window.AbortController?new AbortController():null;attempt=null;$('status').textContent='';return generation}
function show(view){$('title').textContent=view==='codes'?'Enter your code':view==='accounts'?'Enter your sign-in name':'Sign in to Pi Roam';for(const id of ['keys','accounts','codes'])$(id).hidden=id!==view;
 $('change').hidden=view!=='codes'||selectedLabel===undefined;$('back').hidden=view==='keys'||!capable;
 $('account').value='';$('code').value='';if(view==='accounts')$('account').focus();if(view==='codes'){$('codes').querySelector('button').disabled=false;$('code').focus()}}
// With the page's no-referrer policy, Firefox and WebKit send Origin: null on these POSTs.
// Override it for this same-origin request only. Never send the current URL's query or fragment.
const providerPath=${JSON.stringify(PATH)};
// This flag selects an app scope, never a destination supplied by the browser URL.
const rootPrefix = /(?:^\\?|&)pwa=1(?:&|$)/.test(location.search) ? '/pwa' : '';
async function post(route,body){const r=await fetch(providerPath+route,{method:'POST',mode:'same-origin',credentials:'same-origin',redirect:'error',referrerPolicy:'same-origin',referrer:location.origin+providerPath,cache:'no-store',signal:controller?controller.signal:undefined,headers:{'Content-Type':'application/json','X-Pi-Turnstile':'1'},body:JSON.stringify(body)});if(!r.ok)throw Error();return r.json()}
function done(result,fromCode){if(typeof result.token!=='string'||!result.token)throw Error();localStorage.setItem(${JSON.stringify(SIGN_IN_STORAGE)},result.token);
 const openPreferences=fromCode&&capable;
 if(openPreferences){try{sessionStorage.removeItem(${JSON.stringify(RETURN_KEY)})}catch{/* Sign-in still works. */}}
 location.replace(rootPrefix+(openPreferences?${JSON.stringify(PREFERENCES_PATH)}:'/'))}
function bytes(s){return Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0))}
function b64(b){return btoa(Array.from(new Uint8Array(b),n=>String.fromCharCode(n)).join('')).replace(/\\+/g,'-').replace(/\\//g,'_').replace(/=+$/,'')}
function options(o){if(K.parseRequestOptionsFromJSON)return K.parseRequestOptionsFromJSON(o);o.challenge=bytes(o.challenge);for(const d of o.allowCredentials||[])d.id=bytes(d.id);return o}
function assertion(c){if(c.toJSON)return c.toJSON();const r=c.response;return {id:c.id,rawId:b64(c.rawId),type:c.type,authenticatorAttachment:c.authenticatorAttachment,clientExtensionResults:c.getClientExtensionResults(),response:{authenticatorData:b64(r.authenticatorData),clientDataJSON:b64(r.clientDataJSON),signature:b64(r.signature),userHandle:r.userHandle?b64(r.userHandle):null}}}
const failure='Could not sign in. Try again.';
async function passkey(conditional){const g=begin();show('keys');$('key').disabled=!conditional;
 try{if(conditional && (!K.isConditionalMediationAvailable || !await K.isConditionalMediationAvailable()))return;if(g!==generation)return;
 const s=await post('passkey/start',{});if(g!==generation)return;
 const request={publicKey:options(s.options),signal:controller.signal};if(conditional)request.mediation='conditional';
 let c;try{c=await navigator.credentials.get(request)}catch(e){if(g!==generation)return;if(e.name==='NotSupportedError' && !conditional){capable=false;return startCode()}throw e}
 if(g!==generation)return;const result=await post('passkey/verify',{attempt:s.attempt,response:assertion(c)});if(g===generation)done(result,false)
 }catch{if(!conditional&&g===generation)$('status').textContent='Could not use a passkey. Try again or use a code.'}finally{if(g===generation)$('key').disabled=false}}
async function startCode(label){selectedLabel=label;const g=begin();show(label===undefined?'keys':'accounts');$('key').hidden=!capable;$('key').disabled=false;$('instead').disabled=true;$('accounts').querySelector('button').disabled=true;
 try{const s=await post('code/start',label===undefined?{}:{label});if(g!==generation)return;
 if(s.needsAccount===true){show('accounts');return}if(typeof s.attempt!=='string'||!s.attempt)throw Error();attempt=s.attempt;show('codes')
 }catch{if(g===generation){$('status').textContent=failure;if(label!==undefined)$('account').focus()}}finally{if(g===generation){$('instead').disabled=false;$('accounts').querySelector('button').disabled=false}}}
$('key').onclick=$('back').onclick=()=>{ $('instead').disabled=false;passkey(false) };
$('instead').onclick=()=>startCode();$('change').onclick=()=>{selectedLabel=undefined;begin();show('accounts');$('accounts').querySelector('button').disabled=false};
$('accounts').onsubmit=e=>{e.preventDefault();const label=$('account').value;$('account').value='';startCode(label)};
$('code').onpaste=e=>{const text=e.clipboardData?.getData('text');if(text===undefined)return;const field=$('code'),start=field.selectionStart??0,end=field.selectionEnd??start;e.preventDefault();field.value=(field.value.slice(0,start)+text+field.value.slice(end)).replace(/[^0-9]/g,'').slice(0,6);};
$('codes').onsubmit=async e=>{e.preventDefault();if(!attempt)return;const a=attempt,code=$('code').value,g=begin();$('code').value='';const button=$('codes').querySelector('button');button.disabled=true;
 try{const r=await post('code/verify',{attempt:a,code});if(g===generation)done(r,true)}catch{if(g===generation){await startCode(selectedLabel);if(generation===g+1)$('status').textContent=failure}}finally{if(g===generation)button.disabled=false}};
window.addEventListener('pagehide',()=>{selectedLabel=undefined;begin();$('account').value='';$('code').value=''});window.addEventListener('pageshow',e=>{if(e.persisted)location.reload()});
if(capable)passkey(true);else startCode();
</script></body></html>`;
}
