import { Button, CopyButton, Form, Input } from "@earendil-works/elanor-react";
import { type Context, defineFacet, type PersonId, Translations } from "@earendil-works/pi-roam/v1";
import {
	ActionRow,
	ErrorLine,
	type Held,
	NotAvailable,
	RowHeading,
	RowList,
	RowNote,
	useAction,
	useHeld,
	useMe,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { preferenceSection } from "@earendil-works/pi-roam/v1/web/preferences";
import { QrCode } from "@earendil-works/pi-roam/v1/web/things";
import { WorkingMark } from "@earendil-works/pi-roam/v1/web/transcript";
import {
	type PublicKeyCredentialCreationOptionsJSON,
	startRegistration,
	WebAuthnAbortService,
} from "@simplewebauthn/browser";
import { type ReactNode, useCallback, useEffect, useId, useRef, useState } from "react";
import { MyTurnstile, PATH, RETURN_KEY, type Snapshot } from "./contract.ts";
import { TurnstileIcon } from "./icon.js";
import { messages } from "./messages.ts";
import styles from "./preferences.module.css";

export default defineFacet((_host, self) => {
	preferenceSection(self, {
		name: "turnstile",
		title: messages.message("title"),
		icon: TurnstileIcon,
		component: Preferences,
	});
	self.contribute(Translations, messages.translations);
});

const READ = [] as const;
type Mine = Held<typeof MyTurnstile, typeof READ>;
type Key = NonNullable<Snapshot["account"]>["keys"][number];
type Editor =
	| { kind: "approve" | "grant" | "totp" | "disable" | "add" | "pause" | "resume" }
	| { kind: "rename" | "remove"; key: Key };

function Preferences() {
	const me = useMe();
	const [retry, setRetry] = useState(0);
	const hold = useHeld(MyTurnstile, me?.kind === "person" ? {} : undefined, READ);
	if (me?.kind !== "person") return null;
	switch (hold.kind) {
		case "loading":
			return <Loading>Loading Turnstile…</Loading>;
		case "failed":
			return <ErrorLine text={hold.error} />;
		case "unavailable":
			return <NotAvailable />;
		case "ready":
			return (
				<Account
					key={`${me.person}-${retry}`}
					retry={() => setRetry(retry + 1)}
					person={me.person}
					displayName={me.name}
					held={hold.held}
				/>
			);
	}
}

function Loading({ children }: { children: string }) {
	return (
		<output className={styles.actions}>
			<WorkingMark working /> <span>{children}</span>
		</output>
	);
}

function signInAgain() {
	try {
		sessionStorage.setItem(RETURN_KEY, String(Date.now() + 120_000));
	} catch {
		// Sign-in still works; return to the pane from Your settings.
	}
	location.assign(/^\/pwa(?:\/|$)/.test(location.pathname) ? `${PATH}?pwa=1` : PATH);
}

function Account({
	held,
	person,
	displayName,
	retry,
}: {
	held: Mine;
	person: PersonId;
	displayName: string;
	retry: () => void;
}) {
	const { overlap, error, pending } = useAction(held);
	const { read } = held.plain;
	const [snapshot, setSnapshot] = useState<Snapshot>();
	const [editor, setEditor] = useState<Editor>();
	const [dismissed, dismiss] = useState(false);
	const body = useRef<HTMLDivElement>(null);
	const close = useCallback((updated?: Snapshot) => {
		if (updated) setSnapshot(updated);
		setEditor(undefined);
		body.current?.focus();
	}, []);
	useEffect(() => {
		let current = true;
		void overlap((ctx) => read({}, ctx)).then((result) => {
			if (current && result.kind === "done") setSnapshot(result.value);
		});
		return () => {
			current = false;
		};
	}, [overlap, read]);
	if (!snapshot)
		return (
			<>
				{error ? <ErrorLine text={error} /> : <Loading>Loading Turnstile…</Loading>}
				{error && (
					<Button pending={pending} onClick={retry}>
						Try again
					</Button>
				)}
			</>
		);
	if (snapshot.person !== person || !snapshot.origin)
		return <RowNote>Open this Pi at a registered direct HTTPS address to manage Turnstile.</RowNote>;
	if (location.origin !== snapshot.origin)
		return <RowNote>Open Preferences at {snapshot.origin} to manage Turnstile.</RowNote>;
	const { account, mayManage, mayAddKey, offerKey, owner, freshOwner, paused } = snapshot;
	function open(next: Editor) {
		setEditor(next);
	}

	const suggest = offerKey && mayAddKey && !dismissed && !!snapshot.rpId;
	const hasPasskeyHere = !!snapshot.rpId && !!account?.keys.some((key) => key.rpId === snapshot.rpId);
	const ownerEntry = (
		<>
			<RowNote>
				Run this command on the Pi, then open the one-time owner link at this address and return to Turnstile:
			</RowNote>
			<RowList>
				<ValueRow
					label={<code>pi-roam login --link</code>}
					control={<CopyButton value="pi-roam login --link">Copy command</CopyButton>}
				/>
			</RowList>
		</>
	);
	return (
		<div ref={body} tabIndex={-1} className={styles.body}>
			{editor ? (
				<Edit key={editor.kind} change={setEditor} held={held} snapshot={snapshot} editor={editor} close={close} />
			) : (
				<>
					<RowList>
						<ValueRow label="Signed in as" value={displayName || "Your Pi account"} />
						<ValueRow
							label="Turnstile sign-in page"
							control={<CopyButton value={`${snapshot.origin}${PATH}`}>Copy address</CopyButton>}
						/>
					</RowList>
					{!account && mayManage && (
						<RowNote>Add a passkey or set up an authenticator app for the account you’re signed into.</RowNote>
					)}
					{!paused && !mayManage && (
						<>
							<RowHeading>Sign in again to set up Turnstile</RowHeading>
							{owner ? (
								ownerEntry
							) : (
								<>
									<RowNote>Copy your Pi ID and ask an owner for one-time approval.</RowNote>
									<RowList>
										<ValueRow label="Your Pi ID" control={<CopyButton value={person}>Copy ID</CopyButton>} />
										<ActionRow label="Enter owner approval" onChoose={() => open({ kind: "approve" })} />
									</RowList>
								</>
							)}
							{hasPasskeyHere && (
								<RowList>
									<ActionRow label="Sign in with a passkey" onChoose={signInAgain} />
								</RowList>
							)}
						</>
					)}
					{suggest && (
						<>
							<RowNote>Just signed in with a code? Add a passkey now to sign in without typing a code.</RowNote>
							<div className={styles.actions}>
								<Button onClick={() => open({ kind: "add" })}>Add passkey</Button>
								<Button hierarchy="tertiary" onClick={() => dismiss(true)}>
									Not now
								</Button>
							</div>
						</>
					)}
					{paused && <RowNote>Turnstile is paused for everyone. Native Pi Roam sign-in still works.</RowNote>}
					<RowHeading>Passkeys</RowHeading>
					<RowNote>Sign in with your device or password manager without typing a code.</RowNote>
					<RowList>
						{(account?.keys ?? []).map((key) => (
							<ValueRow
								key={key.id}
								label={key.name}
								description={[
									key.rpId ?? "Re-enrol to use this key",
									key.lastUsedAt === null
										? "Not used yet"
										: `Last used ${new Date(key.lastUsedAt).toLocaleDateString()}`,
								].join(" · ")}
								value={mayManage ? "Manage" : ""}
								onChoose={mayManage ? () => open({ kind: "rename", key }) : undefined}
							/>
						))}
						{!account?.keys.length && <ValueRow label="Saved passkeys" value="None" />}
						{mayAddKey && !!snapshot.rpId && !suggest && (
							<ActionRow label="Add passkey" onChoose={() => open({ kind: "add" })} />
						)}
					</RowList>
					<RowHeading>Authenticator app</RowHeading>
					{account?.totp ? (
						<RowNote>
							Copy the sign-in address into a private window and choose “Use a code instead”. Wait for a new code
							before testing and keep this tab open.
						</RowNote>
					) : (
						<RowNote>
							Use six-digit codes to sign in when a passkey isn’t available.
							{mayManage && " Scan the setup QR code in your authenticator app, then enter a code from the app."}
						</RowNote>
					)}
					<RowList>
						<ValueRow label="Six-digit codes" value={account?.totp ? "On" : "Off"} />
						{account?.totp && (
							<ValueRow
								label="Code sign-in name"
								value={<code>{account.label}</code>}
								description="Enter this if asked for an account."
							/>
						)}
						{mayManage && (
							<ActionRow
								label={account?.totp ? "Replace authenticator" : "Set up authenticator"}
								onChoose={() => open({ kind: "totp" })}
							/>
						)}
						{account?.totp && mayManage && (
							<ActionRow label="Turn off codes" danger onChoose={() => open({ kind: "disable" })} />
						)}
					</RowList>
					{owner && mayManage && !freshOwner && (
						<>
							<RowHeading>Owner controls</RowHeading>
							{ownerEntry}
						</>
					)}
					{freshOwner && (
						<>
							<RowHeading>Owner controls</RowHeading>
							{!paused && (
								<RowNote>Approve another person’s setup, or pause Turnstile for everyone on this Pi.</RowNote>
							)}
							<RowList>
								{!paused && (
									<ActionRow label="Make one-time approval" onChoose={() => open({ kind: "grant" })} />
								)}
								{snapshot.paused && (
									<ActionRow label="Resume local sign-in" onChoose={() => open({ kind: "resume" })} />
								)}
								<ActionRow
									label={snapshot.paused ? "Retry ending local sign-ins" : "Pause and end local sign-ins"}
									danger
									onChoose={() => open({ kind: "pause" })}
								/>
							</RowList>
						</>
					)}
				</>
			)}
		</div>
	);
}

type Preview = Awaited<ReturnType<Mine["plain"]["beginTotp"]>>;
type Grant = Awaited<ReturnType<Mine["plain"]["makeApproval"]>>;
function Edit({
	held,
	snapshot,
	editor,
	close,
	change,
}: {
	change: (next: Editor) => void;
	held: Mine;
	snapshot: Snapshot;
	editor: Editor;
	close: (updated?: Snapshot) => void;
}) {
	const rpc = held.plain;
	const action = useAction(held);
	const { overlap } = useAction(held);
	const [name, setName] = useState(editor.kind === "rename" ? editor.key.name : "");
	const [approval, setApproval] = useState("");
	const [code, setCode] = useState("");
	const [preview, setPreview] = useState<Preview>();
	const [grant, setGrant] = useState<Grant>();
	const [notice, setNotice] = useState("");
	const active = useRef(false);
	const attempt = useRef<string | undefined>(undefined);
	const prompting = useRef(false);
	const [browserOpen, setBrowserOpen] = useState(false);
	const { cancel } = rpc;
	const replacing = snapshot.account?.totp;
	const showFirstQr = editor.kind === "totp" && !replacing;
	const started = useRef(false);
	const expiresAt = preview?.expiresAt ?? grant?.expiresAt;
	const panel = useRef<HTMLDivElement>(null);
	const id = useId();
	useEffect(() => {
		panel.current?.focus();
	}, []);
	// Leaving Preferences also abandons an unfinished ceremony. No preview goes in the route or storage.
	useEffect(() => {
		active.current = true;
		return () => {
			active.current = false;
			if (prompting.current) WebAuthnAbortService.cancelCeremony();
			const id = attempt.current;
			attempt.current = undefined;
			if (id) void overlap((ctx) => cancel({ attempt: id }, ctx));
		};
	}, [cancel, overlap]);
	useEffect(() => {
		if (expiresAt === undefined) return;
		panel.current?.focus();
		const timer = setTimeout(() => close(), Math.max(0, expiresAt - Date.now()));
		return () => clearTimeout(timer);
	}, [expiresAt, close]);
	async function save(call: (ctx: Context) => Promise<Snapshot>) {
		const result = await action.run(call);
		if (result.kind === "done" && active.current) {
			attempt.current = undefined;
			close(result.value);
		}
	}
	const { run } = action;
	const { beginTotp } = rpc;
	const begin = useCallback(async () => {
		const result = await run((ctx) => beginTotp({}, ctx));
		if (result.kind !== "done") return;
		const setup = result.value;
		if (!active.current) {
			void overlap((ctx) => cancel({ attempt: setup.attempt }, ctx));
			return;
		}
		attempt.current = setup.attempt;
		setPreview(setup);
	}, [beginTotp, cancel, overlap, run]);
	useEffect(() => {
		if (showFirstQr && !started.current) {
			started.current = true;
			void begin();
		}
	}, [begin, showFirstQr]);
	async function register() {
		setNotice("");
		const result = await action.run(async (ctx) => {
			const setup = await rpc.beginPasskey({ name: name.trim() }, ctx);
			if (!active.current) {
				await cancel({ attempt: setup.attempt }, ctx);
				return;
			}
			attempt.current = setup.attempt;
			try {
				prompting.current = true;
				setBrowserOpen(true);
				const response = await startRegistration({
					optionsJSON: setup.options as PublicKeyCredentialCreationOptionsJSON,
				});
				prompting.current = false;
				setBrowserOpen(false);
				if (!active.current) return;
				return await rpc.finishPasskey({ attempt: setup.attempt, response }, ctx);
			} catch (error) {
				if (attempt.current) {
					attempt.current = undefined;
					void overlap((c) => cancel({ attempt: setup.attempt }, c));
				}
				if (!prompting.current) throw error;
				setNotice("Passkey setup was cancelled or unavailable. Try again on a supported device.");
			} finally {
				prompting.current = false;
				setBrowserOpen(false);
			}
		});
		if (result.kind === "done" && result.value && active.current) {
			attempt.current = undefined;
			close(result.value);
		}
	}
	const field = (label: string, value: string, set: (next: string) => void, maxLength = 64) => (
		<label className={styles.field} htmlFor={`${id}-${label.replaceAll(" ", "-")}`}>
			{label}
			<Input
				id={`${id}-${label.replaceAll(" ", "-")}`}
				autoComplete="off"
				autoCapitalize="none"
				spellCheck={false}
				readOnly={action.pending}
				value={value}
				onValueChange={set}
				maxLength={maxLength}
			/>
		</label>
	);
	function form(title: string, submit: string, body: ReactNode, run: () => void, disabled = false, danger = false) {
		return (
			<div ref={panel} tabIndex={-1} className={styles.panel}>
				<RowHeading>{title}</RowHeading>
				<Form
					onFormSubmit={() => {
						if (!disabled && !action.pending) run();
					}}
					aria-label={title}
				>
					<div className={styles.group}>
						{body}
						<ErrorLine text={notice || action.error} />
						<div className={styles.actions}>
							<Button
								type="submit"
								semantic={danger ? "negative" : "neutral"}
								disabled={disabled}
								pending={action.pending}
							>
								{submit}
							</Button>
							<Button
								type="button"
								hierarchy="tertiary"
								disabled={action.pending && !browserOpen}
								onClick={() => close()}
							>
								Cancel
							</Button>
						</div>
					</div>
				</Form>
			</div>
		);
	}
	const token = approval.trim();
	const label = name.trim();
	switch (editor.kind) {
		case "approve":
			return form(
				"Owner approval",
				"Use approval",
				<>
					<RowNote>Enter the one-time approval the Pi owner sent you. It works only for your account.</RowNote>
					{field("One-time approval", approval, setApproval, 1024)}
				</>,
				() => void save((ctx) => rpc.approve({ approval: token }, ctx)),
				!token,
			);
		case "grant": {
			if (grant)
				return (
					<div ref={panel} tabIndex={-1} className={styles.group}>
						<RowHeading>One-time approval</RowHeading>
						<RowNote>
							Share privately with {label} only. Expires at {new Date(grant.expiresAt).toLocaleTimeString()}.
						</RowNote>
						<code className={styles.value}>{grant.code}</code>
						<div className={styles.actions}>
							<CopyButton value={grant.code}>Copy approval</CopyButton>
							<Button onClick={() => close()}>Done</Button>
						</div>
					</div>
				);
			return form(
				"One-time approval",
				"Make approval",
				<>
					<RowNote>
						Verify who requested access. This lets them set up or manage sign-in for their own account.
					</RowNote>
					{field("Their Pi ID", name, setName, 1024)}
				</>,
				async () => {
					const result = await action.run((ctx) => rpc.makeApproval({ person: label as PersonId }, ctx));
					if (result.kind === "done") setGrant(result.value);
				},
				!label,
			);
		}
		case "pause":
			return form(
				"Pause local sign-in?",
				"Pause and sign out",
				<RowNote>Ends local sign-ins for everyone on this Pi. Other ways of signing in still work.</RowNote>,
				() =>
					void save(async (ctx) => {
						await rpc.endAllLocalSignIns({}, ctx);
						return rpc.read({}, ctx);
					}),
				false,
				true,
			);
		case "resume":
			return form(
				"Resume local sign-in?",
				"Resume",
				<RowNote>
					Turnstile first ends any remaining local sign-ins. Then people can use their saved passkeys and codes
					again.
				</RowNote>,
				() => void save((ctx) => rpc.resume({}, ctx)),
			);
		case "totp": {
			const title = replacing ? "Replace authenticator" : "Set up authenticator";
			if (!preview && showFirstQr && !action.error)
				return (
					<div ref={panel} tabIndex={-1} className={styles.group}>
						<RowHeading>{title}</RowHeading>
						<Loading>Preparing your QR code…</Loading>
						<div className={styles.actions}>
							<Button hierarchy="tertiary" onClick={() => close()}>
								Cancel
							</Button>
						</div>
					</div>
				);
			if (!preview)
				return form(
					title,
					replacing ? "Show QR code" : "Try again",
					<RowNote>
						{replacing
							? "Your old codes keep working until you verify the new app."
							: "Use an authenticator app that generates six-digit codes."}{" "}
						Keep the setup key private.
					</RowNote>,
					() => void begin(),
				);
			return form(
				title,
				replacing ? "Verify and replace" : "Verify",
				<>
					<RowNote>Scan this code in your authenticator app or enter the setup key manually.</RowNote>
					<QrCode label="Authenticator setup QR code" text={preview.uri} />
					<details>
						<summary>Enter setup key instead</summary>
						<code className={styles.value}>{preview.key}</code>
					</details>
					<label className={`${styles.field} ${styles.codeField}`} htmlFor={id}>
						Six-digit code
						<Input
							id={id}
							inputMode="numeric"
							autoComplete="one-time-code"
							maxLength={6}
							value={code}
							readOnly={action.pending}
							onValueChange={(next) => setCode(next.replace(/[^0-9]/g, "").slice(0, 6))}
							onPaste={(event) => {
								event.preventDefault();
								setCode(
									event.clipboardData
										.getData("text")
										.replace(/[^0-9]/g, "")
										.slice(0, 6),
								);
							}}
						/>
					</label>
				</>,
				() => void save((ctx) => rpc.finishTotp({ attempt: preview.attempt, code }, ctx)),
				!/^\d{6}$/.test(code),
			);
		}
		case "disable":
			return form(
				"Turn off codes?",
				"Turn off codes",
				<RowNote>
					Your current authenticator will no longer work for this account. Make sure you have another way to sign
					in.
				</RowNote>,
				() => void save((ctx) => rpc.disableTotp({}, ctx)),
				false,
				true,
			);
		case "add":
			return form(
				"Add passkey",
				"Continue",
				<>
					{field("Passkey name", name, setName)}
					<RowNote>
						Your browser asks where to save it. To use a phone, scan the QR code your browser shows.
					</RowNote>
				</>,
				() => void register(),
				!label,
			);
		case "rename":
			return form(
				"Manage passkey",
				"Save name",
				<>
					{field("Passkey name", name, setName)}
					<RowList>
						<ActionRow
							danger
							label="Remove passkey"
							disabled={action.pending}
							onChoose={() => change({ kind: "remove", key: editor.key })}
						/>
					</RowList>
				</>,
				() => void save((ctx) => rpc.renamePasskey({ id: editor.key.id, name: label }, ctx)),
				!label || label === editor.key.name,
			);
		case "remove":
			return form(
				"Remove passkey?",
				"Remove passkey",
				<RowNote>
					“{editor.key.name}” will no longer sign you in. This does not delete it from your device.
				</RowNote>,
				() => void save((ctx) => rpc.removePasskey({ id: editor.key.id }, ctx)),
				false,
				true,
			);
	}
}
