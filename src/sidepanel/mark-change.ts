/**
 * What a command in the page's popover does to the case (DEC-027): the same
 * change the panel's own buttons make, or why it is refused before anything
 * is stored. `main.ts` stores it (`changeMark`) and answers the page.
 */

import {
	type Case,
	MAX_COMMENT,
	type Mark,
	withAttention,
	withChoice,
	withComment,
	withoutMark,
	withReopen,
	withVerified,
} from "../lib/case.ts";
import { type FlagOffer, mayClearFlag } from "../lib/flag-offer.ts";
import type { MarkRequest } from "../lib/messages.ts";

/** A change of the case, for the mark whose id is `id` in it now. */
export type CaseChange = (
	current: Case,
	id: string,
) => { value: Case; images?: string[] };

/** The change a popover's command makes at `now`, or why it is refused. */
export function markChange(
	request: Exclude<MarkRequest, { type: "mark:picked" | "mark:add-image" }>,
	now: string,
): { change: CaseChange } | { error: string } {
	switch (request.type) {
		case "mark:comment":
			if (request.text.length > MAX_COMMENT)
				return { error: "That comment is too long." };
			return {
				change: (current, id) => ({
					value: withComment(current, id, request.text, now),
				}),
			};
		case "mark:resolve":
			return {
				change: (current, id) => ({
					value: withChoice(current, id, request.kind, request.note, now),
				}),
			};
		case "mark:verify":
			return {
				change: (current, id) => ({
					value: withVerified(current, id, undefined, now),
				}),
			};
		case "mark:reopen":
			// The developer reads it first: a reopen says why, here as in the panel.
			if (request.note.trim() === "")
				return { error: "Say what is still wrong." };
			return {
				change: (current, id) => ({
					// Opened meanwhile: the form stays, and says why.
					value: withReopen(
						current,
						id,
						{ note: request.note, refuseOpen: true },
						now,
					),
				}),
			};
		case "mark:attention":
			return {
				change: (current, id) => ({
					value: withAttention(
						current,
						id,
						request.on ? { on: true, note: request.note } : { on: false },
						now,
					),
				}),
			};
		case "mark:delete":
			return { change: (current, id) => withoutMark(current, id, now) };
	}
}

/** Why the page's flag command is not taken, in words (DEC-087). */
const NOT_OFFERED = {
	unknown:
		"Sitegloss has not reached the team's server yet to ask whether it takes this flag. Try again after the next sync.",
	server:
		"The team's server does not take this flag yet: ask in a comment on the mark instead.",
	role: "Your role in the team does not allow comments, and so no flag.",
} as const;

/**
 * Why the page's `mark:attention` is refused before anything is stored
 * (DEC-087): a flag only where the panel offers it; a clear also of a flag
 * set here and not sent. None: taken, or no flag command.
 */
export function flagRefusal(
	request: MarkRequest,
	offer: FlagOffer,
	a: Pick<Mark, "attention">,
): string | undefined {
	if (request.type !== "mark:attention") return undefined;
	if (request.on ? offer.offered : mayClearFlag(offer, a)) return undefined;
	return NOT_OFFERED[offer.offered ? "server" : offer.why];
}
