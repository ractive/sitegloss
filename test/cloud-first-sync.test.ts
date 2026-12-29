/**
 * The first read of a team's cases and what a run asks for first (DEC-096),
 * against the API in memory: cases told one by one, what a run that stops
 * midway leaves, a team taken up again, and the state said meanwhile.
 */

import { beforeEach, describe, expect, test } from "bun:test";
import { withClosed, withComment, withoutMark } from "../src/lib/case.ts";
import { ApiFailure, type Me, type Op } from "../src/lib/cloud/api.ts";
import {
	type Account,
	type CaseBook,
	type CloudStatus,
	KEYS,
} from "../src/lib/cloud/book.ts";
import { FETCHES } from "../src/lib/cloud/engine.ts";
import { type FakeApi, FakeServer } from "./cloud-fake.ts";
import {
	addMark,
	change,
	type Device,
	device,
	SERVER,
	signIn,
	startCase,
	status,
	sync,
} from "./cloud-helpers.ts";

let server: FakeServer;
let tess: Device<FakeApi>;
let dana: Device<FakeApi>;

beforeEach(() => {
	server = new FakeServer();
	tess = device("tess", server.api({ id: "u_tess", name: "Tess Tester" }));
	dana = device("dana", server.api({ id: "u_dana", name: "Dana Developer" }));
});

const book = (d: Device, caseId: string) =>
	d.kv.data.get(`case:${caseId}`) as CaseBook | undefined;
const cursor = (d: Device) => d.kv.data.get(KEYS.cursor);

/** Cases of Tess's at the team, one mark each, in this order; the second one closed. */
async function team(...ids: string[]): Promise<void> {
	await signIn(tess);
	for (const [n, id] of ids.entries()) {
		await startCase(tess, id);
		await addMark(tess, id, "Too pale");
		if (n === 1) await change(tess, id, (c, now) => withClosed(c, true, now));
		await tess.engine.request();
	}
	await sync(tess);
}

/** The API of `d` answers `calls` images and is offline from then on. */
function offlineAfter(d: Device<FakeApi>, calls: number): () => void {
	const own = d.api.getBlob.bind(d.api);
	let n = 0;
	d.api.getBlob = async (team, sha) => {
		if (++n > calls) throw new ApiFailure("offline", "gone");
		return own(team, sha);
	};
	return () => {
		d.api.getBlob = own;
	};
}

describe("the first read of a team's cases", () => {
	test("each case is told as it is stored, open and newest first, with the count; the cursor comes last", async () => {
		await team("c_1", "c_closed", "c_3", "c_4");
		const told: [string, boolean, boolean][] = [];
		dana = device("dana", dana.api, false, {
			onChange: ([id = ""]) =>
				told.push([
					id,
					dana.store.cases.has(id),
					dana.kv.data.has(KEYS.cursor),
				]),
		});
		await signIn(dana);
		expect(told).toEqual([
			["c_4", true, false],
			["c_3", true, false],
			["c_1", true, false],
			["c_closed", true, false],
		]);
		expect(cursor(dana)).toBeNumber();
		// From the choice until it is through, and with a count once there is one.
		expect(dana.statuses[0]).toMatchObject({ state: "syncing", loading: {} });
		const counts = dana.statuses.flatMap((s) =>
			s.loading?.total === undefined ? [] : [s.loading],
		);
		expect(counts[0]).toEqual({ done: 0, total: 4 });
		expect(counts.at(-1)).toEqual({ done: 4, total: 4 });
		expect(status(dana)).toMatchObject({ state: "synced" });
		expect(status(dana)?.loading).toBeUndefined();
	});

	test("one that stops midway: what was stored was told, the rest is said to be missing and comes with the next run", async () => {
		await team("c_1", "c_closed", "c_3", "c_4");
		const online = offlineAfter(dana, 4);
		await signIn(dana);
		const first = [...dana.changed];
		expect(first).toEqual(["c_4", "c_3"]);
		expect([...dana.store.cases.keys()]).toEqual(first);
		expect(cursor(dana)).toBeUndefined();
		expect(status(dana)).toMatchObject({ state: "offline", loading: {} });
		online();
		await dana.engine.request();
		expect(dana.changed).toEqual(["c_4", "c_3", "c_1", "c_closed"]);
		expect(status(dana)?.loading).toBeUndefined();
		expect(posts(dana)).toEqual([]);
	});

	test("images of several cases come at once, never more than the limit over all of them", async () => {
		await team(...Array.from({ length: 12 }, (_, n) => `c_${n}`));
		let flying = 0;
		let most = 0;
		const own = dana.api.getBlob.bind(dana.api);
		dana.api.getBlob = async (team, sha) => {
			most = Math.max(most, ++flying);
			await Bun.sleep(1);
			return own(team, sha).finally(() => flying--);
		};
		await signIn(dana);
		// (Two images a case: one case at a time would never be more than two.)
		expect(most).toBe(FETCHES);
		expect(dana.store.cases.size).toBe(12);
		expect(dana.api.calls.filter((c) => c.startsWith("GET blob"))).toHaveLength(
			24,
		);
	});
});

const posts = (d: Device<FakeApi>) =>
	d.api.calls.filter((c) => c.startsWith("POST ops"));

describe("a team taken up again", () => {
	/** Every operation the device sends. */
	function sent(d: Device<FakeApi>): Op[] {
		const list: Op[] = [];
		const ops = d.api.ops.bind(d.api);
		d.api.ops = async (team, given) => {
			list.push(...given);
			return ops(team, given);
		};
		return list;
	}

	test("the team's whole state settles its cases: none is read a second time by itself", async () => {
		await team("c_1", "c_2", "c_3");
		await tess.engine.signOut();
		tess.api.calls.length = 0;
		await signIn(tess);
		expect(tess.api.calls.filter((c) => /GET (case|blob)/.test(c))).toEqual([]);
		expect(tess.api.calls.filter((c) => c.startsWith("GET changes"))).toEqual([
			"GET changes",
		]);
		for (const id of ["c_1", "c_2", "c_3"])
			expect(book(tess, id)?.reread).toBeUndefined();
	});

	test("what is sent after the first read is no loading any more", async () => {
		await team("c_1", "c_2");
		await tess.engine.signOut();
		for (const id of ["c_1", "c_2"])
			await change(tess, id, (c, now) => withComment(c, "m1", "Offline", now));
		const said: [CloudStatus["state"] | undefined, unknown][] = [];
		const ops = tess.api.ops.bind(tess.api);
		tess.api.ops = async (...given) => {
			said.push([status(tess)?.state, status(tess)?.loading]);
			return ops(...given);
		};
		await signIn(tess);
		expect(said).toEqual([
			["syncing", undefined],
			["syncing", undefined],
		]);
	});

	test("a mark deleted while not syncing is never deleted for the team, also when the read stops before its case, in a worker that starts anew", async () => {
		await team("c_1", "c_2", "c_3");
		for (const id of ["c_2", "c_3"]) await addMark(tess, id, "Second");
		await sync(tess, dana);
		await signIn(dana);
		await tess.engine.signOut();
		for (const id of ["c_2", "c_3"])
			await change(tess, id, (c, now) => withoutMark(c, "m1", now));
		await change(tess, "c_2", (c, now) =>
			withComment(c, "m2", "Edited meanwhile", now),
		);
		await change(dana, "c_3", (c, now) => withComment(c, "m2", "Newer", now));
		// Closed, so the last to be read; its new mark's image does not come.
		await addMark(dana, "c_2", "Dana's");
		await dana.engine.request();
		const ops = sent(tess);
		const crop = server.marksOf("c_2").at(-1)?.crop.sha256;
		const own = tess.api.getBlob.bind(tess.api);
		tess.api.getBlob = async (team, sha) => {
			if (sha === crop) throw new ApiFailure("offline", "gone");
			return own(team, sha);
		};
		await signIn(tess);
		expect(status(tess)?.state).toBe("offline");
		// c_3 was settled, c_2 still waits for its read, and nothing went.
		expect(book(tess, "c_3")?.reread).toBeUndefined();
		expect(book(tess, "c_2")?.reread?.why).toBe("resumed");
		expect(ops).toEqual([]);
		tess.api.getBlob = own;
		const again = device("tess", tess.api);
		for (const [key, value] of tess.kv.data) again.kv.data.set(key, value);
		for (const [key, value] of tess.store.cases)
			again.store.cases.set(key, value);
		for (const [key, value] of tess.store.images)
			again.store.images.set(key, value);
		await again.engine.request();
		await sync(again, dana);
		expect(ops.map((op) => op.type)).toEqual(["mark.patch"]);
		for (const d of [again, dana])
			for (const [id, marks] of [
				["c_2", ["Too pale", "Edited meanwhile", "Dana's"]],
				["c_3", ["Too pale", "Newer"]],
			] as const)
				expect(
					(await d.store.getCase(id))?.marks.map((a) => a.comment),
				).toEqual([...marks]);
	});
});

describe("what a run asks first", () => {
	const LATER = 11 * 60_000;
	const wait = (d: Device) => {
		d.clock.now = new Date(d.clock.now.getTime() + LATER);
	};

	test("with nothing to send, the team's changes; the account, the members and the API document after them", async () => {
		await team("c_1");
		wait(tess);
		tess.api.calls.length = 0;
		await tess.engine.request();
		expect(tess.api.calls[0]).toStartWith("GET changes");
		expect(tess.api.calls.slice(1).sort()).toEqual([
			"GET me",
			"GET members",
			"GET openapi",
		]);
	});

	test("with a change to send, the role as it is now: one taken back meanwhile sends nothing", async () => {
		await team("c_1");
		await change(tess, "c_1", (c, now) => withComment(c, "m1", "Mine", now));
		tess.api.permissions = tess.api.permissions.filter(
			(p) => p !== "mark:update",
		);
		wait(tess);
		tess.api.calls.length = 0;
		await tess.engine.request();
		expect(tess.api.calls[0]).toBe("GET me");
		expect(posts(tess)).toEqual([]);
	});

	test("a change made during that first fetch goes by the role read after it", async () => {
		await team("c_1");
		wait(tess);
		tess.api.calls.length = 0;
		const own = tess.api.changes.bind(tess.api);
		tess.api.changes = async (...args) => {
			tess.api.changes = own;
			const came = await own(...args);
			await change(tess, "c_1", (c, now) => withComment(c, "m1", "Mine", now));
			return came;
		};
		await tess.engine.request();
		const at = (what: string) =>
			tess.api.calls.findIndex((c) => c.startsWith(what));
		expect(at("GET changes")).toBe(0);
		expect(at("GET me")).toBeGreaterThan(0);
		expect(at("POST ops")).toBeGreaterThan(at("GET me"));
		expect(server.marksOf("c_1")[0]?.comment).toBe("Mine");
	});

	test("no longer in the team: the server's no is followed by the teams, and the sync stops", async () => {
		await team("c_1");
		wait(tess);
		tess.api.changes = async () => {
			throw new ApiFailure("refused", "No such team.", 404, "not_found");
		};
		const me = tess.api.me.bind(tess.api);
		tess.api.me = async () => ({ ...(await me()), teams: [] });
		await tess.engine.request();
		expect(status(tess)?.text).toContain("You are no longer a member of");
		expect(tess.store.cases.size).toBe(1);
		expect(book(tess, "c_1")?.mode).toBe("local");
	});
});

describe("choosing another team", () => {
	test("says its own state from the first moment, and does not wait for the first read of the team before", async () => {
		await team("c_1", "c_closed", "c_3");
		const me: Me = await dana.api.me();
		const [one] = me.teams ?? [];
		if (one === undefined) throw new Error("no team");
		const both = { ...me, teams: [one, { ...one, id: "team_2", name: "Two" }] };
		const seen: { teamId: string | undefined; status: CloudStatus }[] = [];
		const set = dana.kv.set.bind(dana.kv);
		dana.kv.set = async (entries) => {
			await set(entries);
			const account = dana.kv.data.get(KEYS.account) as Account | undefined;
			const now = status(dana);
			if (now !== undefined)
				seen.push({ teamId: account?.teamId, status: now });
		};
		await dana.engine.signedIn(SERVER, both);
		await dana.engine.chooseTeam(one.id);
		expect(status(dana)?.state).toBe("synced");
		// Now the second team, and back while its first read is at its first case.
		seen.length = 0;
		await dana.engine.chooseTeam("team_2");
		const [first] = seen.filter((s) => s.teamId === "team_2");
		expect(first?.status).toMatchObject({ state: "syncing", problems: [] });
		expect(first?.status.lastSyncedAt).toBeUndefined();
		for (const id of ["c_1", "c_closed", "c_3"])
			await dana.store.deleteCase(id);
		const third = device("third", dana.api);
		let chosen: Promise<void> | undefined;
		const own = third.api.getBlob.bind(third.api);
		third.api.getBlob = async (team, sha) => {
			chosen ??= third.engine.chooseTeam("team_2");
			return own(team, sha);
		};
		await third.engine.signedIn(SERVER, both);
		third.api.changes = async (team, since) => {
			if (team === "team_2")
				return { cursor: 0, more: false, reset: false } as never;
			return server.changes(since);
		};
		await third.engine.chooseTeam(one.id);
		await chosen;
		// The first case was under way; the others were not waited for.
		expect(third.store.cases.size).toBeLessThan(3);
		expect((third.kv.data.get(KEYS.account) as Account).teamId).toBe("team_2");
		expect(status(third)).toMatchObject({ state: "synced", problems: [] });
	});
});
