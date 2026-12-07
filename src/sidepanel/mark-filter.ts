/**
 * The status filter of a case's list of marks (DEC-090), as the web app has
 * it: a chip per status, several at once, none for all of them (all five
 * chosen is all of them too), and "Needs attention" (DEC-087), which leaves
 * only the flagged marks of the statuses chosen. Pure: the view draws it,
 * `main.ts` keeps it in the panel's state.
 */

import {
	type Case,
	MARK_STATUSES,
	type Mark,
	type MarkStatus,
	markStatus,
	statusWord,
} from "../lib/case.ts";

export interface MarkFilter {
	/** The statuses chosen, in the statuses' order; none: every status. */
	statuses: readonly MarkStatus[];
	/** Only the marks flagged as needing attention. */
	attention: boolean;
}

/** No filter: every mark. */
export const NO_FILTER: MarkFilter = { statuses: [], attention: false };

/** The marks to verify: Start verifying's filter. */
export const ONLY_FIXED: MarkFilter = { statuses: ["fixed"], attention: false };

export const isOnlyFixed = (f: MarkFilter): boolean =>
	!f.attention && f.statuses.length === 1 && f.statuses[0] === "fixed";

export const isFilterOn = (f: MarkFilter): boolean =>
	f.statuses.length > 0 || f.attention;

/** Whether mark `a` is one the filter shows. */
export const passesFilter = (a: Mark, f: MarkFilter): boolean =>
	(!f.attention || a.attention !== undefined) &&
	(f.statuses.length === 0 || f.statuses.includes(markStatus(a)));

/** How many marks of `c` the filter shows. */
export const filterCount = (c: Pick<Case, "marks">, f: MarkFilter): number =>
	c.marks.filter((a) => passesFilter(a, f)).length;

/**
 * The filter with `status` chosen, or no longer chosen, the statuses kept in
 * their order. All five chosen is no status filter: every mark again.
 */
export function toggleStatus(f: MarkFilter, status: MarkStatus): MarkFilter {
	const on = f.statuses.includes(status);
	const statuses = MARK_STATUSES.filter((one) =>
		one === status ? !on : f.statuses.includes(one),
	);
	return {
		...f,
		statuses: statuses.length === MARK_STATUSES.length ? [] : statuses,
	};
}

/** The statuses in words, as the counts say them: "fixed", "open or won't fix", "open, fixed or verified". */
export function statusWords(statuses: readonly MarkStatus[]): string {
	const words = statuses.map(statusWord);
	const last = words.at(-1) ?? "";
	return words.length < 2
		? last
		: `${words.slice(0, -1).join(", ")} or ${last}`;
}

/**
 * The line over a filtered list (the web app's): "Showing 8: fixed",
 * "Showing 3: open or won't fix, on /checkout", "Showing 2 that need
 * attention: open", and with the mark just changed that the list keeps
 * although it left the filter, "Showing 9: 8 fixed, and mark 2, just
 * changed". `page`: the page filter's words ("on /checkout"), or none.
 */
export function filterLine(o: {
	filter: MarkFilter;
	page: string | undefined;
	/** How many marks the filters let through. */
	matching: number;
	/** How many rows the list has: those, and the one kept. */
	shown: number;
	/** The kept mark's number, when it left the filter. */
	changed: number | undefined;
}): string {
	const { filter, page, matching } = o;
	const statuses = statusWords(filter.statuses);
	const what = filter.attention
		? `that need${matching === 1 ? "s" : ""} attention${statuses ? `: ${statuses}` : ""}${page ? `, ${page}` : ""}`
		: undefined;
	const words = [statuses, page].filter(Boolean).join(", ");
	if (o.changed === undefined)
		return what === undefined
			? `Showing ${matching}: ${words}`
			: `Showing ${matching} ${what}`;
	return `Showing ${o.shown}: ${matching} ${what ?? words}, and mark ${o.changed}, just changed`;
}
