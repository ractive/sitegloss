/**
 * A mark's "needs attention" flag in the side panel (DEC-087, the server's
 * DEC-058): whether the flag may be set or cleared on a case here, what the
 * list's status filter counts of it, and its words. The view draws it.
 */

import {
	type Attention,
	type Case,
	GROUP_OF,
	type Mark,
	markStatus,
	type StatusGroup,
} from "../lib/case.ts";
import { caseSync, teamOf } from "./cloud-view.ts";
import type { PanelState } from "./state.ts";

/** What the list's status filter shows: a status group, or the flagged marks. */
export type MarkGroup = StatusGroup | "attention";

/** Whether the mark `a` is one of `group`. */
export const inGroup = (a: Mark, group: MarkGroup): boolean =>
	group === "attention"
		? a.attention !== undefined
		: GROUP_OF[markStatus(a)] === group;

/** How many marks of `c` are of `group`. */
export const groupCount = (c: Pick<Case, "marks">, group: MarkGroup): number =>
	c.marks.filter((a) => inGroup(a, group)).length;

/**
 * Whether the flag's commands are offered on the case `caseId` (DEC-087):
 * on a case of this browser, always; on the team's, where its server takes
 * the flag and the role may comment (whoever may ask about a mark in a
 * comment may flag it, the server's rule). `why`: in a title, why not.
 */
export function flagOffer(
	cloud: PanelState["cloud"],
	caseId: string,
): { offered: true } | { offered: false; why: string } {
	if (caseSync(cloud, caseId).kind !== "synced") return { offered: true };
	if (!cloud.flags)
		return {
			offered: false,
			why: "The team's server does not take this flag yet: ask in a comment on the mark instead",
		};
	const team = teamOf(cloud);
	if (!(team?.permissions.includes("comment:create") ?? false))
		return {
			offered: false,
			why: "Your role in the team does not allow comments, and so no flag",
		};
	return { offered: true };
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
