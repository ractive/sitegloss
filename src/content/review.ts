/**
 * Loading a case onto the page in front: each mark of that page (the same
 * path and hash route as the page it was made on, whatever the host,
 * DEC-057) has its element looked for by its details (match.ts) and its mark
 * drawn again on that element, moved and scaled with it: solid when found,
 * dashed when only probable or tied; its colour is its status (DEC-024). A
 * mark without an element goes where it was. The marks of other pages are
 * not looked for, drawn or counted. An element that a re-render replaced
 * afterwards is looked for again. A highlight's text is looked for in its
 * element and drawn on the lines it has now; where it is not there any more,
 * the element is drawn as a box and the mark is only probable (DEC-066),
 * unless the text is found around it: the same text nearby, or new text
 * between the same text before and after it, drawn there and still only
 * probable (DEC-083). A mark of a kind this version does not know is not
 * drawn.
 */

import { PANEL } from "../lib/browser.ts";
import {
	type Candidate,
	createSearch,
	findCandidates,
	type PageSearch,
} from "../lib/candidates.ts";
import {
	type Case,
	cutText,
	hashRoute,
	MARK_CHANGED,
	MAX_ATTENTION_NOTE,
	MAX_COMMENT,
	MAX_MARK_IMAGES,
	MAX_REOPEN_NOTE,
	type Mark,
	type MarkStatus,
	markFor,
	markKey,
	markStatus,
	mayFlag,
	onPageInFront,
	pageKey,
	type Rect,
	type Shape,
	STATUS_CHOICE_HELP,
	STATUS_CHOICES,
	STATUS_LABEL,
	type StatusChoice,
	shapeBounds,
	shapeOnBox,
	translateHighlight,
	translateShape,
} from "../lib/case.ts";
import { clipMark, intersect, union } from "../lib/clip.ts";
import {
	cssSelector,
	type DescribeContext,
	describeElement,
	summarize,
} from "../lib/element.ts";
import { flagOfHere } from "../lib/flag-offer.ts";
import { boundsOfRects, type NearWay, nearWays } from "../lib/highlight.ts";
import { backdropOf } from "../lib/look.ts";
import { badgeRadius, isDarkGround, pinPosition } from "../lib/marks.ts";
import { clearTextCache, type MatchStatus } from "../lib/match.ts";
import type {
	CandidateInfo,
	LoadResult,
	MarkAnswer,
	MarkMatch,
	MarkRequest,
} from "../lib/messages.ts";
import {
	type Overlay,
	type ReviewItem,
	reviewColour,
	ring,
	withSaveKey,
} from "./overlay.ts";
import { PageField } from "./page-field.ts";
import {
	bareText,
	findNearby,
	findText,
	type NearText,
	placeOf,
	rangeLines,
	scrollToMiddle,
} from "./text-range.ts";
import { SETTLE_MS, Visibility } from "./visible.ts";

interface Entry {
	mark: Mark;
	/**
	 * The mark is one of the page in front's (`onPageInFront`), and was looked
	 * for here. A mark of another page is not (DEC-057): lost, without
	 * candidates.
	 */
	here: boolean;
	/** The best elements worth showing, best first. */
	candidates: Candidate[];
	match: MarkMatch;
	/** How its element was found, before its text was looked for (DEC-066). */
	elementStatus?: MatchStatus;
	/**
	 * A highlight's text in the element it is drawn on (DEC-066): a live
	 * range, `null` where the text is not there (or not read: `unread`);
	 * `said`: the range's text without white space when it was found, to
	 * tell when the page changes it; `dark`: on a dark ground.
	 */
	text?: {
		element: Element;
		range: Range | null;
		said?: string;
		unread?: true;
		/** The page's changes (`#changes`) when its text was last looked for. */
		lookedAt: number;
		dark: boolean;
		/**
		 * Not in `element` but found around it (DEC-083): the element that
		 * holds it, which the mark is drawn on. `placed`: no element was found
		 * for the mark, and this one is its only candidate.
		 */
		near?: { holder: Element; placed?: true; at: number };
	};
}

/** The most characters of the text found instead that a match carries (DEC-083). */
const TEXT_NOW = 200;

/** What a match says of a highlight's text found around its element (DEC-083). */
function nearMatch(
	near: NearText,
): Pick<MarkMatch, "textNear" | "textNow" | "textAt"> {
	const at = cssSelector(near.holder);
	return {
		textNear: near.how,
		textNow: cutText(near.now, TEXT_NOW),
		...(at === "" ? {} : { textAt: at }),
	};
}

/** A match without what was said of its highlight's text found elsewhere. */
function withoutNear(match: MarkMatch): void {
	delete match.textNear;
	delete match.textNow;
	delete match.textAt;
	delete match.textPlaced;
}

/**
 * An entry looked for again: what was found before and is not found now
 * goes (a highlight's text, which would stay drawn on its old element).
 */
function renew(entry: Entry, next: Entry): void {
	delete entry.text;
	delete entry.elementStatus;
	Object.assign(entry, next);
}

/**
 * How long a highlight's text found around its element (DEC-083) is left
 * drawn where it was when the text under it changes, before it is looked
 * for again: text that keeps changing (a clock, a countdown, a price)
 * would have it looked for at every tick.
 */
const REFIND_MS = 3000;

/** What a run of the looks again shares (`#lookAll`). */
interface LookRun {
	/** One search for the run, and the page's changes when it was made. */
	search?: PageSearch;
	changes?: number;
	/** The marks not found were taken once already. */
	filled?: boolean;
	/** A mark was looked for: the run rests after it. */
	looked?: boolean;
}

/** Asks the side panel that shows the case (DEC-027). */
export type AskPanel = (request: MarkRequest) => Promise<MarkAnswer>;

/** No panel shows the case: nothing changes it from the page. */
export const NO_PANEL = `Open this case in Sitegloss's ${PANEL} to change its marks.`;

/**
 * Asks through `send`: no answer (no panel listens, or one that does not show
 * the case) and a failed send are both "no panel shows the case".
 */
export function panelAsker(
	send: (request: MarkRequest) => Promise<unknown>,
): AskPanel {
	return async (request) => {
		try {
			const answer = (await send(request)) as MarkAnswer | undefined;
			return answer ?? { ok: false, error: NO_PANEL };
		} catch {
			// No panel answered.
			return { ok: false, error: NO_PANEL };
		}
	};
}

const askPanel: AskPanel = panelAsker((request) =>
	chrome.runtime.sendMessage(request),
);

// The test build's guards and delays below are short (DEC-053): its clicks
// and pages come fast, and its tests need not sit them out.
declare const SITEGLOSS_TEST_BUILD: boolean | undefined;

/** How long "Really delete?" waits for its second click. */
export const DELETE_ARMED_MS = 4000;
/** A double click is no second thought. */
const DELETE_CLICK_GAP_MS =
	typeof SITEGLOSS_TEST_BUILD !== "undefined" && SITEGLOSS_TEST_BUILD
		? 100
		: 400;

/** How long one tick looks again for the marks a route did not have. */
const STALE_BUDGET_MS = 25;

/**
 * For how many ticks (10 s at the page's 500 ms) after a load or a change of
 * the address within the page the marks of the page not found are looked for
 * again whenever the page's content changed: an app renders a route's or a
 * drawer's content after its address, often after a fetch. At most one look
 * a tick, `STALE_BUDGET_MS` long, and none once every mark is found.
 */
const LATE_TICKS = 20;

/**
 * After a run of the looks again (`#lookAll`), the page rests this many
 * times as long before the next: on a big page whose content keeps changing
 * (a clock, a live list) and a mark that is not there, the looks take at
 * most a fifth of its time.
 */
const REST_FACTOR = 4;

/**
 * The address as far as the looks are concerned: a plain fragment (`#top`,
 * a scroll spy's `#section`) changes nothing on the page, a hash route does.
 */
function routedAddress(href: string): string {
	try {
		const u = new URL(href);
		return `${u.origin}${u.pathname}${u.search}${hashRoute(u.hash)}`;
	} catch {
		// Not an address.
		return href;
	}
}

/**
 * The popover of a loaded mark, open on the page (DEC-027): its comment with
 * the mark's commands, or the form of one of them.
 */
interface OpenMark {
	/** The mark's id as it is now: it follows the mark when the id changes. */
	markId: string;
	/**
	 * Which mark the popover was opened on (`markKey`). The team's sync can
	 * give the mark another number while the popover is open, and the id it
	 * had is then a teammate's mark: the popover follows its mark, and what
	 * it asks names the mark, not only the id.
	 */
	mark: string;
	/** The case has more than one mark this could be: nothing is asked for it. */
	lost?: boolean;
	mode: "main" | "status" | "reopen" | "attention";
	/** The comment as the case has it, and as typed here. */
	base: string;
	draft: string;
	/** The status its commands were drawn for. */
	status: MarkStatus;
	/** Whether the mark was flagged when its commands were drawn (DEC-087). */
	flagged: boolean;
	/** Of the view shown now. */
	/** The comment's field: a frame of the extension's own (DEC-064). */
	field: PageField | undefined;
	problem: HTMLElement;
	controls: HTMLButtonElement[];
	remove: HTMLButtonElement | undefined;
	armedAt: number | undefined;
	busy: boolean;
}

/** The comment as typed: read from its field while that is the view shown. */
function typed(open: OpenMark): string {
	if (open.field !== undefined) open.draft = open.field.value;
	return open.draft;
}

/**
 * A highlight's text changed under its live range since it was found: the
 * range collapsed, left the page, or holds other text (a fix that set one
 * text node of several keeps the range, with other text in it).
 */
function textMoved(text: Entry["text"]): boolean {
	const range = text?.range;
	if (range == null) return false;
	return (
		range.collapsed ||
		!range.startContainer.isConnected ||
		bareText(range.toString()) !== text?.said
	);
}

/** Every how many ticks a highlight whose text was gone is looked for again. */
const GONE_TICKS = 4;

/** Let the page run between marks: loading a big case takes a while. */
const yieldToPage = () => new Promise<void>((r) => setTimeout(r, 0));

/** The same mark, as far as the page is concerned: where and on what. */
function sameMark(a: Mark, b: Mark): boolean {
	return (
		a.shot === b.shot &&
		JSON.stringify(a.shape) === JSON.stringify(b.shape) &&
		JSON.stringify(a.element) === JSON.stringify(b.element)
	);
}

/**
 * A load stopped by a clear (the panel's or the page's own Hide) or by a load
 * of another case: no failure, its marks are simply not the page's now.
 */
export class LoadReplaced extends Error {
	constructor() {
		super("Loading was replaced by another one.");
	}
}

export class Reviewer {
	readonly overlay: Overlay;
	#case: Case | undefined;
	#entries: Entry[] = [];
	#focused: string | undefined;
	#frame = 0;
	#timer: ReturnType<typeof setInterval> | undefined;
	/** A newer load or a clear stops a load that is still running. */
	#generation = 0;
	/** The page was looked at this many times by itself (`#watchPage`). */
	#ticks = 0;
	/**
	 * How often the page's DOM changed (not Sitegloss's own): a highlight
	 * whose text was gone is looked for again only after a change (DEC-066).
	 */
	#changes = 0;
	#observer: MutationObserver | undefined;
	/** Where the round over the highlights whose text was gone stands. */
	#goneAt = 0;
	/** Where the round over the replaced elements and texts stands (`#nextReplaced`). */
	#replacedAt = 0;
	/** Which page (`pageKey`) the marks were last looked for on. */
	#page = "";
	/** The address (`location.href`) the marks were last looked for at. */
	#address = "";
	/**
	 * Marks to look for again: the address changed within the page (a
	 * single-page app went on to its next route), and a mark that was not
	 * there may be now.
	 */
	readonly #stale = new Set<Entry>();
	/**
	 * The late looks after a load or an address change (`LATE_TICKS`): the
	 * ticks left, and the page's changes (`#changes`) the last look saw.
	 */
	#late = { ticks: 0, changes: 0 };
	/** What the side panel was last told or asked of the matches (`#said`). */
	#told = "";
	/** A run of the looks again is under way (`#lookAll`). */
	#lookingAll = false;
	/** No run of the looks again before this moment (`REST_FACTOR`). */
	#restUntil = 0;
	/** The case a load is finding marks for now, and a newer version of it. */
	#loading: { caseId: string } | undefined;
	#newer: Case | undefined;
	/** The newest load: an older one of the same case ends with its result. */
	#latest: { caseId: string; run: Promise<LoadResult> } | undefined;
	/** The mark whose popover is open (DEC-027). */
	#open: OpenMark | undefined;
	readonly #ask: AskPanel;
	/** What of the window each mark's element shows through (DEC-075). */
	readonly #visibility: Visibility;
	/** Draws again once a scroll stood still (DEC-075). */
	#stillTimer: ReturnType<typeof setTimeout> | undefined;
	/** How often the page is looked at without a scroll: 500 ms, unless a unit test gives its own. */
	readonly #tickMs: number;
	/** `REFIND_MS`, shorter or longer in a test. */
	readonly #refindMs: number;
	/** `REST_FACTOR`, another in a test. */
	readonly #restFactor: number;
	/**
	 * The case's marks are hidden (DEC-061): the case is kept, nothing is
	 * drawn or looked for, and the bar is the pill that brings them back.
	 */
	#hidden = false;
	/**
	 * What the page found changed by itself (a late look, an element gone,
	 * the late looks over): the side panel reads the matches again.
	 */
	onMatches: ((caseId: string) => void) | undefined;
	/** The bar's "Add marks": the page's own adding to the case (index.ts). */
	onAddMarks: ((c: Case) => void) | undefined;
	/**
	 * Whether a mark's popover offers the flag's commands (DEC-087), as the
	 * side panel said with the case: not where the team's server does not
	 * take the flag.
	 */
	flags = true;
	/**
	 * The page refused a field's frame (DEC-064): the side panel opens the
	 * mark's comment, resolve or reopen form. Called within the click.
	 */
	onPanel:
		| ((
				caseId: string,
				number: number,
				what: "comment" | "status" | "reopen" | "attention",
		  ) => void)
		| undefined;
	/** The marks were hidden or shown from the page (its bar or its pill). */
	onHiddenChange: ((hidden: boolean) => void) | undefined;
	/** The bar's × took this case off the page (DEC-088). */
	onTakeOff: ((c: Case) => void) | undefined;

	constructor(
		overlay: Overlay,
		ask: AskPanel = askPanel,
		options: { tickMs?: number; refindMs?: number; restFactor?: number } = {},
	) {
		this.overlay = overlay;
		this.#ask = ask;
		this.#tickMs = options.tickMs ?? 500;
		this.#refindMs = options.refindMs ?? REFIND_MS;
		this.#restFactor = options.restFactor ?? REST_FACTOR;
		this.#visibility = new Visibility(overlay.doc, overlay.host);
		overlay.onPick = (number) => this.pick(number);
		const doc = overlay.doc;
		// Capture phase: scrolling inside a container moves elements too.
		// Once the scroll has stood still a moment, drawn again: what is over
		// the marks (a head that slid away or in) is looked at anew (DEC-075).
		doc.addEventListener(
			"scroll",
			() => {
				this.#schedule();
				clearTimeout(this.#stillTimer);
				this.#stillTimer = setTimeout(() => this.#schedule(), SETTLE_MS + 20);
			},
			{ capture: true, passive: true },
		);
		doc.defaultView?.addEventListener("resize", () => this.#schedule());
	}

	get caseId(): string | undefined {
		return this.#case?.id;
	}

	/** Whether the loaded case's marks are hidden (the pill shows). */
	get hidden(): boolean {
		return this.#hidden;
	}

	/** The loaded case, for the bar's "Add marks" and the page's news. */
	get loaded(): Case | undefined {
		return this.#case;
	}

	/**
	 * Hide the case's marks and keep the case (DEC-061): the bar becomes the
	 * pill, which shows them again. Only a clear (the case closed in the
	 * panel) takes them off for good.
	 */
	hide(): void {
		if (this.#case === undefined || this.#hidden) return;
		this.#keepTyped();
		this.#closeMark();
		this.#hidden = true;
		clearInterval(this.#timer);
		this.#timer = undefined;
		this.#renderBar();
		this.overlay.renderReview([]);
		this.overlay.setMarksHidden(true);
		this.overlay.setReviewing(false);
	}

	/** Show the hidden marks again, looked for where they are now. */
	reveal(): void {
		if (!this.#hidden) return;
		this.#hidden = false;
		this.#renderBar();
		this.overlay.setMarksHidden(false);
		this.overlay.setReviewing(true);
		this.#watchPage();
		for (const entry of this.#entries) this.#stale.add(entry);
		this.#render();
	}

	/**
	 * Count the page's changes while marks are drawn, leaving out Sitegloss's
	 * own host being put back at the end of the page.
	 */
	#watchChanges(): void {
		const doc = this.overlay.doc;
		const Observer = doc.defaultView?.MutationObserver;
		if (this.#observer !== undefined || Observer === undefined) return;
		const host = this.overlay.host;
		this.#observer = new Observer((records) => {
			for (const r of records)
				if (
					r.type === "characterData" ||
					![...r.addedNodes, ...r.removedNodes].every((n) => n === host)
				) {
					this.#changes++;
					return;
				}
		});
		this.#observer.observe(doc.documentElement, {
			childList: true,
			characterData: true,
			subtree: true,
		});
	}

	/** The page is looked at twice a second while marks are drawn. */
	#watchPage(): void {
		clearInterval(this.#timer);
		this.#watchChanges();
		// Layout changes (lazy content, accordions) move elements without a scroll.
		this.#timer = setInterval(() => {
			this.#checkPage();
			if (this.#late.ticks > 0) this.#late.ticks--;
			// One search a tick: a new route replaces every element at once.
			const replaced =
				this.#nextReplaced() ??
				// Now and then one highlight whose text was gone (DEC-066).
				(++this.#ticks % GONE_TICKS === 0 ? this.#textBack() : undefined);
			if (replaced !== undefined) this.#findAgain(replaced);
			// The marks the last route did not have, or that the content may
			// have brought: all of them now, a chunk a task.
			else void this.#lookAll();
			this.#schedule();
			this.#tell();
		}, this.#tickMs);
	}

	/** The case a load is finding marks for now, if one is under way. */
	get loadingCaseId(): string | undefined {
		return this.#loading?.caseId;
	}

	/**
	 * Find the case's elements and draw its marks. Two loads of the same case
	 * close together (the side panel's draw, an AI app's load_case, a search
	 * again) both end with the newest one's result; a load stopped by a clear
	 * or by another case's load rejects with `LoadReplaced`.
	 */
	load(c: Case): Promise<LoadResult> {
		const run: Promise<LoadResult> = this.#loadOnce(c).catch(
			(error: unknown) => {
				const newest = this.#latest;
				if (
					error instanceof LoadReplaced &&
					newest !== undefined &&
					newest.run !== run &&
					newest.caseId === c.id
				)
					// Its marks are that load's: the caller of this one may be done
					// with the case and must not take them off.
					return newest.run.then((r) => ({ ...r, adopted: true as const }));
				throw error;
			},
		);
		this.#latest = { caseId: c.id, run };
		void run
			.finally(() => {
				if (this.#latest?.run === run) this.#latest = undefined;
			})
			// The caller of `run` gets the failure.
			.catch(() => undefined);
		return run;
	}

	async #loadOnce(c: Case): Promise<LoadResult> {
		const loading = { caseId: c.id };
		this.#loading = loading;
		this.#newer = undefined;
		try {
			const result = await this.#load(c);
			const newer = this.#newer;
			this.#newer = undefined;
			this.#loading = undefined;
			if (newer === undefined) return result;
			const generation = this.#generation;
			const updated = await this.update(newer);
			// Stopped while it drew the newer copy: its first result is gone too.
			if (generation !== this.#generation) throw new LoadReplaced();
			return updated ?? result;
		} finally {
			// A newer load's, if one started meanwhile.
			if (this.#loading === loading) this.#loading = undefined;
		}
	}

	async #load(c: Case): Promise<LoadResult> {
		const generation = ++this.#generation;
		clearTextCache(); // what an abandoned load left behind
		const search = this.#search();
		const entries: Entry[] = [];
		for (const mark of [...c.marks].sort((a, b) => a.number - b.number)) {
			await yieldToPage();
			if (generation !== this.#generation) throw new LoadReplaced();
			entries.push(this.#find(search, mark, c));
		}
		this.#closeMark();
		this.#case = c;
		this.#entries = entries;
		this.#page = pageKey(location.href);
		this.#address = routedAddress(location.href);
		this.#stale.clear();
		this.#focused = undefined;
		// Loaded (again): shown, whatever was hidden before.
		this.#hidden = false;
		this.overlay.setMarksHidden(false);
		this.overlay.setReviewing(true);
		this.#watchPage();
		// What a script draws after the load is looked for too.
		this.#late = { ticks: LATE_TICKS, changes: this.#changes };
		this.#renderBar();
		this.#render();
		clearTextCache();
		return this.#result(c.id);
	}

	/**
	 * The loaded case changed (a mark settled, edited, deleted or added): its
	 * marks follow, and the candidates chosen stay for marks still the same.
	 * `null` when another case, or none, is loaded. A load of the case still
	 * running takes the newer version when it is done.
	 */
	async update(c: Case): Promise<LoadResult | null> {
		if (this.#loading?.caseId === c.id) {
			this.#newer = c;
			return null;
		}
		if (this.#case?.id !== c.id) return null;
		const generation = this.#generation;
		const byId = new Map(c.marks.map((a) => [a.id, a]));
		const kept: Entry[] = [];
		const search: Mark[] = [];
		for (const e of this.#entries) {
			const mark = byId.get(e.mark.id);
			if (mark === undefined) continue;
			// A replaced copy (an import) may give the id to another mark; a
			// page that joined or left the case may make it the page's own.
			if (sameMark(mark, e.mark) && this.#own(mark, c) === e.here) {
				const next = { ...e, mark };
				// Still to be looked for again, as the entry it replaces was.
				if (this.#stale.delete(e)) this.#stale.add(next);
				kept.push(next);
			} else search.push(mark);
		}
		const known = new Set(this.#entries.map((e) => e.mark.id));
		search.push(...c.marks.filter((a) => !known.has(a.id)));
		if (search.length > 0) {
			const page = this.#search();
			for (const mark of search) {
				await yieldToPage();
				if (generation !== this.#generation || this.#case?.id !== c.id)
					return null;
				kept.push(this.#find(page, mark, c));
			}
			kept.sort((a, b) => a.mark.number - b.mark.number);
			clearTextCache();
		}
		this.#case = c;
		this.#entries = kept;
		if (this.#focused !== undefined && !byId.has(this.#focused))
			this.#focused = undefined;
		this.#follow(c);
		this.#renderBar();
		this.#render();
		return this.#result(c.id);
	}

	/** What the side panel is answered, and so knows of the matches now. */
	#result(caseId: string): LoadResult {
		this.#told = this.#said();
		return {
			caseId,
			url: location.href,
			matches: this.#entries.map((e) => e.match),
			...(this.#looking() ? { looking: true as const } : {}),
		};
	}

	/**
	 * Whether the late looks still run for a mark of the page not found
	 * (`LATE_TICKS`): a mark shown from the panel waits for them.
	 */
	#looking(): boolean {
		return this.#late.ticks > 0 && this.#entries.some((e) => this.#lostHere(e));
	}

	/** A mark of the page in front, with an element, not found. */
	#lostHere(entry: Entry): boolean {
		return (
			(entry.elementStatus ?? entry.match.status) === "lost" &&
			this.#own(entry.mark)
		);
	}

	/** What the panel's rows show of the matches: a change is told (`#tell`). */
	#said(): string {
		const marks = this.#entries.map(
			(e) => `${e.mark.id}:${e.match.status}:${e.match.candidates.length}`,
		);
		// The page, not every address: the panel judges the marks by it.
		return `${this.#page} ${this.#looking()} ${marks.join(" ")}`;
	}

	/** The matches changed by themselves since the panel last knew them: it is told. */
	#tell(): void {
		const c = this.#case;
		if (c === undefined || this.#loading !== undefined) return;
		const now = this.#said();
		if (now === this.#told) return;
		this.#told = now;
		this.onMatches?.(c.id);
	}

	#search(): PageSearch {
		return createSearch(this.overlay.doc, { exclude: this.overlay.host });
	}

	/**
	 * The address changed within the page (`pushState`, `replaceState`, back
	 * or forward, the hash). To another page (`pageKey`): the marks of the
	 * previous route go at once, and those of the next route are looked for
	 * now (a single-page app, DEC-057). On the same page (only the query,
	 * say, which opened a drawer): its marks not found are due for a look,
	 * which waits for the rest after the last run (`REST_FACTOR`), so a page
	 * that writes its address all the time does not have them looked for at
	 * every tick. Either way, again whenever the content changes in the ticks
	 * after it (`LATE_TICKS`). A plain fragment changes nothing.
	 */
	#checkPage(): void {
		const address = routedAddress(location.href);
		if (address === this.#address || this.#case === undefined) return;
		this.#address = address;
		const page = pageKey(address);
		if (page === this.#page) {
			// Due at the next run, as after a change of the content.
			this.#late = { ticks: LATE_TICKS, changes: -1 };
			return;
		}
		// A route's content often comes after its address.
		this.#late = { ticks: LATE_TICKS, changes: this.#changes };
		this.#page = page;
		for (const entry of this.#entries) {
			if (this.#own(entry.mark)) this.#stale.add(entry);
			else if (entry.here) {
				this.#stale.delete(entry);
				renew(entry, this.#elsewhere(entry.mark));
				// Its popover goes with it, what was typed kept as on any close.
				if (entry.mark.id === this.#open?.markId) this.overlay.dismissPopover();
				if (entry.mark.id === this.#focused) this.#focused = undefined;
			}
		}
		this.#renderBar();
		this.#render();
	}

	/**
	 * Look again for every mark due (`#lookAgain`), a chunk of
	 * `STALE_BUDGET_MS` a task with the page let run in between, and tell the
	 * panel after each: a mark the content brought is found and drawn now,
	 * not one a tick. On a big page one look alone may take longer than the
	 * chunk (the first after a change also pays the page's own layout): it
	 * is then one look a task, never a pass over all of them in one.
	 */
	async #lookAll(): Promise<void> {
		// Resting, unless the address changed: its marks are looked for now.
		if (
			this.#lookingAll ||
			(this.#stale.size === 0 && performance.now() < this.#restUntil)
		)
			return;
		this.#lookingAll = true;
		const generation = this.#generation;
		// One search for the run: the page's elements are described once,
		// not again for each mark.
		const run: LookRun = {};
		let spent = 0;
		try {
			for (;;) {
				const start = performance.now();
				const more = this.#lookAgain(STALE_BUDGET_MS, run);
				spent += performance.now() - start;
				this.#tell();
				if (!more) return;
				await yieldToPage();
				if (generation !== this.#generation || this.#hidden) return;
			}
		} finally {
			this.#lookingAll = false;
			// A tick with nothing to look for is no run to rest after.
			if (run.looked)
				this.#restUntil = performance.now() + this.#restFactor * spent;
		}
	}

	/**
	 * Look for stale marks again, for `budget` ms at most; whether any is
	 * left. `run`: what a run of looks shares (`#lookAll`): its search, and
	 * that it took the marks not found once already.
	 */
	#lookAgain(budget: number, run?: LookRun, late = true): boolean {
		if (this.#stale.size === 0) {
			// Once more for this page's marks still not there, after the page's
			// content changed, while the late looks run; once a run.
			if (
				!late ||
				run?.filled ||
				this.#late.ticks === 0 ||
				this.#late.changes === this.#changes
			)
				return false;
			if (run !== undefined) run.filled = true;
			this.#late.changes = this.#changes;
			for (const entry of this.#entries)
				if (this.#lostHere(entry)) this.#stale.add(entry);
			if (this.#stale.size === 0) return false;
		}
		const until = performance.now() + budget;
		// The run's search, unless the page changed since it was made: its
		// elements would be the page's before the change.
		const search =
			run?.search !== undefined && run.changes === this.#changes
				? run.search
				: this.#search();
		if (run !== undefined) {
			run.search = search;
			run.changes = this.#changes;
			run.looked = true;
		}
		for (const entry of [...this.#stale]) {
			this.#stale.delete(entry);
			if (this.#entries.includes(entry))
				renew(entry, this.#find(search, entry.mark));
			if (performance.now() >= until) break;
		}
		clearTextCache();
		this.#renderBar();
		this.#render();
		return this.#stale.size > 0;
	}

	/**
	 * The loaded case's marks on the page as it is now, for the panel: after
	 * the address changed within the page, the marks not there before are
	 * looked for first. `null` when another case, or none, is loaded.
	 */
	async matches(caseId: string): Promise<LoadResult | null> {
		if (this.#case?.id !== caseId) return null;
		const generation = this.#generation;
		this.#checkPage();
		// A new route replaced the elements: those marks are looked for too,
		// now, not one a tick.
		for (const entry of this.#entries)
			if (this.#replaced(entry)) this.#stale.add(entry);
		// The late looks are the page's own, with their rest (`#lookAll`).
		while (this.#lookAgain(STALE_BUDGET_MS, undefined, false)) {
			await yieldToPage();
			if (generation !== this.#generation || this.#case?.id !== caseId)
				return null;
		}
		return this.#result(caseId);
	}

	/**
	 * Whether the mark's own page is the page in front: by path and hash
	 * route, whatever the host (DEC-050).
	 */
	#own(mark: Mark, c: Case | undefined = this.#case): boolean {
		return c !== undefined && onPageInFront(c, mark, location.href);
	}

	/**
	 * A mark of the page in front is looked for; one of another page is not
	 * (DEC-057), and a mark without an element is drawn only on its own page.
	 */
	#find(
		search: PageSearch,
		mark: Mark,
		c: Case | undefined = this.#case,
	): Entry {
		const here = this.#own(mark, c);
		const base = {
			markId: mark.id,
			number: mark.number,
			current: 0,
		};
		const stored = mark.element;
		if (stored === null)
			return {
				mark,
				here,
				candidates: [],
				match: { ...base, status: "no-element", score: 0, candidates: [] },
			};
		if (!here) return this.#elsewhere(mark);
		const found = findCandidates(search, stored);
		const { status, candidates, truncated } = found;
		const entry = this.#withText({
			mark,
			here,
			candidates,
			elementStatus: status,
			match: {
				...base,
				status,
				score: found.score,
				candidates: candidates.map((k) => this.#info(k, search.context)),
				...(truncated ? { truncated: true } : {}),
			},
		});
		return status === "lost" ? this.#textPlaced(entry, search) : entry;
	}

	/**
	 * A highlight's text looked for in the element it is drawn on (DEC-066):
	 * there, it is drawn on the lines the text has now; not there (the text
	 * changed, often the fix), the element is drawn as a box and a found
	 * element is only probable, and the panel says why.
	 */
	#withText(entry: Entry): Entry {
		const h = entry.mark.highlight;
		const el = this.#element(entry);
		if (h === undefined || el === undefined) {
			delete entry.text;
			return entry;
		}
		const found = findText(el, h);
		// Not in its element: around it, as far as its element's match lets (DEC-083).
		const near =
			found === "gone"
				? findNearby(el, h, { ways: this.#nearWays(entry) })
				: undefined;
		const range = typeof found === "string" ? (near?.range ?? null) : found;
		entry.text = {
			element: el,
			range,
			...(range === null ? {} : { said: bareText(range.toString()) }),
			...(found === "unread" ? { unread: true as const } : {}),
			lookedAt: this.#changes,
			dark: isDarkGround(backdropOf(near?.holder ?? el)?.color),
			...(near === undefined
				? {}
				: { near: { holder: near.holder, at: performance.now() } }),
		};
		const was = entry.elementStatus ?? entry.match.status;
		if (found === "unread") entry.match.textUnread = true;
		else delete entry.match.textUnread;
		withoutNear(entry.match);
		if (near !== undefined) Object.assign(entry.match, nearMatch(near));
		if (found === "gone") {
			entry.match.textChanged = true;
			if (was === "found") entry.match.status = "probable";
		} else {
			// Found, or not read (a very long element): nothing is claimed.
			delete entry.match.textChanged;
			if (was !== "no-element") entry.match.status = was;
		}
		return entry;
	}

	/**
	 * A highlight whose element was not found, looked for around the place
	 * its recorded selector names (DEC-083): found there (the same text, or
	 * new text between the same text before and after it), the element that
	 * holds it is its one candidate, probable at best, and the mark is drawn
	 * on the text.
	 */
	#textPlaced(entry: Entry, search: PageSearch): Entry {
		const h = entry.mark.highlight;
		const stored = entry.mark.element;
		if (h === undefined || stored === null || !entry.here) return entry;
		const place = placeOf(this.overlay.doc, stored.selector);
		const near =
			place === undefined
				? undefined
				: findNearby(place.element, h, {
						ways: nearWays("lost", 0, true),
						levels: place.levels,
					});
		if (near === undefined) return entry;
		const candidate: Candidate = {
			element: near.holder,
			score: entry.match.score,
			found: false,
		};
		entry.candidates = [candidate];
		entry.match = {
			...entry.match,
			status: "probable",
			current: 0,
			candidates: [this.#info(candidate, search.context)],
			textChanged: true,
			textPlaced: true,
			...nearMatch(near),
		};
		entry.text = {
			element: near.holder,
			range: near.range,
			said: bareText(near.range.toString()),
			lookedAt: this.#changes,
			dark: isDarkGround(backdropOf(near.holder)?.color),
			near: { holder: near.holder, placed: true, at: performance.now() },
		};
		return entry;
	}

	/** A mark of another page than the one in front: not looked for here. */
	#elsewhere(mark: Mark): Entry {
		return {
			mark,
			here: false,
			candidates: [],
			match: {
				markId: mark.id,
				number: mark.number,
				current: 0,
				status: mark.element === null ? "no-element" : "lost",
				score: 0,
				candidates: [],
			},
		};
	}

	/**
	 * The shown element left the page: a re-render, or it is gone; or a
	 * highlight's text was replaced under it (a fix, hot reload): its range
	 * collapsed, and the text is looked for again (DEC-066).
	 */
	#replaced(entry: Entry): boolean {
		if (this.#element(entry)?.isConnected === false) return true;
		const text = entry.text;
		if (!textMoved(text)) return false;
		// Text found around its element: not looked for at every change
		// (DEC-083), unless it left the page (a re-render).
		return (
			text?.near === undefined ||
			!text.near.holder.isConnected ||
			text.range?.startContainer.isConnected !== true ||
			performance.now() - text.near.at >= this.#refindMs
		);
	}

	/** The ways a highlight's text is looked for around its element, by its match (DEC-083). */
	#nearWays(entry: Entry): NearWay[] {
		return nearWays(
			entry.elementStatus ?? entry.match.status,
			entry.candidates.length,
		);
	}

	/**
	 * The text a loaded highlight is drawn on now (DEC-066, DEC-083), none
	 * where it is drawn on no text; a test reads it.
	 */
	drawnText(markId: string): string | undefined {
		const range = this.#entries.find((e) => e.mark.id === markId)?.text?.range;
		return range == null ? undefined : range.toString();
	}

	/**
	 * The next entry whose element or text was replaced, in turn from the
	 * one after the last: one that keeps changing does not keep the others
	 * waiting (DEC-083).
	 */
	#nextReplaced(): Entry | undefined {
		const n = this.#entries.length;
		for (let k = 0; k < n; k++) {
			const i = (this.#replacedAt + k) % n;
			const entry = this.#entries[i] as Entry;
			if (!this.#replaced(entry)) continue;
			this.#replacedAt = (i + 1) % n;
			return entry;
		}
		return undefined;
	}

	/**
	 * The next highlight whose text was gone and whose page changed since it
	 * was last looked for, if its text is in its element again (text that
	 * came late, a fix undone). One a pass, in turn: each look reads all of
	 * the element's text, and a long page with many changed texts must not
	 * stall (DEC-066).
	 */
	#textBack(): Entry | undefined {
		const n = this.#entries.length;
		for (let k = 0; k < n; k++) {
			const entry = this.#entries[(this.#goneAt + k) % n] as Entry;
			const text = entry.text;
			const h = entry.mark.highlight;
			if (
				text === undefined ||
				h === undefined ||
				!entry.match.textChanged ||
				// Its candidate holds the text found; the late looks look again.
				text.near?.placed ||
				text.lookedAt === this.#changes
			)
				continue;
			this.#goneAt = (this.#goneAt + k + 1) % n;
			text.lookedAt = this.#changes;
			if (typeof findText(text.element, h) !== "string") return entry;
			// Text that was found nowhere may have come around it (DEC-083).
			return text.range === null &&
				findNearby(text.element, h, { ways: this.#nearWays(entry) }) !==
					undefined
				? entry
				: undefined;
		}
		return undefined;
	}

	/**
	 * The entry as the page has it now, for an answer about this one mark: its
	 * element left the page, or the address changed within the page and the
	 * mark was not looked for since.
	 */
	#fresh(entry: Entry): void {
		this.#checkPage();
		if (!this.#replaced(entry) && !this.#stale.has(entry)) return;
		this.#stale.delete(entry);
		this.#findAgain(entry);
	}

	#findAgain(entry: Entry): void {
		renew(entry, this.#find(this.#search(), entry.mark));
		clearTextCache();
		this.#renderBar();
		this.#render();
	}

	#info(candidate: Candidate, context: DescribeContext): CandidateInfo {
		const { element, score, found } = candidate;
		const rect = element.getBoundingClientRect();
		return {
			score: Math.round(score * 100) / 100,
			summary: summarize(
				describeElement(element, context, { selector: false }),
			),
			selector: cssSelector(element),
			visible: rect.width > 0 && rect.height > 0,
			found,
		};
	}

	/**
	 * Whether the mark under `markId` in the case as loaded here is the
	 * mark `key` names (`markKey`); a copy from before a renumbering has
	 * another mark there.
	 */
	holds(markId: string, key: string): boolean {
		const c = this.#case;
		const entry = this.#entries.find((e) => e.mark.id === markId);
		return (
			c !== undefined && entry !== undefined && markKey(c, entry.mark) === key
		);
	}

	/** Whether the loaded mark `markId` is a mark of the page in front (`onPageInFront`). */
	isOwn(markId: string): boolean {
		const entry = this.#entries.find((e) => e.mark.id === markId);
		return entry !== undefined && this.#own(entry.mark);
	}

	/** Scroll to a mark's element (or another candidate) and focus it. */
	show(markId: string, candidate?: number): MarkMatch | undefined {
		const entry = this.#entries.find((e) => e.mark.id === markId);
		if (entry === undefined) return undefined;
		// Shown on purpose: the hidden marks come back with it.
		if (this.#hidden) this.reveal();
		this.#fresh(entry);
		const count = entry.candidates.length;
		if (candidate !== undefined && count > 0)
			entry.match.current = ((candidate % count) + count) % count;
		entry.match.score = entry.candidates[entry.match.current]?.score ?? 0;
		// Another candidate: its text is looked for (DEC-066).
		if (entry.text !== undefined && entry.text.element !== this.#element(entry))
			this.#withText(entry);
		this.#focused = markId;
		const element = this.#element(entry);
		// A highlight's text itself, not the middle of a tall element.
		const range = entry.text?.range;
		if (range != null && element !== undefined) scrollToMiddle(range);
		else if (element !== undefined)
			element.scrollIntoView({
				block: "center",
				inline: "nearest",
				behavior: "instant",
			});
		// No element: where it was when it was marked (DEC-086 for one not found).
		else if (
			entry.match.status === "no-element" ||
			entry.match.status === "lost"
		)
			this.#scrollTo(entry.mark);
		this.overlay.setReviewing(true);
		this.#render();
		return entry.match;
	}

	/**
	 * The element a mark is drawn on now (looked for again when a
	 * re-render replaced it), without scrolling or focusing anything.
	 */
	target(
		markId: string,
	): { element: Element | undefined; match: MarkMatch } | undefined {
		const entry = this.#entries.find((e) => e.mark.id === markId);
		if (entry === undefined) return undefined;
		this.#fresh(entry);
		return { element: this.#element(entry), match: entry.match };
	}

	/** Bring a mark without an element, or one not found, to the middle of the window where it was. */
	#scrollTo(mark: Mark): void {
		const win = this.overlay.doc.defaultView;
		if (win === null || this.#whereItWas(mark) === undefined) return;
		const b = shapeBounds(this.#stored(mark));
		win.scrollTo({
			left: b.x + b.width / 2 - win.innerWidth / 2,
			top: b.y + b.height / 2 - win.innerHeight / 2,
			behavior: "instant",
		});
	}

	/**
	 * A loaded mark's pin was clicked (DEC-027): its comment opens in the
	 * popover a new mark's comment is typed in, with the commands the panel
	 * has for it (Set status…, Verify, Reopen…, Delete mark) and Done,
	 * and the side panel shows the mark.
	 */
	pick(number: number): void {
		const c = this.#case;
		const entry = this.#entries.find((e) => e.mark.number === number);
		if (c === undefined || entry === undefined) return;
		const { mark } = entry;
		// Open for this mark already: what is being typed stays.
		if (this.#open?.markId === mark.id && !this.overlay.popover.hidden) return;
		const open: OpenMark = {
			markId: mark.id,
			mark: markKey(c, mark),
			mode: "main",
			base: mark.comment,
			draft: mark.comment,
			status: markStatus(mark),
			flagged: mark.attention !== undefined,
			field: undefined,
			problem: this.overlay.doc.createElement("p"),
			controls: [],
			remove: undefined,
			armedAt: undefined,
			busy: false,
		};
		this.overlay.openPopover([], () => {
			// Closed for another popover, or by a click beside it: a comment
			// typed is the mark's, as a new mark's is; a form half filled in
			// settles nothing.
			if (this.#open !== open) return;
			this.#open = undefined;
			const text = typed(open).trim();
			if (!open.busy && text !== open.base)
				void this.#ask({
					type: "mark:comment",
					caseId: c.id,
					markId: mark.id,
					text,
				});
		});
		this.#open = open;
		// Its element is outlined, as after the panel's Show.
		this.#focused = mark.id;
		this.#fill(open);
		void this.#ask({
			type: "mark:picked",
			caseId: c.id,
			markId: mark.id,
		});
	}

	/** The open popover's mark, as the case has it now. */
	#openMark(): { c: Case; open: OpenMark; mark: Mark } | undefined {
		const c = this.#case;
		const open = this.#open;
		if (c === undefined || open === undefined) return undefined;
		const mark = this.#entries.find((e) => e.mark.id === open.markId)?.mark;
		return mark === undefined ? undefined : { c, open, mark };
	}

	/** Draw the popover's view (`open.mode`) and put it at its mark. */
	#fill(open: OpenMark): void {
		const now = this.#openMark();
		if (now === undefined || now.open !== open) return;
		const { mark } = now;
		const doc = this.overlay.doc;
		// What was typed in the view that goes stays the draft.
		typed(open);
		open.controls = [];
		open.remove = undefined;
		open.armedAt = undefined;
		open.field = undefined;
		const problem = doc.createElement("p");
		problem.className = "problem";
		problem.setAttribute("role", "alert");
		problem.hidden = true;
		open.problem = problem;
		const button = (
			text: string,
			action: string,
			run: () => void,
			primary = false,
		) => {
			const b = doc.createElement("button");
			b.type = "button";
			if (primary) b.className = "primary";
			b.dataset["action"] = action;
			b.textContent = text;
			b.addEventListener("click", run);
			open.controls.push(b);
			return b;
		};
		const row = (className: string, ...children: Node[]) => {
			const div = doc.createElement("div");
			div.className = className;
			div.append(...children);
			return div;
		};
		const pin = doc.createElement("span");
		pin.className = "pin";
		pin.style.background = reviewColour({ status: open.status });
		pin.textContent = String(mark.number);
		const label = doc.createElement("div");
		label.className = "label";
		const back = () => {
			if (open.busy) return;
			open.mode = "main";
			this.#fill(open);
		};
		let content: Node[];
		let focus: { focus(): void };
		if (open.mode === "status") {
			label.append(pin, `Set the status of mark ${mark.number}`);
			const name = `sitegloss-status-${mark.id}`;
			const chosen: StatusChoice =
				open.status === "open" ? "fixed" : open.status;
			const choices = doc.createElement("div");
			choices.className = "choices";
			choices.setAttribute("role", "radiogroup");
			choices.setAttribute("aria-label", "Status");
			for (const kind of STATUS_CHOICES) {
				const radio = doc.createElement("input");
				radio.type = "radio";
				radio.name = name;
				radio.value = kind;
				radio.checked = kind === chosen;
				const choice = doc.createElement("label");
				choice.className = "choice";
				choice.title = STATUS_CHOICE_HELP[kind];
				choice.append(radio, STATUS_LABEL[kind]);
				choices.append(choice);
			}
			// A label that shows, not a placeholder in its place (DEC-060).
			const noteLabel = doc.createElement("p");
			noteLabel.className = "note-label";
			noteLabel.textContent = "Note (optional): what was done, or why";
			// Typed in a frame of the extension's own (DEC-064); Enter saves.
			const note = new PageField(doc, {
				label: "Note (optional): what was done, or why",
				value: mark.resolution?.note ?? "",
				maxLength: MAX_COMMENT,
				enterSubmits: true,
			});
			const save = () => {
				const kind = (choices.querySelector<HTMLInputElement>("input:checked")
					?.value ?? chosen) as StatusChoice;
				void this.#settle(open, {
					type: "mark:status",
					caseId: now.c.id,
					markId: mark.id,
					kind,
					note: note.value,
				});
			};
			note.onSubmit = save;
			note.onEscape = back;
			note.onPanel = () => this.#toPanel(now.c.id, mark.number, "status");
			content = [
				label,
				choices,
				noteLabel,
				note.element,
				problem,
				row(
					"row",
					button("Cancel", "mark-back", back),
					button("Save", "mark-set-status-done", save, true),
				),
			];
			focus = note;
		} else if (open.mode === "reopen") {
			label.append(pin, "Reopen");
			// Help under the label, not a placeholder that looks like text (DEC-060).
			const help = doc.createElement("p");
			help.className = "help";
			help.textContent =
				"What is still wrong? Its status so far stays in its history.";
			const note = new PageField(doc, {
				label: `What is still wrong with mark ${mark.number}`,
				description: help.textContent,
				value: "",
				maxLength: MAX_REOPEN_NOTE,
			});
			const reopen = () => {
				// The developer reads it first: a reopen says why.
				if (note.value.trim() === "") return;
				void this.#settle(open, {
					type: "mark:reopen",
					caseId: now.c.id,
					markId: mark.id,
					note: note.value,
				});
			};
			const done = withSaveKey(
				button("Reopen", "mark-reopen-done", reopen, true),
			);
			done.disabled = true;
			note.onInput = (value) => {
				if (!open.busy) done.disabled = value.trim() === "";
			};
			note.onSubmit = reopen;
			note.onEscape = back;
			note.onPanel = () => this.#toPanel(now.c.id, mark.number, "reopen");
			content = [
				label,
				help,
				note.element,
				problem,
				row("row", button("Cancel", "mark-back", back), done),
			];
			focus = note;
		} else if (open.mode === "attention") {
			label.append(pin, "Needs attention");
			const help = doc.createElement("p");
			help.className = "help";
			help.textContent =
				"Ask the question itself in a comment on the mark. Setting the mark's status or closing the case clears the flag.";
			const note = new PageField(doc, {
				label: "Note (optional): why, in a few words",
				description: help.textContent,
				value: mark.attention?.note ?? "",
				maxLength: MAX_ATTENTION_NOTE,
			});
			const flag = () =>
				void this.#settle(open, {
					type: "mark:attention",
					caseId: now.c.id,
					markId: mark.id,
					on: true,
					note: note.value,
				});
			note.onSubmit = flag;
			note.onEscape = back;
			note.onPanel = () => this.#toPanel(now.c.id, mark.number, "attention");
			content = [
				label,
				note.element,
				help,
				problem,
				row(
					"row",
					button("Cancel", "mark-back", back),
					withSaveKey(button("Flag", "mark-attention-done", flag, true)),
				),
			];
			focus = note;
		} else {
			label.append(pin, "Comment");
			if (open.status !== "open") {
				const state = doc.createElement("span");
				state.className = "state";
				state.textContent = STATUS_LABEL[open.status];
				label.append(state);
			}
			const field = new PageField(doc, {
				label: `Comment of mark ${mark.number}`,
				value: open.draft,
				maxLength: MAX_COMMENT,
			});
			field.onSubmit = () => void this.#done();
			// What was typed is dropped, as the panel's Cancel does.
			field.onEscape = () => this.#closeMark();
			field.onPanel = () => this.#toPanel(now.c.id, mark.number, "comment");
			open.field = field;
			// The panel's commands for a mark of this status, in its order.
			const commands: HTMLButtonElement[] = [];
			if (open.status === "open")
				commands.push(
					button(
						"Set status…",
						"mark-set-status",
						() => void this.#form(open, "status"),
					),
				);
			else {
				if (open.status === "fixed")
					commands.push(
						button(
							"Verify",
							"mark-verify",
							() =>
								void this.#settle(open, {
									type: "mark:verify",
									caseId: now.c.id,
									markId: mark.id,
								}),
						),
					);
				commands.push(
					button(
						"Reopen…",
						"mark-reopen",
						() => void this.#form(open, "reopen"),
					),
					button(
						"Set status…",
						"mark-set-status",
						() => void this.#form(open, "status"),
					),
				);
			}
			// The flag (DEC-087), as the panel offers it: Needs attention… on an
			// open or fixed mark of an open case, Clear flag on a flagged one;
			// none where the team's server does not take it.
			// A flag set here that the server has not stamped is cleared here
			// whatever the gate says: nothing of it was sent.
			if (mark.attention !== undefined && (this.flags || flagOfHere(mark)))
				commands.push(
					button(
						"Clear flag",
						"mark-clear-flag",
						() =>
							void this.#settle(open, {
								type: "mark:attention",
								caseId: now.c.id,
								markId: mark.id,
								on: false,
								note: "",
							}),
					),
				);
			else if (this.flags && mayFlag(now.c, mark))
				commands.push(
					button(
						"Needs attention…",
						"mark-attention",
						() => void this.#form(open, "attention"),
					),
				);
			// A picture of what the screenshot does not show (DEC-058): the
			// panel's dialog, never a paste on the page.
			// Apart from the status's commands, which are the panel's.
			const addImage =
				(mark.images?.length ?? 0) < MAX_MARK_IMAGES
					? button(
							"Add another image…",
							"mark-add-image",
							() => void this.#addImage(open),
						)
					: undefined;
			const remove = button(
				"Delete mark",
				"mark-delete",
				() => void this.#delete(),
			);
			open.remove = remove;
			content = [
				label,
				field.element,
				problem,
				row("commands", ...commands),
				...(addImage === undefined ? [] : [row("row", addImage)]),
				row(
					"row",
					remove,
					withSaveKey(
						button("Done", "mark-done", () => void this.#done(), true),
					),
				),
			];
			focus = field;
		}
		this.overlay.popover.replaceChildren(...content);
		this.#render();
		focus.focus();
	}

	/**
	 * Ask the panel, with the buttons off meanwhile; says why it did not work.
	 * Answers whether it did, and `false` when the popover went meanwhile.
	 */
	async #request(open: OpenMark, request: MarkRequest): Promise<boolean> {
		// Not to be told from another mark any more: nothing is asked for it.
		if (open.lost) {
			open.problem.textContent = MARK_CHANGED;
			open.problem.hidden = false;
			return false;
		}
		open.busy = true;
		const was = open.controls.map((b) => b.disabled);
		for (const b of open.controls) b.disabled = true;
		open.problem.hidden = true;
		// About the mark the popover is on now, and said which one that is:
		// the panel refuses when the case has another mark under that id.
		const answer = await this.#ask({
			...request,
			markId: open.markId,
			mark: open.mark,
		});
		if (this.#open !== open) return false;
		open.busy = false;
		open.controls.forEach((b, i) => {
			b.disabled = was[i] ?? false;
		});
		if (answer.ok) return true;
		open.problem.textContent = answer.error;
		open.problem.hidden = false;
		return false;
	}

	/** A comment typed is stored before anything else is done with the mark. */
	async #keep(open: OpenMark): Promise<boolean> {
		const now = this.#openMark();
		if (now === undefined || now.open !== open) return false;
		const text = typed(open).trim();
		if (text === open.base) return true;
		const kept = await this.#request(open, {
			type: "mark:comment",
			caseId: now.c.id,
			markId: open.markId,
			text,
		});
		if (kept) {
			open.base = text;
			open.draft = text;
		}
		return kept;
	}

	/** Set status…, Reopen… or Needs attention…: its form takes the popover. */
	async #form(
		open: OpenMark,
		mode: "status" | "reopen" | "attention",
	): Promise<void> {
		if (open.busy || this.#open !== open) return;
		if (!(await this.#keep(open))) return;
		open.mode = mode;
		this.#fill(open);
	}

	/** A command that settles the mark: done, the popover goes. */
	async #settle(open: OpenMark, request: MarkRequest): Promise<void> {
		if (open.busy || this.#open !== open) return;
		if (!(await this.#keep(open))) return;
		if (await this.#request(open, request)) this.#closeMark();
	}

	/** Done: a changed comment is stored, then the popover goes. */
	async #done(): Promise<void> {
		const open = this.#open;
		if (open === undefined || open.busy) return;
		if (await this.#keep(open)) this.#closeMark();
	}

	/**
	 * "Add another image…": a comment typed is stored first, then the panel
	 * is asked to open its dialog for the mark, and the popover goes.
	 */
	/** The side panel takes the mark's form; the popover goes (DEC-064). */
	#toPanel(
		caseId: string,
		number: number,
		what: "comment" | "status" | "reopen" | "attention",
	): void {
		this.onPanel?.(caseId, number, what);
		this.#closeMark();
	}

	async #addImage(open: OpenMark): Promise<void> {
		const now = this.#openMark();
		if (now === undefined || now.open !== open || open.busy) return;
		if (!(await this.#keep(open))) return;
		if (
			await this.#request(open, {
				type: "mark:add-image",
				caseId: now.c.id,
				markId: now.mark.id,
			})
		)
			this.#closeMark();
	}

	/** Delete mark: asked twice, as in the panel; the mark leaves the case. */
	async #delete(): Promise<void> {
		const now = this.#openMark();
		if (now === undefined || now.open.busy) return;
		const { open } = now;
		const remove = open.remove;
		if (remove === undefined) return;
		if (open.armedAt === undefined) {
			const at = Date.now();
			open.armedAt = at;
			remove.textContent = "Really delete?";
			remove.setAttribute("data-armed", "");
			setTimeout(() => {
				if (this.#open !== open || open.armedAt !== at || open.busy) return;
				open.armedAt = undefined;
				remove.textContent = "Delete mark";
				remove.removeAttribute("data-armed");
			}, DELETE_ARMED_MS);
			return;
		}
		if (Date.now() - open.armedAt < DELETE_CLICK_GAP_MS) return;
		if (
			await this.#request(open, {
				type: "mark:delete",
				caseId: now.c.id,
				markId: now.mark.id,
			})
		)
			this.#closeMark();
	}

	/**
	 * The case changed under the open popover: it goes with its mark (deleted
	 * here, in the panel, by an AI app); a comment changed elsewhere shows
	 * unless one is being typed; another status draws its commands anew.
	 */
	#follow(c: Case): void {
		const open = this.#open;
		if (open === undefined) return;
		// Its mark, under whatever id it has now. Gone: the popover goes,
		// with what was typed.
		const mark = markFor(c, open.markId, open.mark);
		if (mark === undefined) {
			this.#closeMark();
			return;
		}
		// The id is another mark's, and more than one mark has this one's
		// screenshot and drawing: a change is not applied to the first found.
		// It is refused and said, and what was typed stays to be read.
		if (mark === "ambiguous") {
			open.lost = true;
			open.problem.textContent = MARK_CHANGED;
			open.problem.hidden = false;
			return;
		}
		open.lost = false;
		const moved = mark.id !== open.markId;
		open.markId = mark.id;
		const untouched = typed(open).trim() === open.base;
		open.base = mark.comment;
		if (untouched) {
			open.draft = mark.comment;
			if (open.field !== undefined) open.field.value = mark.comment;
		}
		const status = markStatus(mark);
		// Another number: the popover says the one the mark has now, and what
		// is being typed stays (`#fill` keeps it).
		if (moved && !open.busy) {
			open.status = status;
			this.#fill(open);
			return;
		}
		const flagged = mark.attention !== undefined;
		if (status === open.status && flagged === open.flagged) return;
		open.status = status;
		open.flagged = flagged;
		// A request under way ends the popover or says why not; a form open
		// is answered by the panel, which knows the mark as it is now.
		if (open.mode === "main" && !open.busy) this.#fill(open);
	}

	/**
	 * A comment typed into a mark's popover is stored as a click beside it
	 * stores it, before the bar's Hide or × closes it (DEC-088).
	 */
	#keepTyped(): void {
		if (this.#open !== undefined) this.overlay.dismissPopover();
	}

	/** The popover goes, with what was typed in it. */
	#closeMark(): void {
		if (this.#open === undefined) return;
		this.#open = undefined;
		this.overlay.closePopover();
	}

	/**
	 * `case:clear` for `caseId` (none: whatever is drawn). Another case, an AI
	 * app's loaded meanwhile, stays; a load of the case still under way stops
	 * too, or it would draw the marks after the clear ("← All cases" during a
	 * draw).
	 */
	clearFor(caseId: string | undefined): void {
		if (
			caseId === undefined ||
			caseId === this.caseId ||
			caseId === this.loadingCaseId
		)
			this.clear();
	}

	clear(): void {
		this.#closeMark();
		this.#generation++;
		clearInterval(this.#timer);
		this.#observer?.disconnect();
		this.#observer = undefined;
		this.#timer = undefined;
		this.#case = undefined;
		this.#entries = [];
		this.#stale.clear();
		this.#late = { ticks: 0, changes: 0 };
		this.#focused = undefined;
		this.#hidden = false;
		this.overlay.renderReview([]);
		this.#sayFound();
		this.overlay.setMarksHidden(false);
		this.overlay.setReviewing(false);
	}

	#element(entry: Entry): Element | undefined {
		return entry.candidates[entry.match.current]?.element;
	}

	#schedule(): void {
		if (this.#frame !== 0 || !this.overlay.reviewing) return;
		this.#frame = requestAnimationFrame(() => {
			this.#frame = 0;
			this.#render();
		});
	}

	/** A mark in document coordinates, as it was on its shot. */
	#stored(mark: Mark): Shape {
		const shot = this.#case?.shots.find((s) => s.id === mark.shot);
		return translateShape(mark.shape, shot?.scrollX ?? 0, shot?.scrollY ?? 0);
	}

	/** A mark on its element, whose box is `rect` now. */
	#onElement(entry: Entry, rect: Rect): ReviewItem {
		const { mark } = entry;
		const details = mark.element;
		// A highlight on its text's lines as they are now (DEC-066).
		const text = entry.text;
		const lines =
			text?.range !== null && text?.range !== undefined
				? rangeLines(text.range)
				: undefined;
		const onText = lines !== undefined && lines.length > 0;
		return {
			number: mark.number,
			shape: onText
				? { kind: "box", rect: boundsOfRects(lines) }
				: details
					? shapeOnBox(this.#stored(mark), details.rect, rect)
					: mark.shape,
			rect,
			// The shown candidate itself decides the colour; a highlight whose
			// text is not there is unsure.
			found:
				entry.match.status !== "ambiguous" &&
				entry.match.textChanged !== true &&
				entry.candidates[entry.match.current]?.found === true,
			focused: mark.id === this.#focused,
			status: markStatus(mark),
			...(onText ? { lines, dark: text?.dark === true } : {}),
		};
	}

	/**
	 * A mark without an element, or one whose element was not found (shown,
	 * DEC-086), where it was; its page may be another route.
	 */
	#whereItWas(mark: Mark): ReviewItem | undefined {
		// Only on its own page: a case spans pages (DEC-038).
		if (!this.#own(mark)) return undefined;
		const win = this.overlay.doc.defaultView;
		const shot = this.#case?.shots.find((s) => s.id === mark.shot);
		const dx = (shot?.scrollX ?? 0) - (win?.scrollX ?? 0);
		const dy = (shot?.scrollY ?? 0) - (win?.scrollY ?? 0);
		return {
			number: mark.number,
			shape: translateShape(mark.shape, dx, dy),
			// A highlight without an element: its lines where they were (DEC-066).
			...(mark.highlight === undefined
				? {}
				: {
						lines: translateHighlight(mark.highlight, dx, dy).rects,
						dark: isDarkGround(mark.element?.backdrop?.color),
					}),
			rect: null,
			found: false,
			focused: mark.id === this.#focused,
			status: markStatus(mark),
		};
	}

	#render(): void {
		if (!this.overlay.reviewing) return;
		const items: ReviewItem[] = [];
		/** The mark the popover is open for, where it is drawn now. */
		let open: ReviewItem | undefined;
		/** Each mark drawn, at its place in the case: the later on top. */
		const drawn: (ReviewItem | undefined)[] = [];
		const onElement: {
			at: number;
			el: Element;
			rect: Rect;
			item: ReviewItem;
		}[] = [];
		this.#visibility.begin();
		this.#entries.forEach((entry, at) => {
			if (entry.match.status === "no-element") {
				drawn[at] = this.#whereItWas(entry.mark);
				return;
			}
			// Not found on its own page: where it was, only while it is the
			// mark shown (its Show, its pin), so a page is not strewn with
			// marks at old places (DEC-086).
			if (entry.match.status === "lost" && this.#element(entry) === undefined) {
				const was =
					entry.mark.id === this.#focused
						? this.#whereItWas(entry.mark)
						: undefined;
				if (was !== undefined) drawn[at] = { ...was, lost: true };
				return;
			}
			// A highlight found around its element: where its text is (DEC-083).
			const el =
				(entry.match.status === "lost"
					? undefined
					: entry.text?.near?.holder) ?? this.#element(entry);
			if (el === undefined || !el.isConnected) return;
			const r = el.getBoundingClientRect();
			if (r.width === 0 && r.height === 0) return;
			const rect = { x: r.x, y: r.y, width: r.width, height: r.height };
			onElement.push({ at, el, rect, item: this.#onElement(entry, rect) });
		});
		// Only where its element shows: not over a head its pane scrolled it
		// under, nor anywhere while nothing of it shows (DEC-075). In the
		// order whose turn it is to be hit-tested.
		for (const { at, el, rect, item } of this.#visibility.byTurn(onElement)) {
			const bounds = shapeBounds(item.shape);
			const pin = pinPosition(item);
			const radius = badgeRadius(item.shape);
			const reach = union(union(rect, bounds), {
				x: pin.x - radius,
				y: pin.y - radius,
				width: 2 * radius,
				height: 2 * radius,
			});
			const view = this.#visibility.viewOf(el, rect, reach, this.#changes);
			const clipped = clipMark({ element: rect, bounds, pin, radius, view });
			if (clipped !== null) drawn[at] = { ...item, ...clipped };
		}
		this.#entries.forEach((entry, at) => {
			const item = drawn[at];
			if (item === undefined) return;
			items.push(item);
			if (entry.mark.id === this.#open?.markId) open = item;
		});
		this.overlay.renderReview(items);
		// Hit tests this pass had no time for: in the next frames (DEC-075).
		if (this.#visibility.pending) this.#schedule();
		this.#sayFound();
		// The popover follows what is drawn of its mark. A mark not drawn (off
		// the page, cut away, covered) leaves it where it is, with what is
		// being typed in it (DEC-075).
		if (open !== undefined)
			this.overlay.placePopover(drawnBounds(open as ReviewItem));
	}

	/**
	 * Which of the case's marks are found on this page, drawn or not (a mark
	 * out of sight is not drawn, DEC-075), on `svg.marks` as `data-found`; a
	 * test reads it. Gone with the case.
	 */
	#sayFound(): void {
		const marks = this.overlay.marks;
		if (marks === undefined) return;
		if (this.#case === undefined) {
			marks.removeAttribute("data-found");
			return;
		}
		marks.setAttribute(
			"data-found",
			this.#entries
				.filter(
					(e) =>
						e.match.status !== "lost" &&
						e.match.status !== "no-element" &&
						this.#element(e) !== undefined,
				)
				.map((e) => e.mark.number)
				.sort((a, b) => a - b)
				.join(","),
		);
	}

	#renderBar(): void {
		const doc = this.overlay.doc;
		// Only the page in front's marks count (DEC-057). Verified and
		// dismissed marks are drawn, faded, but no longer counted; open ones
		// and those to verify are what to look at.
		const own = this.#entries.filter((e) => e.here);
		const active = own.filter((e) => {
			const status = markStatus(e.mark);
			return status === "open" || status === "fixed";
		});
		const found = active.filter(
			(e) => e.match.status !== "lost" && e.match.status !== "no-element",
		).length;
		const fixed = active.filter((e) => markStatus(e.mark) === "fixed").length;
		const title = doc.createElement("span");
		title.className = "title";
		title.textContent = this.#case?.title ?? "";
		const count = doc.createElement("span");
		count.className = "count";
		count.textContent =
			this.#entries.length > 0 && own.length === 0
				? "no marks on this page"
				: active.length === 0 && own.length > 0
					? "none open or fixed"
					: `${found} of ${active.length} found${fixed > 0 ? ` · ${fixed} fixed` : ""}`;
		const sep = doc.createElement("span");
		sep.className = "sep";
		sep.setAttribute("aria-hidden", "true");
		sep.textContent = "·";
		const text = doc.createElement("span");
		text.className = "text";
		text.dataset["role"] = "review-status";
		text.append(title, sep, count);
		const bar = this.overlay.reviewBar;
		const c = this.#case;
		// Hidden: the logo alone, which brings the marks back (DEC-061), and
		// the × that takes the case off this page (DEC-088).
		if (this.#hidden) {
			const name = `Show the marks of “${c?.title ?? ""}”`;
			// The same pill while nothing changed: its focus and a press stay.
			const was = bar.querySelector('[data-action="review-show"]');
			if (
				bar.classList.contains("pill") &&
				was?.getAttribute("aria-label") === name
			)
				return;
			bar.classList.add("pill");
			const show = doc.createElement("button");
			show.type = "button";
			show.className = "show-marks";
			show.dataset["action"] = "review-show";
			show.setAttribute("aria-label", name);
			show.title = `${name}. Drag it to move it.`;
			show.append(ring(doc));
			show.addEventListener("click", () => {
				this.reveal();
				this.onHiddenChange?.(false);
			});
			bar.replaceChildren(show, this.#closeButton(c?.title ?? ""));
			return;
		}
		bar.classList.remove("pill");
		// The bar's buttons stay the same elements: a click pressed on one while
		// the case is drawn again (a mark added, a search again) still lands.
		let hide = bar.querySelector<HTMLButtonElement>(
			'[data-action="review-hide"]',
		);
		if (hide === null) {
			const grip = doc.createElement("button");
			grip.type = "button";
			grip.className = "grip";
			grip.dataset["action"] = "review-move";
			grip.setAttribute(
				"aria-label",
				"Move the Sitegloss bar: arrow keys move it, Home puts it back at the top right",
			);
			grip.title =
				"Drag to move the bar; a double click puts it back at the top right";
			grip.textContent = "⠿";
			const add = doc.createElement("button");
			add.type = "button";
			add.dataset["action"] = "review-add";
			add.textContent = "Add marks";
			add.title = "Draw new marks on this page into the case";
			add.addEventListener("click", () => {
				if (this.#case) this.onAddMarks?.(this.#case);
			});
			hide = doc.createElement("button");
			hide.type = "button";
			hide.dataset["action"] = "review-hide";
			hide.textContent = "Hide marks";
			hide.title =
				"Take the marks off this page; the Sitegloss logo stays here and brings them back";
			hide.addEventListener("click", () => {
				this.hide();
				this.onHiddenChange?.(true);
			});
			bar.replaceChildren(
				grip,
				ring(doc),
				text,
				add,
				hide,
				this.#closeButton(c?.title ?? ""),
			);
			return;
		}
		bar.querySelector('[data-role="review-status"]')?.replaceWith(text);
		// A case renamed meanwhile: the × names it as it is now.
		const close = bar.querySelector('[data-action="review-close"]');
		if (close !== null) closeLabels(close, c?.title ?? "");
	}

	/** The bar's ×: the case off this page for good (DEC-088). */
	#closeButton(title: string): HTMLButtonElement {
		const close = this.overlay.doc.createElement("button");
		close.type = "button";
		close.className = "close";
		close.dataset["action"] = "review-close";
		closeLabels(close, title);
		const x = this.overlay.doc.createElement("span");
		x.setAttribute("aria-hidden", "true");
		x.textContent = "×";
		close.append(x);
		close.addEventListener("click", () => this.takeOff());
		return close;
	}

	/**
	 * The bar's ×: the case, its marks and the bar leave this page, as the
	 * panel's `case:clear` takes them off, and the panel is told, so it does
	 * not draw them here again by itself (DEC-088). A comment open in a
	 * mark's popover is stored as a close of it stores it; the page's own
	 * `onTakeOff` ends an adding to the case, as Hide does.
	 */
	takeOff(): void {
		const c = this.#case;
		if (c === undefined) return;
		this.#keepTyped();
		this.clear();
		this.onTakeOff?.(c);
	}
}

/** What is drawn of a mark: its shape cut to its clip (DEC-075), with its pin. */
function drawnBounds(item: ReviewItem): Rect {
	const bounds = shapeBounds(item.shape);
	const cut =
		item.clip === undefined ? bounds : (intersect(bounds, item.clip) ?? bounds);
	return item.pin === undefined
		? cut
		: union(cut, { x: item.pin.x, y: item.pin.y, width: 0, height: 0 });
}

/** What the bar's × says it does (DEC-088). */
function closeLabels(close: Element, title: string): void {
	close.setAttribute("aria-label", `Take “${title}” off this page`);
	close.setAttribute(
		"title",
		`Take the case's marks and this bar off this page. Open the case in the Sitegloss ${PANEL} to show them again.`,
	);
}
