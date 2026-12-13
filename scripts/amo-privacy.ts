/**
 * Sets the privacy policy of the add-on's listing on addons.mozilla.org (AMO)
 * to `PRIVACY.md`, in the form AMO's field takes, and checks what AMO then
 * keeps and shows (DEC-095):
 *
 *   bun scripts/amo-privacy.ts          prints the text it would send; calls nothing
 *   bun scripts/amo-privacy.ts --send   sends it (AMO_JWT_ISSUER, AMO_JWT_SECRET);
 *                                       only in a workflow run from main
 *
 * `.github/workflows/amo-privacy.yml` runs it: the rehearsal without the
 * secrets, the send in the environment that holds them.
 *
 * AMO's field (addons-server, `PurifiedMarkdownField`, 150,000 characters at
 * most) escapes raw HTML, renders Markdown, and keeps only a, abbr, acronym,
 * b, blockquote, code, em, i, li, ol, strong and ul: any other element is
 * dropped with its text, a heading too. The add-on's page then shows every
 * newline as a line break (addons-frontend's `nl2br`). So the policy goes in
 * with:
 *
 * - its first-level heading left out (the page has its own title, "Privacy
 *   policy for Sitegloss");
 * - each paragraph and each list item on one line, as the file's hard-wrapped
 *   lines would break in mid-sentence;
 * - `<https://…>` as `[https://…](https://…)`: `<` is escaped before the
 *   Markdown is rendered, so an autolink would show its angle brackets.
 *
 * It carries only what `PRIVACY.md` uses: paragraphs, one tight list of `- `
 * items, **bold**, `code`, http(s) links. Anything else stops it before
 * anything is sent, with the line and what was found there.
 */

import { createHmac, randomBytes } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const ADDON = "sitegloss@ractive.ch";
/** The listing's default locale, the only one it has. */
export const LOCALE = "en-US";
/** addons-server's `max_length` of `privacy_policy`. */
export const MAX_LENGTH = 150_000;
const ENDPOINT = `https://addons.mozilla.org/api/v5/addons/addon/${encodeURIComponent(ADDON)}/eula_policy/`;

/** What a line may not be (or hold, an image): each would change on its way to AMO. */
const BLOCKS: [RegExp, string][] = [
	[/!\[/, "an image"],
	[/^#{1,6}(\s|$)/, "a heading after the title (AMO drops it with its text)"],
	[/^\s*>/, "a blockquote"],
	[/^\s*([-*_=])(\s*\1){2,}\s*$/, "a rule or a heading's underline"],
	[/^\s*\|/, "a table"],
	[/^\s*(```|~~~)/, "a code block"],
	[/^\s+([-*+]|\d+[.)])\s/, "a nested list"],
	[/^([*+]|\d+[.)])\s/, "a line Markdown reads as a list item other than `- `"],
];

/** What a line may not hold; checked without its code spans, links and `**`. */
const INLINE: [RegExp, string][] = [
	[/\]\(/, "a link that is not http(s)"],
	[/<[A-Za-z/!?]/, "raw HTML or an autolink that is not <https://…>"],
	[/[*_]/, "emphasis with * or _ (or a lone * or _)"],
	[/\\/, "a backslash escape"],
	[/&#?\w+;/, "an HTML entity"],
];

/** `PRIVACY.md` as AMO's field takes it (see above). */
export function amoText(markdown: string): string {
	const out: string[] = [];
	// What the last line was: nothing yet, blank, a paragraph's or a list item's.
	let last: "start" | "blank" | "paragraph" | "item" = "start";
	let inList = false;
	markdown.split(/\r\n?|\n/).forEach((raw, index) => {
		const fail = (what: string): never => {
			throw new Error(
				`PRIVACY.md line ${index + 1}: ${what}, which this script does not carry to AMO as written: ${raw.trim()}`,
			);
		};
		const line = raw.trimEnd().replace(/<(https?:\/\/[^\s<>]+)>/g, "[$1]($1)");
		if (line === "") {
			if (last !== "start") last = "blank";
			return;
		}
		if (last === "start" && /^# \S/.test(line)) return;
		for (const [pattern, what] of BLOCKS) if (pattern.test(line)) fail(what);
		const inline = line
			.replace(/`[^`]*`/g, "")
			.replace(/\[[^\]]*\]\(https?:\/\/[^)\s]*\)/g, "")
			.replace(/\*\*[^*]+\*\*/g, "")
			.replace(/^- /, "");
		for (const [pattern, what] of INLINE) if (pattern.test(inline)) fail(what);

		if (line.startsWith("- ")) {
			if (last === "paragraph")
				fail("a line inside a paragraph that starts like a list item");
			if (last === "blank" && inList) fail("a blank line inside a list");
			if (out.length > 0 && last === "blank") out.push("");
			out.push(line);
			last = "item";
			inList = true;
		} else if (/^\s/.test(line) && last !== "paragraph" && last !== "item") {
			fail("an indented line after a blank line");
		} else if (last === "paragraph" || last === "item") {
			out[out.length - 1] += ` ${line.trim()}`;
		} else {
			if (out.length > 0) out.push("");
			out.push(line);
			last = "paragraph";
			inList = false;
		}
	});
	const result = out.join("\n");
	if (result.length > MAX_LENGTH)
		throw new Error(
			`the policy has ${result.length} characters; AMO takes ${MAX_LENGTH}`,
		);
	return result;
}

/** The words a text says, without Markdown's marks or HTML's tags. */
export function wordsOf(text: string, from: "markdown" | "html"): string {
	const plain =
		from === "markdown"
			? text
					.replace(/\[([^\]]*)\]\([^)\s]*\)/g, "$1")
					.replace(/^- /gm, "")
					.replaceAll("**", "")
					.replaceAll("`", "")
			: decodeEntities(text.replace(/<[^>]*>/g, " "));
	return plain.replace(/\s+/g, " ").trim();
}

function decodeEntities(html: string): string {
	const named: Record<string, string> = {
		amp: "&",
		lt: "<",
		gt: ">",
		quot: '"',
		apos: "'",
		nbsp: " ",
	};
	return html.replace(
		/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi,
		(entity, name: string) => {
			if (name[0] !== "#") return named[name.toLowerCase()] ?? entity;
			const hex = name[1] === "x" || name[1] === "X";
			return String.fromCodePoint(
				Number.parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10),
			);
		},
	);
}

/** The same words, whatever the whitespace between them (a tag may stand between two). */
export function sameWords(a: string, b: string): boolean {
	return a.replace(/\s/g, "") === b.replace(/\s/g, "");
}

/**
 * A token for one request, as AMO's documentation describes it: HS256 with
 * the secret, `iss` the issuer, a unique `jti`, `exp` at most 5 minutes after
 * `iat`. `iat` is 30 s back, as a runner clock ahead of AMO's would make it
 * "in the future" (the same claims release-workflows'
 * firefox-extension-publish.yml sends).
 */
export function jwt(issuer: string, secret: string, now = Date.now()): string {
	const part = (value: object) =>
		Buffer.from(JSON.stringify(value)).toString("base64url");
	const iat = Math.floor(now / 1000) - 30;
	const claims = {
		iss: issuer,
		jti: randomBytes(16).toString("hex"),
		iat,
		exp: iat + 300,
	};
	const input = `${part({ alg: "HS256", typ: "JWT" })}.${part(claims)}`;
	return `${input}.${createHmac("sha256", secret).update(input).digest("base64url")}`;
}

interface Answer {
	status: number;
	text: string;
}

/**
 * One request with a fresh token. Asked again after no answer, 429 or 5xx (3
 * times in all, 5 s apart, 20 s each: 70 s at most); the PATCH too, as
 * sending the same text twice is the same edit. The token is in no log line,
 * file, environment variable or command line, and is cut out of an answer
 * shown.
 */
async function request(
	method: "GET" | "PATCH",
	url: string,
	credentials: { issuer: string; secret: string },
	body?: unknown,
): Promise<Answer> {
	let last: Answer = { status: 0, text: "" };
	for (let attempt = 1; attempt <= 3; attempt++) {
		const token = jwt(credentials.issuer, credentials.secret);
		const headers: Record<string, string> = {
			Accept: "application/json",
			Authorization: `JWT ${token}`,
		};
		if (body !== undefined) headers["Content-Type"] = "application/json";
		try {
			const response = await fetch(url, {
				method,
				headers,
				body: body === undefined ? null : JSON.stringify(body),
				signal: AbortSignal.timeout(20_000),
			});
			last = {
				status: response.status,
				text: (await response.text()).replaceAll(token, "[token]"),
			};
		} catch (error) {
			last = { status: 0, text: String(error) };
		}
		if (last.status !== 0 && last.status !== 429 && last.status < 500)
			return last;
		if (attempt < 3) {
			console.log(
				`${method} answered ${last.status || "nothing"}; asking again`,
			);
			await Bun.sleep(5_000);
		}
	}
	return last;
}

/** AMO's reason for an error: its detail, or the start of the answer. */
function reason(answer: Answer): string {
	try {
		const json = JSON.parse(answer.text);
		if (json && typeof json === "object" && "detail" in json)
			return String(json.detail);
	} catch {}
	return answer.text.slice(0, 500) || "no answer";
}

/** The policy in an answer of `eula_policy/?lang=…`, or null. */
function policyOf(answer: Answer): string | null {
	const field = JSON.parse(answer.text).privacy_policy;
	if (field === null || typeof field === "string") return field;
	return field?.[LOCALE] ?? null;
}

/**
 * Prints the policy's text, or a diff of it, so that no line of it is read as
 * a workflow command (`::stop-commands::` with a token of its own).
 */
function printVerbatim(text: string): void {
	const end = randomBytes(16).toString("hex");
	console.log(`::stop-commands::${end}\n${text}\n::${end}::`);
}

async function showDiff(
	label: string,
	sent: string,
	got: string,
): Promise<void> {
	const dir = mkdtempSync(join(tmpdir(), "amo-privacy-"));
	writeFileSync(join(dir, "sent"), `${sent}\n`);
	writeFileSync(join(dir, "got"), `${got}\n`);
	printVerbatim(
		await Bun.$`diff -u --label sent --label ${label} ${join(dir, "sent")} ${join(dir, "got")}`
			.nothrow()
			.text(),
	);
}

/** One sentence a line, for a diff of words. */
const sentences = (words: string) => words.replace(/([.:;]) /g, "$1\n");

function summary(line: string): void {
	const file = process.env["GITHUB_STEP_SUMMARY"];
	if (file) writeFileSync(file, `${line}\n`, { flag: "a" });
}

/**
 * Reads the policy back until it is what `matches` wants (3 reads, 5 s
 * apart: a read just after the edit may come from a replica that has not
 * caught up yet). The last read; an HTTP error throws.
 */
async function readBack(
	url: string,
	credentials: { issuer: string; secret: string },
	matches: (policy: string) => boolean,
): Promise<string> {
	let policy = "";
	for (let read = 1; read <= 3; read++) {
		const answer = await request("GET", url, credentials);
		if (answer.status !== 200)
			throw new Error(
				`reading the policy back answered HTTP ${answer.status}: ${reason(answer)}`,
			);
		policy = policyOf(answer) ?? "";
		if (matches(policy)) return policy;
		if (read < 3) await Bun.sleep(5_000);
	}
	return policy;
}

/**
 * Sends the text, then reads it back twice, each as an author (never from a
 * cache): as stored (the source) it must be the text sent, character for
 * character; as rendered (what the public endpoint and the listing show) it
 * must say the same words. Under 9 minutes in the worst case (each request
 * 70 s, each read-back 220 s); the job has 15.
 */
async function send(text: string): Promise<void> {
	const issuer = process.env["AMO_JWT_ISSUER"] ?? "";
	const secret = process.env["AMO_JWT_SECRET"] ?? "";
	for (const [name, value] of [
		["AMO_JWT_ISSUER", issuer],
		["AMO_JWT_SECRET", secret],
	])
		if (value === "")
			throw new Error(`${name} is not set (an environment secret)`);
	const credentials = { issuer, secret };

	const edit = await request("PATCH", ENDPOINT, credentials, {
		privacy_policy: { [LOCALE]: text },
	});
	if (edit.status !== 200)
		throw new Error(
			`the edit answered HTTP ${edit.status}: ${reason(edit)} (the key's account must be an author of ${ADDON})`,
		);
	console.log("AMO took the edit (HTTP 200); it is live");

	const source = await readBack(
		`${ENDPOINT}?show_source=true&lang=${LOCALE}`,
		credentials,
		(policy) => policy === text,
	);
	if (source !== text) {
		await showDiff("stored on AMO", text, source);
		throw new Error(
			"AMO stored another text than the one sent (the diff above); the stored one is live",
		);
	}
	console.log("stored: the text sent, character for character");

	const expected = wordsOf(text, "markdown");
	const rendered = await readBack(
		`${ENDPOINT}?lang=${LOCALE}`,
		credentials,
		(policy) => sameWords(wordsOf(policy, "html"), expected),
	);
	if (!sameWords(wordsOf(rendered, "html"), expected)) {
		await showDiff(
			"shown on AMO",
			sentences(expected),
			sentences(wordsOf(rendered, "html")),
		);
		throw new Error(
			"AMO's rendering does not say the words sent (the diff above, one sentence a line); it is live",
		);
	}
	console.log("rendered: the words sent");
	summary(
		"Set on addons.mozilla.org; stored as sent, and rendered with the same words: https://addons.mozilla.org/firefox/addon/sitegloss/privacy/",
	);
}

async function main(args: string[]): Promise<void> {
	const sending = args.includes("--send");
	const ref = process.env["GITHUB_REF"] ?? "";
	// The environment's secrets admit any ref today (DEC-095): this script
	// sends only what main has.
	if (sending && ref !== "refs/heads/main")
		throw new Error(
			`a real send runs only in a workflow run from main, not from ${ref || "outside a workflow"}`,
		);
	const text = amoText(
		await Bun.file(join(import.meta.dir, "../PRIVACY.md")).text(),
	);
	console.log(
		`${sending ? "Sending" : "Would send"} as the privacy policy (${LOCALE}) of ${ADDON}, ${text.length} characters, from ${ref || "the working tree"}:`,
	);
	printVerbatim(text);
	summary(
		`${sending ? "Sent" : "Would send (dry run)"} as the privacy policy of ${ADDON}, ${text.length} characters:\n\n\`\`\`markdown\n${text}\n\`\`\`\n`,
	);
	if (sending) await send(text);
}

if (import.meta.main) {
	try {
		await main(process.argv.slice(2));
	} catch (error) {
		console.log(
			`::error::${error instanceof Error ? error.message : String(error)}`,
		);
		process.exit(1);
	}
}
