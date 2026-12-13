import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
	amoText,
	jwt,
	MAX_LENGTH,
	sameWords,
	wordsOf,
} from "../scripts/amo-privacy.ts";

describe("the privacy policy as addons.mozilla.org's field takes it", () => {
	const markdown = [
		"# Policy",
		"",
		"Sitegloss keeps your cases in your",
		"browser. Contact: <https://ractive.ch>.",
		"",
		"## Your controls",
		"",
		"- **Export:** zip files where",
		"  you choose, `tab-mcp` and [its policy](https://example.org/p/).",
		'- **A team:** sync ("Marked on")',
		"",
	].join("\n");

	test("one line a paragraph and a list item, no title, links AMO shows as links", () => {
		expect(amoText(markdown)).toBe(
			[
				"Sitegloss keeps your cases in your browser. Contact: [https://ractive.ch](https://ractive.ch).",
				"",
				"**Your controls**",
				"",
				"- **Export:** zip files where you choose, `tab-mcp` and [its policy](https://example.org/p/).",
				'- **A team:** sync ("Marked on")',
			].join("\n"),
		);
	});

	test("what AMO renders of it says the same words; a lost word is found", () => {
		// addons-server's PurifiedMarkdownTranslation (Markdown 3.11.3, justhtml
		// 3.16.0) on the text above, links not yet sent through its bounce URL.
		const rendered = [
			'Sitegloss keeps your cases in your browser. Contact: <a href="https://ractive.ch" rel="nofollow">https://ractive.ch</a>.',
			"",
			"<strong>Your controls</strong>",
			'<ul><li><strong>Export:</strong> zip files where you choose, <code>tab-mcp</code> and <a href="https://example.org/p/" rel="nofollow">its policy</a>.</li><li><strong>A team:</strong> sync ("Marked on")</li></ul>',
		].join("\n");
		const sent = wordsOf(amoText(markdown), "markdown");
		expect(sameWords(wordsOf(rendered, "html"), sent)).toBe(true);
		expect(sameWords(wordsOf(rendered.replace(" zip", ""), "html"), sent)).toBe(
			false,
		);
	});

	test("what AMO would not show as written stops it", () => {
		for (const bad of [
			"![logo](logo.png)",
			"| a | b |",
			"```\ncode\n```",
			"<b>bold</b>",
			"<james@ractive.ch>",
			"x".repeat(MAX_LENGTH + 1),
		])
			expect(() => amoText(bad)).toThrow();
	});

	test("today's PRIVACY.md goes in", async () => {
		const text = amoText(
			await Bun.file(join(import.meta.dir, "../PRIVACY.md")).text(),
		);
		expect(text.startsWith("Sitegloss is a browser extension")).toBe(true);
		expect(text).not.toContain("<");
	});
});

describe("the token for addons.mozilla.org", () => {
	const decode = (part: string) =>
		JSON.parse(Buffer.from(part, "base64url").toString());

	test("HS256 with the secret, the issuer, a unique jti, 5 minutes from 30 s back", async () => {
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
		const signed = new TextEncoder().encode(`${header}.${claims}`);
		const verify = (secretKey: CryptoKey) =>
			crypto.subtle.verify(
				"HMAC",
				secretKey,
				Buffer.from(signature, "base64url"),
				signed,
			);
		expect(await verify(key)).toBe(true);
		const other = await crypto.subtle.importKey(
			"raw",
			new TextEncoder().encode("another-secret"),
			{ name: "HMAC", hash: "SHA-256" },
			false,
			["verify"],
		);
		expect(await verify(other)).toBe(false);

		expect(decode(header)).toEqual({ alg: "HS256", typ: "JWT" });
		const iat = now / 1000 - 30;
		const { jti, ...rest } = decode(claims);
		expect(rest).toEqual({ iss: "user:12345:67", iat, exp: iat + 300 });
		expect(jti).toMatch(/^[0-9a-f]{32}$/);
		expect(
			decode(jwt("user:12345:67", "dummy-secret", now).split(".")[1] ?? "").jti,
		).not.toBe(jti);
	});
});
