/** The panel's list of cases (`src/sidepanel/case-list.ts`): what it reads, and when. */
import { beforeEach, expect, test } from "bun:test";
import type { Case } from "../src/lib/case.ts";
import { MemoryStore } from "../src/lib/store.ts";
import { CaseList } from "../src/sidepanel/case-list.ts";
import { putCase, sampleCase } from "./fixtures.ts";

const COLLECT_MS = 10;

/** The store, counting what is read of it. */
class CountingStore extends MemoryStore {
	reads: string[] = [];
	/** Held back until this is through. */
	hold: Promise<void> | undefined;
	fail = false;

	override async listCases(): Promise<Case[]> {
		this.reads.push("all");
		if (this.fail) throw new Error("blocked");
		const read = await super.listCases();
		await this.hold;
		return read;
	}

	override async getCase(id: string): Promise<Case | undefined> {
		this.reads.push(id);
		const read = await super.getCase(id);
		await this.hold;
		return read;
	}
}

let store: CountingStore;
let cases: Case[] | undefined;
let drawn: number;
let heard: [string, boolean][];
let list: CaseList;

const add = (id: string, minute: number) =>
	putCase(store, {
		...sampleCase(id),
		updatedAt: `2026-12-29T08:${String(minute).padStart(2, "0")}:00.000Z`,
	});
const ids = () => cases?.map((c) => c.id);
const collected = () => Bun.sleep(COLLECT_MS * 4);

beforeEach(async () => {
	store = new CountingStore();
	cases = undefined;
	drawn = 0;
	heard = [];
	list = new CaseList({
		store,
		get: () => cases,
		set: (next) => {
			cases = next;
			drawn++;
		},
		onHeard: (read) => {
			for (const [id, c] of read) heard.push([id, c !== undefined]);
		},
		collectMs: COLLECT_MS,
	});
	for (let i = 0; i < 5; i++) await add(`c_${i}`, i);
	await list.readAll();
	store.reads = [];
	drawn = 0;
});

test("a burst of changes is one reading of the changed cases alone, and one drawing", async () => {
	expect(ids()).toEqual(["c_4", "c_3", "c_2", "c_1", "c_0"]);
	await add("c_1", 30);
	await add("c_new", 31);
	await store.deleteCase("c_3");
	for (let i = 0; i < 3; i++)
		for (const id of ["c_1", "c_new", "c_3"]) list.heard(id);
	await collected();
	expect(store.reads.sort()).toEqual(["c_1", "c_3", "c_new"]);
	expect(drawn).toBe(1);
	expect(ids()).toEqual(["c_new", "c_1", "c_4", "c_2", "c_0"]);
	// Each heard of once; a deleted one as gone.
	expect(heard.sort()).toEqual([
		["c_1", true],
		["c_3", false],
		["c_new", true],
	]);
	// The same as the whole list would be.
	expect(cases).toEqual(await store.listCases());
});

test("the panel's own changes are read, and not heard of", async () => {
	await add("c_0", 40);
	list.changed("c_0");
	await collected();
	expect(ids()?.[0]).toBe("c_0");
	expect(heard).toEqual([]);
});

test("a change said while an older reading is at work is read after it", async () => {
	const gate = Promise.withResolvers<void>();
	store.hold = gate.promise;
	list.changed("c_2");
	await collected();
	await add("c_2", 50);
	list.changed("c_2");
	await collected();
	expect(store.reads).toEqual(["c_2"]);
	gate.resolve();
	await collected();
	expect(store.reads).toEqual(["c_2", "c_2"]);
	expect(ids()?.[0]).toBe("c_2");
});

test("many changed cases are one reading of the whole list; one that fails keeps the list, and is made up for", async () => {
	for (let i = 0; i < 60; i++) await add(`n_${i}`, i % 60);
	store.fail = true;
	for (let i = 0; i < 60; i++) list.heard(`n_${i}`);
	await collected();
	expect(store.reads).toEqual(["all"]);
	expect(cases).toHaveLength(5);
	expect(heard).toEqual([]);
	store.fail = false;
	list.changed("c_0");
	await collected();
	expect(store.reads).toEqual(["all", "all"]);
	expect(cases).toHaveLength(65);
	expect(heard).toHaveLength(60);
});
