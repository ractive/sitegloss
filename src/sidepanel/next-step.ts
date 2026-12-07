/**
 * What comes next on the open case (DEC-069): one sentence on where the case
 * stands and the actions that move it on. Pure, so the rule can be tested
 * over every state; `next-step-view.ts` draws it.
 *
 * It knows what this browser knows: the marks' states, whether the case is
 * the team's or this browser's, the sync's state, and which cases the server
 * has as the sync itself last knew it (`atTeam`, from its books: a synced
 * case with the server's copy, and the team it is in). Only such a case gets
 * its link: an address that does not open yet is worse than none. Nothing
 * of the case itself counts as proof (a file's marks name their makers too).
 * The counts stand right above it, so the sentence does not repeat them.
 *
 * In the team's case it also says whom it is assigned to and who acts
 * (DEC-071): the open marks are the assignee's to fix, the fixed ones the
 * reporter's to verify, a settled case the
 * reporter's to close; in the service's words (sitegloss.dev's
 * `apps/app/src/lib/next-step.ts`), kept in step by hand.
 */

import {
	caseInstructions,
	markInstructions,
	markRef,
} from "../lib/agent-instructions.ts";
import {
	assigneeOf,
	type Case,
	groupCounts,
	isSafeId,
	type Mark,
	markStatus,
	type UserRef,
} from "../lib/case.ts";
import { debugLog } from "../lib/debug.ts";
import {
	handOverNow,
	questionForPerson,
	questionOf,
} from "../lib/hand-back.ts";
import { caseSync, teamOf } from "./cloud-view.ts";
import type { PanelState } from "./state.ts";

type Cloud = PanelState["cloud"];

/** What the block offers. Each but the copies and Start verifying is the same action as elsewhere in the panel. */
export type StepAction =
	| "add-marks"
	| "share"
	| "export"
	| "copy-link"
	| "copy-ai"
	| "verify"
	| "close"
	/** The Assign menu: the team's members, and Nobody (DEC-071). */
	| "assign"
	/** The hand-back question's one button (DEC-089): `NextStep.assign`. */
	| "assign-to";

export interface NextStep {
	text: string;
	actions: StepAction[];
	/**
	 * The question's one button (DEC-089): to whom, its label, and who had
	 * the case when it was asked (`from`, null nobody): pressed after the
	 * case went to someone else meanwhile, it changes nothing.
	 */
	assign?: { to: UserRef; label: string; from: string | null };
}

/** Where the case is, as far as this browser knows. */
export type Where =
	/** Only in this browser; and how it could be shared. */
	| {
			kind: "browser";
			share: "sign-in" | "choose-team" | "may" | "may-not";
			team?: string;
	  }
	/** The sign-in ran out: nothing goes to the team until it is renewed. */
	| { kind: "signed-out" }
	/** The team's, and the sync does not know the server to have it (yet). */
	| { kind: "sending"; why: "syncing" | "offline" | "problem" | "next" }
	/**
	 * The server has it in the team chosen: `link` is its page in the web
	 * app, `mcp` the MCP server. `offline`: the server cannot be reached now
	 * (what changes here waits).
	 */
	| {
			kind: "team";
			team: string;
			link: string | undefined;
			mcp: string;
			offline?: true;
	  };

/** The case's page in the web app, as the web app makes it for a member. */
export function caseAddress(
	server: string,
	slug: string,
	caseId: string,
): string {
	return new URL(
		`/t/${encodeURIComponent(slug)}/cases/${encodeURIComponent(caseId)}`,
		server,
	).href;
}

/** The service's MCP server, as the web app names it (`mcpResource`). */
export const mcpAddress = (server: string): string =>
	new URL("/api/mcp", server).href;

export function whereIs(cloud: Cloud, c: Case): Where {
	const account = cloud.account;
	if (account?.expired) return { kind: "signed-out" };
	const sync = caseSync(cloud, c.id);
	if (sync.kind === "off")
		return {
			kind: "browser",
			share: account === undefined ? "sign-in" : "choose-team",
		};
	if (sync.kind === "local")
		return {
			kind: "browser",
			share: sync.mayShare ? "may" : "may-not",
			...(sync.team === undefined ? {} : { team: sync.team }),
		};
	const team = teamOf(cloud);
	// The sync's own word that the server has this case, in this very team:
	// after a switch of team, a case of the one before is not offered.
	if (
		team !== undefined &&
		account !== undefined &&
		cloud.atTeam[c.id] === team.id
	) {
		const server = account.server;
		return {
			kind: "team",
			team: team.name,
			link:
				team.slug === undefined
					? undefined
					: caseAddress(server, team.slug, c.id),
			mcp: mcpAddress(server),
			...(cloud.status?.state === "offline" ? { offline: true as const } : {}),
		};
	}
	const status = cloud.status;
	return {
		kind: "sending",
		why:
			status?.state === "syncing"
				? "syncing"
				: status?.state === "offline"
					? "offline"
					: status?.state === "problem" ||
							status?.problems.some((p) => p.caseId === c.id)
						? "problem"
						: "next",
	};
}

const LIST = "Team in the list of cases";

const SENDING: Record<Extract<Where, { kind: "sending" }>["why"], string> = {
	syncing: "It is being sent to the team; its link works once it is there.",
	offline:
		"It is not with the team yet: the server cannot be reached, and Sitegloss tries again by itself.",
	problem: `The team does not have it yet: ${LIST} says why.`,
	next: "It goes to the team with the next sync; its link works once it is there.",
};

/** For the open marks: what it says, and what it offers, by where the case is. */
function forOpen(where: Where): NextStep {
	const only = "It is only in this browser.";
	switch (where.kind) {
		case "team":
			return where.link === undefined
				? {
						text: "Send the case to whoever fixes the open marks: it is in the team's cases in the web app.",
						actions: [],
					}
				: {
						text: "Send the case to whoever fixes the open marks.",
						actions: ["copy-link", "copy-ai"],
					};
		case "sending":
			return { text: SENDING[where.why], actions: [] };
		case "signed-out":
			return {
				text: `Your sign-in ran out, so changes stay in this browser: sign in again under ${LIST}.`,
				actions: [],
			};
	}
	switch (where.share) {
		case "may":
			return {
				text: `${only} Share it so whoever fixes it can open it.`,
				actions: ["share"],
			};
		case "may-not":
			return {
				text: `${only} Your role in “${where.team ?? "the team"}” does not let you share it: export it to send it as a file.`,
				actions: ["export"],
			};
		case "choose-team":
			return {
				text: `${only} Export it to send it as a file, or choose a team under ${LIST} to share it.`,
				actions: ["export"],
			};
		default:
			return {
				text: `${only} Export it to send it as a file, or sign in under ${LIST} to share it with a team.`,
				actions: ["export"],
			};
	}
}

const marksAre = (n: number) =>
	`${n} mark${n === 1 ? "" : "s"} ${n === 1 ? "is" : "are"} open`;

/**
 * For the open marks of the team's case whose assignee the server told
 * (DEC-071): who has them and what is the viewer's to do, in the service's
 * words. `me`: the viewer.
 */
function forAssignee(
	where: Extract<Where, { kind: "team" }>,
	assignee: UserRef | null,
	me: string,
	open: number,
	mayAssign: boolean,
): NextStep {
	const copies: StepAction[] =
		where.link === undefined ? [] : ["copy-link", "copy-ai"];
	const menu: StepAction[] = mayAssign ? ["assign"] : [];
	const are = marksAre(open);
	if (assignee === null)
		return mayAssign
			? {
					text: `${are}: assign the case to whoever fixes them.`,
					actions: [...menu, ...copies],
				}
			: {
					text: `${are}, and the case is assigned to nobody yet.`,
					actions: copies,
				};
	if (assignee.id === me)
		return {
			text: `It is assigned to you: ${are}.`,
			actions: [
				...(where.link === undefined ? [] : ["copy-ai" as const]),
				...menu,
			],
		};
	return {
		text: `It is assigned to ${assignee.name}: ${are}.`,
		actions: [
			...(where.link === undefined ? [] : ["copy-link" as const]),
			...menu,
		],
	};
}

/** Said where the reporter left the team, so the case is assigned to nobody who is in it (DEC-071, the service's words). */
const GONE = "and its reporter is no longer in the team";

/** What the block says of an assignment made here that the server does not have yet (DEC-071). */
export const assignWaits = (where: Where): string =>
	where.kind === "team" && where.offline
		? "The change waits here until the server can be reached."
		: "The change goes to the team with the next sync.";

/**
 * The next step for case `c` at `where`; `undefined`: none (a closed case).
 * `adding`: the toolbar adds to it on the tab in front, so Add marks is in
 * hand already. `mayClose`: the role lets the user close it. Fixed marks and
 * open ones are both said, each with its actions: Start verifying first.
 *
 * In the team's case, with `me` (who is signed in) and once the server told
 * who has it (`handOverKnown`): whose turn it is (DEC-071), in the service's
 * words. `mayAssign`: the role lets them change the case and the team's
 * members are known, so the Assign menu is offered with the open marks.
 * `mayVerify`: the role lets them settle marks. `reporterHere`: whoever
 * started the case is a member of the team (`reporterHere` in
 * case-state.ts); if not, their turn is nobody's and whoever may takes it.
 * The panel's own addition: while marks are open and others wait to be
 * verified, the reporter reads "Check the fixed marks ..." first.
 */
export function nextStep(
	c: Case,
	where: Where,
	{
		adding,
		mayClose,
		me,
		mayAssign = false,
		mayVerify = true,
		reporterHere = true,
		handBack = false,
		members,
	}: {
		adding: boolean;
		mayClose: boolean;
		me?: string;
		mayAssign?: boolean;
		mayVerify?: boolean;
		reporterHere?: boolean;
		/** The server has the hand-back model (DEC-089, `serverHandsBack`). */
		handBack?: boolean;
		/** The team's members as last listed: a team of one; whom a case was assigned back from. */
		members?: readonly UserRef[];
	},
): NextStep | undefined {
	if (c.closed !== undefined) return undefined;
	if (c.marks.length === 0)
		return {
			text: "Draw on the page and say what is wrong.",
			actions: adding ? [] : ["add-marks"],
		};
	const n = groupCounts(c);
	const assignee = assigneeOf(c);
	if (where.kind !== "team" || me === undefined || assignee === undefined)
		return untold(c, where, mayClose);
	// An assignment that waits to be sent says so; one the server refused
	// says why, until the next one (`Case.assignRefused`).
	const waits =
		c.assign !== undefined
			? ` ${assignWaits(where)}`
			: c.assignRefused !== undefined && n.open > 0
				? ` ${c.assignRefused.text}`
				: "";
	if (handBack) {
		const step = handedBack(c, where, {
			me,
			mayAssign,
			mayVerify,
			mayClose,
			reporterHere,
			members,
		});
		return { ...step, text: `${step.text}${waits}` };
	}
	const reporter = reporterHere ? c.createdBy : undefined;
	const mine = reporter !== undefined && reporter.id === me;
	const open =
		n.open === 0
			? undefined
			: forAssignee(where, assignee, me, n.open, mayAssign);
	const step = ((): NextStep => {
		if (open !== undefined)
			// Fixed marks wait too: whoever verifies them reads that first.
			return n.toVerify > 0 && (mine || (reporter === undefined && mayVerify))
				? {
						text: `Verify the fixed marks on the page that has the fix. ${open.text}`,
						actions: ["verify", ...open.actions],
					}
				: open;
		if (n.toVerify > 0)
			return reporter === undefined
				? mayVerify
					? {
							text: `Every open mark is fixed, ${GONE}: verify them.`,
							actions: ["verify"],
						}
					: { text: `Every open mark is fixed, ${GONE}.`, actions: [] }
				: mine
					? {
							text: "Every open mark is fixed: verify them.",
							actions: ["verify"],
						}
					: {
							text: `Every open mark is fixed: ${reporter.name} verifies them.`,
							actions: [],
						};
		return reporter === undefined
			? mayClose
				? {
						text: `The case is settled, ${GONE}: close it.`,
						actions: ["close"],
					}
				: { text: `The case is settled, ${GONE}.`, actions: [] }
			: mine
				? {
						text: "The case is settled: close it.",
						actions: mayClose ? ["close"] : [],
					}
				: {
						text: `The case is settled: ${reporter.name} closes it.`,
						actions: [],
					};
	})();
	return { text: `${step.text}${waits}`, actions: step.actions };
}

/**
 * The next step on a server with the hand-back model (DEC-089, the
 * server's DEC-059), in the service's words (`nextStep` in sitegloss.dev's
 * `apps/app/src/lib/next-step.ts`): the one who acts is the assignee (else
 * the reporter). A case its own reporter has, with open marks, was given to
 * nobody yet. Where the next step is someone else's (no mark open, the case
 * still with whoever fixed them; a mark open again while its reporter has
 * it), the sentence is the question, with its one button (`assign-to`)
 * first. The Assign menu stands last in every state, for whoever may
 * assign: only a person moves a case.
 */
function handedBack(
	c: Case,
	where: Extract<Where, { kind: "team" }>,
	o: {
		me: string;
		mayAssign: boolean;
		mayVerify: boolean;
		mayClose: boolean;
		reporterHere: boolean;
		members: readonly UserRef[] | undefined;
	},
): NextStep {
	const { me, mayAssign, mayVerify, mayClose } = o;
	const n = groupCounts(c);
	const assignee = handOverNow(c).assignee ?? null;
	const reporter = o.reporterHere ? (c.createdBy ?? null) : null;
	const reporterIsViewer = reporter !== null && reporter.id === me;
	/** Whom the case is assigned to, as far as who acts goes: its assignee, else its reporter. */
	const assignedTo = assignee ?? reporter;
	const assignedToViewer = assignedTo !== null && assignedTo.id === me;
	const open = marksAre(n.open);
	const them = n.open === 1 ? "it" : "them";
	// A team of one has nobody else to assign it to: no menu.
	const alone =
		o.members !== undefined &&
		o.members.length === 1 &&
		o.members[0]?.id === me;
	const menu: StepAction[] = mayAssign && !alone ? ["assign"] : [];
	const link = where.link !== undefined;
	const question = questionOf(c, o.reporterHere, o.members);
	/** The question, its button first, then what else the viewer does here. */
	const asked = (more: StepAction[]): NextStep | undefined => {
		if (question === null) return undefined;
		const said = questionForPerson(question, me, mayAssign);
		return {
			text: said.text,
			actions: [...(said.assign ? (["assign-to"] as const) : []), ...more],
			...(said.assign
				? { assign: { ...said.assign, from: assignee?.id ?? null } }
				: {}),
		};
	};
	/** While marks are open: who has them, and what is the viewer's to do. */
	const forOpen = (): NextStep => {
		// Assigned to nobody else yet: to nobody, or still to its reporter. They fix it or assign it.
		if (assignee === null || assignee.id === reporter?.id) {
			if (mayAssign)
				return {
					text: alone
						? `${open}: fix ${them} yourself or with an AI app.`
						: reporterIsViewer && assignee !== null
							? `${open}: fix ${them}, or assign the case to whoever fixes ${them}.`
							: `${open}: assign the case to whoever fixes ${them}.`,
					actions: [
						...menu,
						...(link ? (["copy-link", "copy-ai"] as const) : []),
					],
				};
			// Who may not assign reads whom it is assigned to: nobody, or its reporter
			// (never "nobody" for a case still assigned to its reporter).
			if (assignee === null)
				return {
					text: `${open}, and the case is assigned to nobody yet.`,
					actions: link ? ["copy-link", "copy-ai"] : [],
				};
			if (assignee.id === me)
				return {
					text: `It is assigned to you: ${open}.`,
					actions: link ? ["copy-ai"] : [],
				};
			return {
				text: `${open}, and the case is still assigned to its reporter.`,
				actions: link ? ["copy-link", "copy-ai"] : [],
			};
		}
		if (assignee.id === me)
			return {
				text: `It is assigned to you: ${open}.`,
				actions: [...(link ? (["copy-ai"] as const) : []), ...menu],
			};
		return {
			text: `It is assigned to ${assignee.name}: ${open}.`,
			actions: [...(link ? (["copy-link"] as const) : []), ...menu],
		};
	};
	/** The question's step with the menu after it, or `orElse`. */
	const askedOr = (more: StepAction[], orElse: () => NextStep): NextStep => {
		const step = asked(more);
		return step === undefined
			? orElse()
			: { ...step, actions: [...step.actions, ...menu] };
	};
	if (n.open > 0) {
		const step = askedOr([], forOpen);
		// Fixed marks wait too: whoever verifies them reads that first (DEC-071).
		return n.toVerify > 0 &&
			(reporterIsViewer || (reporter === null && mayVerify))
			? {
					...step,
					text: `Verify the fixed marks on the page that has the fix. ${step.text}`,
					actions: [
						...(mayVerify ? (["verify"] as const) : []),
						...step.actions,
					],
				}
			: step;
	}
	if (n.toVerify > 0)
		return askedOr(reporterIsViewer && mayVerify ? ["verify"] : [], () => {
			if (assignedTo === null)
				return mayVerify
					? {
							text: `Every open mark is fixed, ${GONE}: verify them.`,
							actions: ["verify", ...menu],
						}
					: { text: `Every open mark is fixed, ${GONE}.`, actions: menu };
			return assignedToViewer
				? {
						text: "Every open mark is fixed: verify them.",
						actions: [...(mayVerify ? (["verify"] as const) : []), ...menu],
					}
				: {
						text: `Every open mark is fixed: ${assignedTo.name} verifies them.`,
						actions: menu,
					};
		});
	// Close case where the case is the viewer's to close: its reporter's, or,
	// its reporter having left, anyone's who may close it.
	return askedOr(
		(reporterIsViewer || question?.kind === "reporter gone") && mayClose
			? ["close"]
			: [],
		() => {
			if (assignedTo === null)
				return mayClose
					? {
							text: `The case is settled, ${GONE}: close it.`,
							actions: ["close", ...menu],
						}
					: { text: `The case is settled, ${GONE}.`, actions: menu };
			return assignedToViewer
				? {
						text: "The case is settled: close it.",
						actions: [...(mayClose ? (["close"] as const) : []), ...menu],
					}
				: {
						text: `The case is settled: ${assignedTo.name} closes it.`,
						actions: menu,
					};
		},
	);
}

/**
 * The step where whose turn it is is not known (DEC-069 as it was): a case
 * only in this browser, one not at the server yet, or one whose server
 * told no assignee.
 */
function untold(c: Case, where: Where, mayClose: boolean): NextStep {
	const n = groupCounts(c);
	if (n.open === 0 && n.toVerify === 0)
		return {
			text: "The case is settled.",
			actions: mayClose ? ["close"] : [],
		};
	const open = n.open > 0 ? forOpen(where) : undefined;
	if (n.toVerify === 0 && open !== undefined) return open;
	const check = "Verify the fixed marks on the page that has the fix.";
	return {
		text: open === undefined ? check : `${check} ${open.text}`,
		actions: ["verify", ...(open?.actions ?? [])],
	};
}

/**
 * What the question's button does to case `c` as it is now (DEC-089):
 * `assign` the case to whom it names; `done` it has them already (a
 * second press, or the first went through); `moved` someone assigned it
 * to another than whoever had it when the question was asked (`from`):
 * nothing changes, and the panel says so.
 */
export function answerOf(
	c: Case,
	answer: { to: UserRef; from: string | null },
):
	| { kind: "assign" }
	| { kind: "done" }
	| { kind: "moved"; to: UserRef | null } {
	const has = assigneeOf(c) ?? null;
	if (has?.id === answer.to.id) return { kind: "done" };
	if ((has?.id ?? null) !== answer.from) return { kind: "moved", to: has };
	return { kind: "assign" };
}

/** What the panel says of a question answered after the case moved (`answerOf`). */
export const movedText = (
	to: UserRef | null,
	me: string | undefined,
): string =>
	to === null
		? "The case was assigned to nobody meanwhile, so nothing was changed."
		: `The case was assigned to ${to.id === me ? "you" : to.name} meanwhile, so nothing was changed.`;

/**
 * The mark "Start verifying" goes to: the lowest-numbered of those to verify,
 * one that can be verified on the tab in front first (`here`, DEC-079).
 */
export function firstToVerify(
	c: Case,
	here: (a: Mark) => boolean = () => true,
): Mark | undefined {
	const waiting = [...c.marks]
		.sort((x, y) => x.number - y.number)
		.filter((a) => markStatus(a) === "fixed");
	return waiting.find(here) ?? waiting[0];
}

/** What a copy did, said in the block while the step still offers that copy. */
export interface Copied {
	what: "copy-link" | "copy-ai";
	text: string;
}

/** What "Copy link" says it did: for whom the link works, and what to do for anyone else. */
export const linkCopied = (team: string): string =>
	`Link copied. It opens the case for the members of “${team}”; for anyone else, use Share… in the web app.`;

/** What "Copy for your AI app" says it did: the web app's words. */
export const AI_COPIED =
	"Instructions for this case copied. Paste them into your AI app.";

/** A copy the browser refused: mostly because the panel did not have the focus. */
export const COPY_FAILED =
	"Copying did not work. Click in the side panel and try again.";

/**
 * The copies: the case's address in the web app, or the instructions for
 * an AI app with it, given to `write` (the clipboard, in the click). Only
 * where the server has the case; `undefined`: nothing to copy. The
 * instructions name the case by its id, so an id that is not one (a server
 * could send anything) is not copied into them.
 */
export async function copyStep(
	c: Case,
	where: Where,
	what: Copied["what"],
	write: (text: string) => Promise<void>,
): Promise<Copied | undefined> {
	if (where.kind !== "team" || where.link === undefined) return undefined;
	if (what === "copy-ai" && !isSafeId(c.id)) return undefined;
	const text =
		what === "copy-link"
			? where.link
			: caseInstructions({ id: c.id, url: where.link });
	try {
		await write(text);
	} catch (error) {
		debugLog("copy to clipboard", error);
		return { what, text: COPY_FAILED };
	}
	return {
		what,
		text: what === "copy-link" ? linkCopied(where.team) : AI_COPIED,
	};
}

/** What a mark's "Copy for your AI app" says it did: the web app's words. */
export const markCopied = (number: number): string =>
	`Instructions for mark ${number} copied. Paste them into your AI app.`;

/**
 * Whether a mark's instructions for an AI app can be copied: where the
 * case's can (`copyStep`), since they name the same case at the same server.
 */
export function mayCopyMark(c: Case, where: Where): boolean {
	return where.kind === "team" && where.link !== undefined && isSafeId(c.id);
}

/**
 * A mark's copy (the web app's "Copy mark N for your AI app"): the
 * instructions for an AI app to work on this one mark, given to `write`.
 * `undefined`: nothing to copy (`mayCopyMark`).
 */
export async function copyMark(
	c: Case,
	where: Where,
	mark: Pick<Mark, "number" | "resolution" | "reopens">,
	write: (text: string) => Promise<void>,
): Promise<{ ok: boolean; text: string } | undefined> {
	if (where.kind !== "team" || where.link === undefined || !isSafeId(c.id))
		return undefined;
	try {
		await write(markInstructions({ id: c.id, url: where.link }, markRef(mark)));
	} catch {
		return { ok: false, text: COPY_FAILED };
	}
	return { ok: true, text: markCopied(mark.number) };
}
