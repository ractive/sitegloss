/**
 * A mark's "needs attention" flag in the side panel (DEC-087, the server's
 * DEC-058): whether the flag may be set or cleared on a case here, and its
 * words. The view draws it; the list's filter is `mark-filter.ts`.
 */

import type { Attention } from "../lib/case.ts";
import { type FlagOffer, flagOfferOf } from "../lib/flag-offer.ts";
import { caseSync, teamOf } from "./cloud-view.ts";
import type { PanelState } from "./state.ts";

/**
 * Whether the flag's commands are offered on the case `caseId` (DEC-087),
 * by `flagOfferOf`: where they are not, they are left out.
 */
export function flagOffer(
	cloud: PanelState["cloud"],
	caseId: string,
): FlagOffer {
	return flagOfferOf({
		synced: caseSync(cloud, caseId).kind === "synced",
		takes: cloud.flags,
		known: cloud.flagsKnown,
		mayComment: teamOf(cloud)?.permissions.includes("comment:create") ?? false,
	});
}

/** The most of a flag's note the sign's title carries; the opened mark has it whole. */
const SIGN_NOTE = 120;

/** What the sign says: "Needs attention", and the start of the note when there is one (the web app's words). */
export function attentionLabel(f: Attention): string {
	const note = (f.note ?? "").replace(/\s+/g, " ").trim();
	if (!note) return "Needs attention";
	const points = [...note];
	return `Needs attention: ${points.length <= SIGN_NOTE ? note : `${points.slice(0, SIGN_NOTE).join("")}…`}`;
}

/** "1 needs attention", "3 need attention": the badge's words (the web app's). */
export const needAttention = (n: number): string =>
	`${n} ${n === 1 ? "needs" : "need"} attention`;

/** "1 mark needs attention", "3 marks need attention": the same, for a title or a screen reader. */
export const marksNeedAttention = (n: number): string =>
	`${n} mark${n === 1 ? " needs" : "s need"} attention`;
