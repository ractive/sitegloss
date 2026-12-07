import { describe, expect, test } from "bun:test";
import type { Mark } from "../src/lib/case.ts";
import {
	filterLine,
	isFilterOn,
	NO_FILTER,
	passesFilter,
	statusWords,
	toggleStatus,
} from "../src/sidepanel/mark-filter.ts";

describe("the status filter of a case's marks (DEC-090, the web app's)", () => {
	test("several statuses at once, in their order; all five or none is no filter", () => {
		let f = toggleStatus(NO_FILTER, "wontfix");
		f = toggleStatus(f, "open");
		expect(f.statuses).toEqual(["open", "wontfix"]);
		expect(isFilterOn(f)).toBe(true);
		f = toggleStatus(f, "open");
		expect(f.statuses).toEqual(["wontfix"]);
		for (const status of [
			"open",
			"fixed",
			"verified",
			"cantreproduce",
		] as const)
			f = toggleStatus(f, status);
		expect(f.statuses).toEqual([]);
		expect(isFilterOn(f)).toBe(false);
	});

	test("a mark passes by its status, and with attention only when flagged", () => {
		const mark = (resolution?: Mark["resolution"], flagged = false) =>
			({
				...(resolution ? { resolution } : {}),
				...(flagged ? { attention: { at: "now" } } : {}),
			}) as Mark;
		const fixed = mark({ kind: "fixed", at: "now" });
		const verified = mark({
			kind: "fixed",
			at: "now",
			verified: { at: "now" },
		});
		const flaggedOpen = mark(undefined, true);
		const f = { statuses: ["fixed", "open"] as const, attention: false };
		expect(passesFilter(fixed, f)).toBe(true);
		expect(passesFilter(verified, f)).toBe(false);
		expect(passesFilter(flaggedOpen, { ...f, attention: true })).toBe(true);
		expect(passesFilter(mark(), { ...f, attention: true })).toBe(false);
		expect(passesFilter(verified, NO_FILTER)).toBe(true);
	});

	test("the line over the list says what it shows, in the counts' words", () => {
		expect(statusWords(["open", "wontfix"])).toBe("open or won't fix");
		expect(statusWords(["open", "fixed", "cantreproduce"])).toBe(
			"open, fixed or can't reproduce",
		);
		const fixed = { statuses: ["fixed"] as const, attention: false };
		expect(
			filterLine({
				filter: fixed,
				page: undefined,
				matching: 8,
				shown: 8,
				changed: undefined,
			}),
		).toBe("Showing 8: fixed");
		expect(
			filterLine({
				filter: { statuses: ["open", "wontfix"], attention: false },
				page: "on Checkout, step 2",
				matching: 3,
				shown: 3,
				changed: undefined,
			}),
		).toBe("Showing 3: open or won't fix, on Checkout, step 2");
		expect(
			filterLine({
				filter: { statuses: ["open"], attention: true },
				page: "on Checkout",
				matching: 2,
				shown: 2,
				changed: undefined,
			}),
		).toBe("Showing 2 that need attention: open, on Checkout");
		expect(
			filterLine({
				filter: { statuses: [], attention: true },
				page: undefined,
				matching: 1,
				shown: 1,
				changed: undefined,
			}),
		).toBe("Showing 1 that needs attention");
		// The mark just changed stays, and the line says so.
		expect(
			filterLine({
				filter: fixed,
				page: undefined,
				matching: 8,
				shown: 9,
				changed: 2,
			}),
		).toBe("Showing 9: 8 fixed, and mark 2, just changed");
		// Only the page filter.
		expect(
			filterLine({
				filter: NO_FILTER,
				page: "on /cart",
				matching: 4,
				shown: 4,
				changed: undefined,
			}),
		).toBe("Showing 4: on /cart");
	});
});
