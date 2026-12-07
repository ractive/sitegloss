import { describe, expect, test } from "bun:test";
import type { Case, Mark, Resolution } from "../src/lib/case.ts";
import {
	handBackQuestion,
	handOverNow,
	questionForApp,
	questionOf,
} from "../src/lib/hand-back.ts";
import { sampleCase, withOneMark } from "./fixtures.ts";

/*
 * The hand-back question (DEC-089): the server's rule and words
 * (sitegloss.dev's `apps/app/src/lib/hand-back.ts`), which has no vectors
 * of them: its own table is held here (the person's side is in
 * next-step.test.ts), and what this browser makes of an assignment that
 * waits to be sent.
 */

const AT = "2026-12-06T10:00:00Z";
const TESS = { id: "u_tess", name: "Tess Tester" };
const DANA = { id: "u_dana", name: "Dana Developer" };
const PAT = { id: "u_pat", name: "Pat Product" };

function withMarks(...states: ("open" | "fixed" | "reopened")[]): Case {
	const base = withOneMark(sampleCase());
	const one = base.marks[0] as Mark;
	return {
		...base,
		createdBy: TESS,
		marks: states.map((s, i) => {
			const resolution: Resolution | undefined =
				s === "fixed" ? { kind: "fixed", at: AT } : undefined;
			return {
				...one,
				id: `m${i + 1}`,
				number: i + 1,
				...(resolution ? { resolution } : {}),
				...(s === "reopened"
					? { reopens: [{ at: AT, was: { kind: "fixed" as const, at: AT } }] }
					: {}),
			};
		}),
	};
}

describe("what an AI app is told: ask the user, assign only on their yes", () => {
	const ask = (c: Case, me: string) => {
		const q = questionOf(c, true, [TESS, DANA, PAT]);
		return q === null ? null : questionForApp(q, me);
	};

	test("no mark open any more, the case still with whoever fixed them", () => {
		const c = { ...withMarks("fixed"), assignee: DANA };
		expect(ask(c, DANA.id)).toBe(
			"No mark is open any more. The case is still assigned to the user: ask the user whether to assign it to Tess Tester to verify, and call assign_case only on their yes.",
		);
		expect(ask(c, TESS.id)).toBe(
			"No mark is open any more. The case is still assigned to Dana Developer: ask the user whether to assign it to the user to verify, and call assign_case only on their yes.",
		);
	});

	test("a mark open again in a case its reporter has back", () => {
		const c = {
			...withMarks("fixed", "reopened", "reopened"),
			assignee: TESS,
			handedBackFrom: DANA,
		};
		expect(ask(c, DANA.id)).toBe(
			"Mark 2 and 1 more are open again. The case is assigned to Tess Tester: ask the user whether to assign it to the user, and call assign_case only on their yes.",
		);
	});

	test("the reporter gone; whom it was assigned back from gone: as the server reads them", () => {
		expect(
			questionForApp(
				handBackQuestion({
					counts: { open: 0, toVerify: 1, verified: 0, dismissed: 0 },
					closed: false,
					assignee: DANA,
					reporter: null,
					handedBackFrom: null,
					opened: [],
				}) as NonNullable<ReturnType<typeof handBackQuestion>>,
				DANA.id,
			),
		).toBe(
			"No mark is open any more. The case is still assigned to the user, and whoever started it is no longer in the team: nobody is there to verify it.",
		);
		// Settled: the case is to close; "settled" is said of the case (DEC-090).
		expect(
			questionForApp(
				handBackQuestion({
					counts: { open: 0, toVerify: 0, verified: 1, dismissed: 1 },
					closed: false,
					assignee: DANA,
					reporter: null,
					handedBackFrom: null,
					opened: [],
				}) as NonNullable<ReturnType<typeof handBackQuestion>>,
				DANA.id,
			),
		).toBe(
			"The case is settled and still assigned to the user, and whoever started it is no longer in the team: it is to close.",
		);
		expect(
			questionForApp(
				handBackQuestion({
					counts: { open: 0, toVerify: 0, verified: 2, dismissed: 0 },
					closed: false,
					assignee: DANA,
					reporter: TESS,
					handedBackFrom: null,
					opened: [],
				}) as NonNullable<ReturnType<typeof handBackQuestion>>,
				DANA.id,
			),
		).toBe(
			"The case is settled and still assigned to the user: ask the user whether to assign it to Tess Tester to close, and call assign_case only on their yes.",
		);
		const c = {
			...withMarks("open"),
			assignee: TESS,
			handedBackFrom: DANA,
		};
		expect(questionOf(c, true, [TESS, PAT])).toBeNull();
		// Not known who has it: no question.
		expect(questionOf(withMarks("fixed"), true)).toBeNull();
	});
});

describe("an assignment waiting here reads as the server will take it", () => {
	test("to the reporter with no mark open, from another member: assigned back from them, to verify", () => {
		const c = {
			...withMarks("fixed"),
			assignee: DANA,
			assign: { to: TESS, at: AT },
		};
		expect(handOverNow(c)).toMatchObject({
			assignee: TESS,
			handedBackFrom: DANA,
			toVerify: true,
		});
		// A mark open again here before it went: the assignment goes after
		// that mark, so the server takes it with a mark open.
		const again = {
			...c,
			marks: c.marks.map(({ resolution: _r, ...a }) => a),
		};
		expect(handOverNow(again)).toMatchObject({
			handedBackFrom: null,
			toVerify: false,
		});
	});

	test("the server's other conditions: not from someone assigned to verify, nor gone, nor in a closed case", () => {
		const c = {
			...withMarks("fixed"),
			assignee: DANA,
			assign: { to: TESS, at: AT },
		};
		// Dana was given it to verify, not to fix it: nobody is remembered.
		expect(
			handOverNow({ ...c, assignedBy: { at: AT, user: TESS, toVerify: true } })
				.handedBackFrom,
		).toBeNull();
		// Dana left the team.
		expect(handOverNow(c, [TESS, PAT]).handedBackFrom).toBeNull();
		expect(handOverNow(c, [TESS, DANA]).handedBackFrom).toEqual(DANA);
		// A closed case is not "no mark open" to the server: not to verify.
		expect(handOverNow({ ...c, closed: { at: AT } })).toMatchObject({
			handedBackFrom: null,
			toVerify: false,
		});
	});

	test("any other assignment forgets it; the same person again keeps it", () => {
		const back = {
			...withMarks("open"),
			assignee: TESS,
			handedBackFrom: DANA,
		};
		expect(
			handOverNow({ ...back, assign: { to: PAT, at: AT } }).handedBackFrom,
		).toBeNull();
		expect(
			handOverNow({ ...back, assign: { to: TESS, at: AT } }).handedBackFrom,
		).toEqual(DANA);
		// Marks open: to fix, not to verify.
		expect(handOverNow({ ...back, assign: { to: PAT, at: AT } }).toVerify).toBe(
			false,
		);
	});
});
