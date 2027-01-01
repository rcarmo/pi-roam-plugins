import { PATH, PREFERENCES_PATH, RETURN_KEY } from "./contract.ts";

export const AVAILABILITY_PATH = `${PATH}available`;
export const AVAILABILITY_HEADER = "X-Pi-Turnstile-Available";

// The Signed out view runs without a plugin web host. Add one native HTML link
// after Pi Roam renders its empty state. If that view changes, leave it alone.
export const signedOutLink = `(() => {
	if (window.top !== window || location.protocol !== 'https:') return;
	const path = ${JSON.stringify(PATH)};
	const find = () => document.querySelector('.pi-roam-signed-out main h1')?.parentElement;
	const mount = () => {
		const copy = find();
		if (!copy) return false;
		if (copy.querySelector('[data-turnstile-sign-in]')) return true;
		const link = document.createElement('a');
		link.href = /^\\/pwa(?:\\/|$)/.test(location.pathname || '') ? path + '?pwa=1' : path;
		link.textContent = 'Sign in with Turnstile';
		link.setAttribute('data-turnstile-sign-in', '');
		link.style.color = 'var(--semantic-color-text-link, LinkText)';
		link.style.textDecoration = 'underline';
		link.style.textUnderlineOffset = '0.2em';
		copy.append(link);
		return true;
	};
	void fetch(${JSON.stringify(AVAILABILITY_PATH)}, {
		mode: 'same-origin', credentials: 'omit', cache: 'no-store', redirect: 'error',
		referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(6000),
	}).then((response) => {
		if (response.status !== 204 || response.headers.get(${JSON.stringify(AVAILABILITY_HEADER)}) !== '1' || mount()) return;
		const observer = new MutationObserver(() => {
			if (mount()) { observer.disconnect(); clearTimeout(timer); }
		});
		const timer = setTimeout(() => observer.disconnect(), 8000);
		observer.observe(document.documentElement, { childList: true, subtree: true });
	}).catch(() => { /* Keep Pi Roam's own recovery instructions on network failure. */ });
})();`;

// A successful passkey sign-in lands at the root. Reopen Preferences once in
// the same tab, without leaving Pi's Android app scope. The marker is only a
// time limit; it carries no identity, credential or destination.
export const returnToPreferencesScript = `(() => {
	const prefix = location.pathname === '/pwa' || location.pathname === '/pwa/' ? '/pwa' : location.pathname === '/' ? '' : null;
	if (prefix === null || location.search || location.hash) return;
	try {
		const key = ${JSON.stringify(RETURN_KEY)};
		const until = Number(sessionStorage.getItem(key));
		sessionStorage.removeItem(key);
		const left = until - Date.now();
		if (left > 0 && left <= 120000) history.replaceState(history.state, '', prefix + ${JSON.stringify(PREFERENCES_PATH)});
	} catch { /* The person can reopen Turnstile from Your settings. */ }
})();`;
