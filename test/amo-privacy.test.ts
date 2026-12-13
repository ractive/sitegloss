import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { amoText, jwt, sameWords, wordsOf } from "../scripts/amo-privacy.ts";

describe("the privacy policy as addons.mozilla.org's field takes it", () => {
	const markdown = [
		"# Policy",
		"",
		"Sitegloss keeps your cases in your",
		"browser. Contact: <https://ractive.ch>.",
		"",
		"- **Export:** zip files where",
		"  you choose, `tab_mcp` and [its policy](https://example.org/p_1/).",
		'- **A team:** sync ("Marked on")',
		"",
	].join("\n");

	test("one line a paragraph and a list item, no title, links AMO shows as links; its rendering says the same words", () => {
		const text = amoText(markdown);
		expect(text).toBe(
			[
				"Sitegloss keeps your cases in your browser. Contact: [https://ractive.ch](https://ractive.ch).",
				"",
				"- **Export:** zip files where you choose, `tab_mcp` and [its policy](https://example.org/p_1/).",
				'- **A team:** sync ("Marked on")',
			].join("\n"),
		);
		// addons-server's PurifiedMarkdownTranslation (Markdown 3.11.3, justhtml
		// 3.16.0) on that text, links not yet sent through its bounce URL.
		const rendered = [
			'Sitegloss keeps your cases in your browser. Contact: <a href="https://ractive.ch" rel="nofollow">https://ractive.ch</a>.',
			'<ul><li><strong>Export:</strong> zip files where you choose, <code>tab_mcp</code> and <a href="https://example.org/p_1/" rel="nofollow">its policy</a>.</li><li><strong>A team:</strong> sync ("Marked on")</li></ul>',
		].join("\n");
		const sent = wordsOf(text, "markdown");
		expect(sameWords(wordsOf(rendered, "html"), sent)).toBe(true);
		expect(sameWords(wordsOf(rendered.replace(" zip", ""), "html"), sent)).toBe(
			false,
		);
	});

	test("what it cannot carry as written stops it, naming the line", () => {
		expect(() => amoText("# Policy\n\nText with *emphasis*.")).toThrow(
			"line 3: emphasis",
		);
		expect(() => amoText("A sentence that wraps\n- with a dash.")).toThrow(
			"line 2: a line inside a paragraph that starts like a list item",
		);
		expect(() => amoText("- one\n  - nested")).toThrow("line 2: a nested list");
	});

	test("today's PRIVACY.md goes in", async () => {
		const text = amoText(
			await Bun.file(join(import.meta.dir, "../PRIVACY.md")).text(),
		);
		expect(text).not.toContain("<");
	});
});

test("the token for addons.mozilla.org: HS256 with the secret, the issuer, a unique jti, 5 minutes from 30 s back", async () => {
	const decode = (part: string) =>
		JSON.parse(Buffer.from(part, "base64url").toString());
	const now = Date.UTC(2026, 11, 13, 12);
	const token = jwt("user:12345:67", "dummy-secret", now);
	const [header = "", claims = "", signature = ""] = token.split(".");
	const key = await crypto.subtle.importKey(
		"raw",
		new TextEncoder().encode("dummy-secret"),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["verify"],
	);
	expect(
		await crypto.subtle.verify(
			"HMAC",
			key,
			Buffer.from(signature, "base64url"),
			new TextEncoder().encode(`${header}.${claims}`),
		),
	).toBe(true);
	expect(decode(header)).toEqual({ alg: "HS256", typ: "JWT" });
	const iat = now / 1000 - 30;
	const { jti, ...rest } = decode(claims);
	expect(rest).toEqual({ iss: "user:12345:67", iat, exp: iat + 300 });
	expect(jti).toMatch(/^[0-9a-f]{32}$/);
	const again = jwt("user:12345:67", "dummy-secret", now).split(".")[1] ?? "";
	expect(decode(again).jti).not.toBe(jti);
});
