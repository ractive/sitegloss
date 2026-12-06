/**
 * Where a mark's "needs attention" flag is offered (DEC-087), one rule for
 * the side panel, the page's popover and an AI app's tools: on a case kept
 * in this browser always; on a team's case where the team's server takes
 * the flag (its API document lists `mark.attention`) and the role may
 * comment (`comment:create`, the server's permission for the flag). A flag
 * set here and not stamped by the server is cleared here whatever the gate
 * says: nothing of it was sent.
 */

import type { Mark } from "./case.ts";

export interface FlagGate {
	/** The case is the team's (synced with it). */
	synced: boolean;
	/** The team's server takes `mark.attention`, as last read. */
	takes: boolean;
	/** Its API document was read at least once. */
	known: boolean;
	/** The role may comment, and so flag. */
	mayComment: boolean;
}

export type FlagOffer =
	| { offered: true }
	| {
			offered: false;
			/** Not known yet, the server does not take it, or the role does not allow it. */
			why: "unknown" | "server" | "role";
	  };

export function flagOfferOf(gate: FlagGate): FlagOffer {
	if (!gate.synced) return { offered: true };
	if (!gate.known) return { offered: false, why: "unknown" };
	if (!gate.takes) return { offered: false, why: "server" };
	if (!gate.mayComment) return { offered: false, why: "role" };
	return { offered: true };
}

/**
 * A flag set in this browser that the server has not stamped (no person on
 * it): it can always be cleared here. A flag the server stamped names who
 * set it.
 */
export const flagOfHere = (a: Pick<Mark, "attention">): boolean =>
	a.attention !== undefined &&
	a.attention.user === undefined &&
	a.attention.userGone !== true;

/** Whether Clear flag is offered on `a` under `offer`. */
export const mayClearFlag = (
	offer: FlagOffer,
	a: Pick<Mark, "attention">,
): boolean => a.attention !== undefined && (offer.offered || flagOfHere(a));
