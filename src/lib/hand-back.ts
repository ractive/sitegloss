/**
 * The question after the marks moved (DEC-089, the server's DEC-059):
 * nothing assigns a case by itself once it exists, so where the next step is
 * someone else's, the panel's next step and the AI app's answers ask whether
 * to assign it, and offer the one assignment that answers yes. The server's
 * rule and words (`handBackQuestion`, `questionForPerson`, `questionForApp`
 * and `openedOf` in sitegloss.dev's `apps/app/src/lib/hand-back.ts`), kept
 * here as its own code, by hand: the server has no vectors of them, so
 * `test/hand-back.test.ts` holds the server's own table of them.
 *
 * Only on a server that has that model (`serverHandsBack`): an older one
 * neither stamps `toVerify` nor remembers `handedBackFrom`.
 */

import {
	type AssignedBy,
	type Case,
	type GroupCounts,
	groupCounts,
	type Mark,
	markStatus,
	type UserRef,
} from "./case.ts";
import { caseState } from "./case-state.ts";

/** Which question a case asks, if any. */
export type HandBackQuestion =
	/** Marks, none open, with someone other than its reporter: assign it to the reporter to verify (or close). */
	| {
			kind: "to reporter";
			reporter: UserRef;
			assignee: UserRef;
			state: "to verify" | "settled";
	  }
	/** The same, but its reporter left the team: nobody is there to verify it, or (settled) the case is to close. */
	| {
			kind: "reporter gone";
			assignee: UserRef;
			state: "to verify" | "settled";
	  }
	/** Marks open again while its reporter has it, and someone it was assigned back from: assign it to them? */
	| {
			kind: "to fixer";
			fixer: UserRef;
			/** Whom the case is assigned to now: its reporter. */
			assignee: UserRef;
			/** The first open mark's number, how many are open, and whether every one was reopened (not new). */
			first: number;
			open: number;
			again: boolean;
	  };

export interface QuestionInput {
	counts: GroupCounts;
	closed: boolean;
	assignee: UserRef | null;
	/** The case's reporter while they are a member of its team; null: gone, or none on record. */
	reporter: UserRef | null;
	/** Whom it was assigned back from, while they are a member (`Case.handedBackFrom`). */
	handedBackFrom: UserRef | null;
	/** The open marks, in number order: each one's number and whether it was reopened. */
	opened: readonly { number: number; reopened: boolean }[];
	/** The assignee was assigned while the case had marks and none open (`assignedBy.toVerify`). */
	assignedToVerify?: boolean;
}

export function handBackQuestion(
	input: QuestionInput,
): HandBackQuestion | null {
	const { assignee, reporter, handedBackFrom } = input;
	const state = caseState(input.counts, input.closed);
	if (
		(state === "to verify" || state === "settled") &&
		assignee !== null &&
		!input.assignedToVerify
	) {
		if (reporter === null) return { kind: "reporter gone", assignee, state };
		if (assignee.id !== reporter.id)
			return { kind: "to reporter", reporter, assignee, state };
		return null;
	}
	const first = input.opened[0];
	if (
		(state === "new" || state === "in progress") &&
		first !== undefined &&
		handedBackFrom !== null &&
		reporter !== null &&
		assignee !== null &&
		assignee.id === reporter.id &&
		handedBackFrom.id !== assignee.id
	)
		return {
			kind: "to fixer",
			fixer: handedBackFrom,
			assignee,
			first: first.number,
			open: input.opened.length,
			again: input.opened.every((mark) => mark.reopened),
		};
	return null;
}

/** "Mark 3 is open again", "Mark 3 and 2 more are open": the to-fixer question's start. */
const openNow = (q: Extract<HandBackQuestion, { kind: "to fixer" }>): string =>
	`${q.open === 1 ? `Mark ${q.first} is` : `Mark ${q.first} and ${q.open - 1} more are`} open${q.again ? " again" : ""}`;

/** What the question is for: "to verify", or "to close" when the case is settled. */
const purpose = (state: "to verify" | "settled"): string =>
	state === "to verify" ? "to verify" : "to close";

/** How the question starts: no mark open, or the case settled ("settled" is a case's state, never a mark's). */
const standing = (state: "to verify" | "settled"): string =>
	state === "settled" ? "The case is settled" : "No mark is open any more";

/** "No mark is open any more. The case is still assigned to Dana", "The case is settled and still assigned to Dana". */
const stillAssigned = (state: "to verify" | "settled", to: string): string =>
	state === "settled"
		? `The case is settled and still assigned to ${to}`
		: `No mark is open any more. The case is still assigned to ${to}`;

/** The question as a person reads it, and its one button, if they may assign. */
export function questionForPerson(
	q: HandBackQuestion,
	viewerId: string,
	mayAssign: boolean,
): {
	text: string;
	/** The text names who has the case. */
	namesAssignee: boolean;
	assign?: { to: UserRef; label: string };
} {
	const name = (who: UserRef) => (who.id === viewerId ? "you" : who.name);
	const button = (to: UserRef) =>
		mayAssign
			? {
					assign: {
						to,
						label: to.id === viewerId ? "Assign to me" : `Assign to ${to.name}`,
					},
				}
			: {};
	switch (q.kind) {
		case "to reporter":
			if (q.reporter.id === viewerId || !mayAssign)
				return {
					text: `${stillAssigned(q.state, name(q.assignee))}.`,
					namesAssignee: true,
					...button(q.reporter),
				};
			return {
				text: `${standing(q.state)}: assign the case to ${q.reporter.name} ${purpose(q.state)}.`,
				namesAssignee: false,
				...button(q.reporter),
			};
		case "reporter gone":
			return {
				text:
					q.state === "settled"
						? `The case is settled, and its reporter is no longer in the team: it is still assigned to ${name(q.assignee)}, to close.`
						: `No mark is open any more, and the case's reporter is no longer in the team: nobody is there to verify it. The case is still assigned to ${name(q.assignee)}.`,
				namesAssignee: true,
			};
		case "to fixer":
			if (!mayAssign)
				return {
					text: `${openNow(q)}. The case is still assigned to ${name(q.assignee)}.`,
					namesAssignee: true,
				};
			return {
				// Never the reader in the third person: Dana reads "to yourself?" beside "Assign to me".
				text: `${openNow(q)}: assign the case to ${q.fixer.id === viewerId ? "yourself" : q.fixer.name}?`,
				namesAssignee: false,
				...button(q.fixer),
			};
	}
}

/**
 * The question as an AI app is told it: ask the user, and assign only on
 * their yes. The user the app acts for (`callerId`) is "the user", never
 * named in the third person.
 */
export function questionForApp(q: HandBackQuestion, callerId: string): string {
	const who = (person: UserRef) =>
		person.id === callerId ? "the user" : person.name;
	switch (q.kind) {
		case "to reporter":
			return `${stillAssigned(q.state, who(q.assignee))}: ask the user whether to assign it to ${who(q.reporter)} ${purpose(q.state)}, and call assign_case only on their yes.`;
		case "reporter gone":
			return q.state === "settled"
				? `The case is settled and still assigned to ${who(q.assignee)}, and its reporter is no longer in the team: it is to close.`
				: `No mark is open any more. The case is still assigned to ${who(q.assignee)}, and its reporter is no longer in the team: nobody is there to verify it.`;
		case "to fixer":
			return `${openNow(q)}. The case is assigned to ${who(q.assignee)}: ask the user whether to assign it to ${who(q.fixer)}, and call assign_case only on their yes.`;
	}
}

/** The open marks in number order, each with whether it was reopened: what the question names. */
export const openedOf = (
	marks: readonly Mark[],
): { number: number; reopened: boolean }[] =>
	marks
		.filter((mark) => markStatus(mark) === "open")
		.sort((a, b) => a.number - b.number)
		.map((mark) => ({
			number: mark.number,
			reopened: (mark.reopens?.length ?? 0) > 0,
		}));

/**
 * The hand-over of `c` as this browser shows it (DEC-089): the server's
 * records, or, while an assignment made here waits to be sent, what the
 * server makes of it by its rule (`case.patch` in sitegloss.dev's
 * `apps/app/src/server/store/case-ops.ts`). The assignment goes after the
 * marks' changes here (`deriveOps`), so the server takes it with the marks
 * as they are here: with marks and none open in an open case, it is to
 * verify; to its reporter then, from another member who still is one and
 * was not assigned to verify, the server remembers whom it was assigned
 * back from; any other assignment forgets that, and the same person again
 * keeps it. `members`: the team's, as last listed (none: not known, taken
 * as members). `assignee` undefined: not known (`handOverKnown`).
 */
export function handOverNow(
	c: Case,
	members?: readonly { id: string }[],
): {
	assignee: UserRef | null | undefined;
	handedBackFrom: UserRef | null;
	assignedBy: AssignedBy | undefined;
	toVerify: boolean;
} {
	const kept = c.handedBackFrom ?? null;
	if (c.assign === undefined)
		return {
			assignee: c.assignee,
			handedBackFrom: kept,
			assignedBy: c.assignedBy,
			toVerify: c.assignedBy?.toVerify === true,
		};
	const to = c.assign.to;
	const was = c.assignee ?? null;
	if ((to?.id ?? null) === (was?.id ?? null))
		return {
			assignee: to,
			handedBackFrom: kept,
			assignedBy: c.assignedBy,
			toVerify: c.assignedBy?.toVerify === true,
		};
	// The server's `settledNow`: marks, none open, and not closed.
	const noneOpen =
		c.closed === undefined &&
		c.marks.length > 0 &&
		c.marks.every((a) => markStatus(a) !== "open");
	const back =
		to !== null &&
		noneOpen &&
		c.createdBy !== undefined &&
		to.id === c.createdBy.id &&
		was !== null &&
		was.id !== to.id &&
		c.assignedBy?.toVerify !== true &&
		(members === undefined || members.some((m) => m.id === was.id));
	return {
		assignee: to,
		handedBackFrom: back ? was : null,
		assignedBy: undefined,
		toVerify: to !== null && noneOpen,
	};
}

/**
 * The question case `c` asks now, as this browser knows it (DEC-089);
 * null: none, or the hand-over is not known. `reporterHere`: whoever
 * started it is a member of the team. A `handedBackFrom` no longer among
 * the members is none, as the server reads it.
 */
export function questionOf(
	c: Case,
	reporterHere: boolean,
	members?: readonly { id: string }[],
): HandBackQuestion | null {
	const now = handOverNow(c, members);
	if (now.assignee === undefined) return null;
	const back =
		now.handedBackFrom !== null &&
		(members === undefined ||
			members.some((m) => m.id === now.handedBackFrom?.id))
			? now.handedBackFrom
			: null;
	return handBackQuestion({
		counts: groupCounts(c),
		closed: c.closed !== undefined,
		assignee: now.assignee,
		reporter: reporterHere ? (c.createdBy ?? null) : null,
		handedBackFrom: back,
		opened: openedOf(c.marks),
		assignedToVerify: now.toVerify,
	});
}
