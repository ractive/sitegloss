/**
 * The panel's copy of the list of cases (DEC-096): read whole once, then only
 * the cases said to have changed are read again and put in their place. One
 * reading at a time, and each begins after the change it is for was said (a
 * change is said once it is stored), so an older reading never ends up over
 * a newer one.
 */

import type { Case } from "../lib/case.ts";
import { type CaseStore, RETRY_AFTER_MS } from "../lib/store.ts";

/** Changes said within this long of the first are one reading, and one drawing. */
export const COLLECT_MS = 100;

/** More changed cases than this are read as the whole list. */
const MANY = 50;

const newestFirst = (a: Case, b: Case) =>
	b.updatedAt.localeCompare(a.updatedAt) || (a.id < b.id ? -1 : 1);

/** `cases` with what was read of some of them in its place: a case, or none any more. */
export function withRead(
	cases: readonly Case[],
	read: ReadonlyMap<string, Case | undefined>,
): Case[] {
	const next = cases.filter((c) => !read.has(c.id));
	for (const c of read.values()) if (c !== undefined) next.push(c);
	return next.sort(newestFirst);
}

export interface CaseListDeps {
	store: Pick<CaseStore, "listCases" | "getCase">;
	/** The list as it is now. */
	get: () => readonly Case[] | undefined;
	set: (cases: Case[]) => void;
	/** The cases heard of (`heard`) as they are now, once per reading; none: deleted. */
	onHeard: (read: ReadonlyMap<string, Case | undefined>) => void;
	collectMs?: number;
}

export class CaseList {
	readonly #deps: CaseListDeps;
	/** The whole list is to be read. */
	#all = false;
	readonly #changed = new Set<string>();
	readonly #heard = new Set<string>();
	#timer: ReturnType<typeof setTimeout> | undefined;
	#reading: Promise<void> | undefined;

	constructor(deps: CaseListDeps) {
		this.#deps = deps;
	}

	/** Read every case, now or after the reading at work. */
	readAll(): Promise<void> {
		this.#all = true;
		return this.#read();
	}

	/** The panel stored or deleted these cases. */
	changed(...ids: string[]): void {
		for (const id of ids) this.#changed.add(id);
		this.#soon();
	}

	/** Someone else did (an AI app, the team, another window). */
	heard(id: string): void {
		this.#heard.add(id);
		this.changed(id);
	}

	#soon(): void {
		// Not begun anew by each change: a long burst shows as it goes.
		this.#timer ??= setTimeout(() => {
			this.#timer = undefined;
			void this.#read().catch((error: unknown) => {
				console.warn("Sitegloss: the list of cases", error);
				setTimeout(() => this.#soon(), RETRY_AFTER_MS);
			});
		}, this.#deps.collectMs ?? COLLECT_MS);
	}

	#read(): Promise<void> {
		this.#reading ??= this.#loop().finally(() => {
			this.#reading = undefined;
		});
		return this.#reading;
	}

	async #loop(): Promise<void> {
		const { store, get, set, onHeard } = this.#deps;
		while (this.#all || this.#changed.size > 0) {
			const ids = [...this.#changed];
			const heard = [...this.#heard];
			const before = get();
			const whole = this.#all || before === undefined || ids.length > MANY;
			this.#all = false;
			this.#changed.clear();
			this.#heard.clear();
			let read: Map<string, Case | undefined>;
			try {
				if (whole) {
					const cases = await store.listCases();
					const now = new Map(cases.map((c) => [c.id, c]));
					read = new Map(ids.map((id) => [id, now.get(id)]));
					set(cases);
				} else {
					read = new Map(
						await Promise.all(
							ids.map(async (id) => [id, await store.getCase(id)] as const),
						),
					);
					set(withRead(get() ?? [], read));
				}
			} catch (error) {
				// Not lost: with the next change, or after a while.
				this.#all ||= whole;
				for (const id of ids) this.#changed.add(id);
				for (const id of heard) this.#heard.add(id);
				throw error;
			}
			if (heard.length > 0)
				onHeard(new Map(heard.map((id) => [id, read.get(id)])));
		}
	}
}
