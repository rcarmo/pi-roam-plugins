// Localized UI labels for `rcarmo.sample`.

import { sendLabels } from "../../shared/send-to-agent/messages.ts";
import { samplePlugin } from "./plugin.ts";

export const messages = samplePlugin.messages({
	en: {
		...sendLabels,
		countContext: (name: string, count: number) => `${name}\nCount: ${count}`,
		kindTitle: "Sample counter",
		view: "Count",
		tickRead: "Read",
		tickWrite: "Count",
		increment: "+1",
	},
	de: {
		paneSendTitle: "An Agenten senden",
		paneSendNote: "Optionale Notiz",
		paneSendAction: "Senden",
		paneSendChat: "Im Chat posten",
		paneSendChatHint:
			"Eine Chatnachricht startet keinen Agentenlauf. Der Agent kann sie mit der nächsten Nachricht lesen.",
		paneSendHint:
			"Alle mit Lesezugriff auf diese Unterhaltung können die Nachricht sehen. Prüfe sie vor dem Senden auf private Angaben.",
		paneSendMissing: "Wähle etwas zum Teilen aus und öffne die Vorschau erneut.",
		paneSendTruncated: "Nur der angezeigte Ausschnitt wird gesendet.",
		countContext: (name: string, count: number) => `${name}\nStand: ${count}`,
		kindTitle: "Beispielzähler",
		view: "Stand",
		tickRead: "Lesen",
		tickWrite: "Zählen",
		increment: "+1",
	},
});
