/**
 * Sets the privacy policy of the add-on's listing on addons.mozilla.org (AMO)
 * to `PRIVACY.md`, in the form AMO's field takes, and checks what AMO then
 * keeps and shows (DEC-095):
 *
 *   bun scripts/amo-privacy.ts          prints the text it would send; calls nothing
 *   bun scripts/amo-privacy.ts --send   sends it (AMO_JWT_ISSUER, AMO_JWT_SECRET)
 *
 * `.github/workflows/amo-privacy.yml` runs it, in the environment that holds
 * the two secrets.
 *
 * AMO's field (addons-server, `PurifiedMarkdownField`, 150,000 characters at
 * most) escapes raw HTML, renders Markdown, and keeps only a, abbr, acronym,
 * b, blockquote, code, em, i, li, ol, strong and ul: any other element is
 * dropped with its text, a heading too. The add-on's page then shows every
 * newline as a line break (addons-frontend's `nl2br`). So the policy goes in
 * with:
 *
 * - its first-level heading left out (the page has its own title, "Privacy
 *   policy for Sitegloss"); a later heading becomes a bold line;
 * - each paragraph and each list item on one line, as the file's hard-wrapped
 *   lines would break in mid-sentence;
 * - `<https://…>` as `[https://…](https://…)`: `<` is escaped before the
 *   Markdown is rendered, so an autolink would show its angle brackets.
 *
 * Anything else AMO would not show as written (an image, a table, a code
 * block, raw HTML) stops it.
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

const LIST_ITEM = /^(?:[-*+]|\d+[.)])\s+/;
const HEADING = /^(#{1,6})\s+(.*?)(?:\s+#+)?$/;

/** `PRIVACY.md` as AMO's field takes it (see above). */
export function amoText(markdown: string): string {
	const source = markdown
		.replace(/\r\n?/g, "\n")
		.replace(/<(https?:\/\/[^\s<>]+)>/g, "[$1]($1)");
	const unsupported: [RegExp, string][] = [
		[/^\s*(?:```|~~~)/m, "a code block"],
		[/^\s*\|/m, "a table"],
		[/!\[/, "an image"],
		[/<[A-Za-z/!?]/, "raw HTML or an autolink other than <https://…>"],
	];
	for (const [pattern, what] of unsupported)
		if (pattern.test(source))
			throw new Error(`PRIVACY.md has ${what}, which AMO does not show`);

	const out: string[] = [];
	let joinable = false;
	for (const line of source.split("\n")) {
		const text = line.trim();
		const heading = HEADING.exec(text);
		if (text === "") {
			if (out.length > 0 && out.at(-1) !== "") out.push("");
			joinable = false;
		} else if (heading) {
			if (heading[1] === "#" && out.length === 0) continue;
			if (out.length > 0 && out.at(-1) !== "") out.push("");
			out.push(`**${heading[2]}**`, "");
			joinable = false;
		} else if (LIST_ITEM.test(text)) {
			// Indented, it is a nested list's item: it keeps its indent.
			out.push(line.trimEnd());
			joinable = true;
		} else if (joinable) {
			out[out.length - 1] += ` ${text}`;
		} else {
			out.push(text);
			joinable = true;
		}
	}
	const result = out.join("\n").trim();
	if (result.length > MAX_LENGTH)
		throw new Error(
			`the policy has ${result.length} characters; AMO takes ${MAX_LENGTH}`,
		);
	return result;
}

/** The words a text says, without Markdown's marks or HTML's tags, and without whitespace. */
export function wordsOf(text: string, from: "markdown" | "html"): string {
	const plain =
		from === "markdown"
			? text
					.replace(/\[([^\]]*)\]\([^)\s]*\)/g, "$1")
					.replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, "")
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
 * A token for one request (AMO: HS256 with the secret, `iss` the issuer, a
 * unique `jti`, `exp` at most 5 minutes after `iat`). `iat` is 30 s back, as
 * a runner clock ahead of AMO's would make it "in the future"; the same
 * claims as release-workflows' firefox-extension-publish.yml, which AMO takes.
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
 * One request, with a fresh token when `credentials` are given. Asked again
 * after no answer, 429 or 5xx (4 times in all, 10 s apart); the PATCH too, as
 * sending the same text twice is the same edit. The token is in no log line,
 * file, environment variable or command line, and is cut out of an answer
 * shown.
 */
async function request(
	method: "GET" | "PATCH",
	url: string,
	credentials?: { issuer: string; secret: string },
	body?: unknown,
): Promise<Answer> {
	let last: Answer = { status: 0, text: "" };
	for (let attempt = 1; attempt <= 4; attempt++) {
		const token = credentials && jwt(credentials.issuer, credentials.secret);
		const headers: Record<string, string> = { Accept: "application/json" };
		if (token) headers["Authorization"] = `JWT ${token}`;
		if (body !== undefined) headers["Content-Type"] = "application/json";
		try {
			const response = await fetch(url, {
				method,
				headers,
				body: body === undefined ? null : JSON.stringify(body),
				signal: AbortSignal.timeout(60_000),
			});
			const text = await response.text();
			last = {
				status: response.status,
				text: token ? text.replaceAll(token, "[token]") : text,
			};
		} catch (error) {
			last = { status: 0, text: String(error) };
		}
		if (last.status !== 0 && last.status !== 429 && last.status < 500)
			return last;
		if (attempt < 4) {
			console.log(
				`${method} answered ${last.status || "nothing"}; asking again`,
			);
			await Bun.sleep(10_000);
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

/** The policy in an answer of `eula_policy/`: one locale's (`lang`), or the field flat. */
function policyOf(answer: Answer): string | null {
	const field = JSON.parse(answer.text).privacy_policy;
	if (field === null || typeof field === "string") return field;
	return field?.[LOCALE] ?? null;
}

async function showDiff(
	label: string,
	sent: string,
	got: string,
): Promise<void> {
	const dir = mkdtempSync(join(tmpdir(), "amo-privacy-"));
	writeFileSync(join(dir, "sent"), `${sent}\n`);
	writeFileSync(join(dir, "got"), `${got}\n`);
	console.log(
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
	console.log("AMO took the edit (HTTP 200)");

	// As stored: the source, which only an author may read.
	const stored = await request(
		"GET",
		`${ENDPOINT}?show_source=true&lang=${LOCALE}`,
		credentials,
	);
	if (stored.status !== 200)
		throw new Error(
			`reading the stored policy answered HTTP ${stored.status}: ${reason(stored)}`,
		);
	const source = policyOf(stored) ?? "";
	if (source !== text) {
		await showDiff("stored on AMO", text, source);
		throw new Error(
			"AMO stored another text than the one sent (the diff above)",
		);
	}
	console.log("stored: the text sent, character for character");

	// As anyone sees it: the public endpoint, which the CDN keeps 6 minutes;
	// a query of its own skips that, and it is asked again until then.
	const expected = wordsOf(text, "markdown");
	let shown = "";
	const deadline = Date.now() + 7 * 60_000;
	for (;;) {
		const answer = await request(
			"GET",
			`${ENDPOINT}?lang=${LOCALE}&fresh=${Date.now()}`,
		);
		if (answer.status === 200) {
			shown = wordsOf(policyOf(answer) ?? "", "html");
			if (sameWords(shown, expected)) break;
		} else {
			console.log(
				`the public endpoint answered HTTP ${answer.status}: ${reason(answer)}`,
			);
		}
		if (Date.now() > deadline) {
			await showDiff("shown on AMO", sentences(expected), sentences(shown));
			throw new Error(
				"the public endpoint does not show the words sent (the diff above, one sentence a line)",
			);
		}
		await Bun.sleep(20_000);
	}
	console.log("public: the words sent");
	summary(
		"Set on addons.mozilla.org; stored as sent, and the public endpoint shows the same words: https://addons.mozilla.org/firefox/addon/sitegloss/privacy/",
	);
}

async function main(args: string[]): Promise<void> {
	const sending = args.includes("--send");
	const text = amoText(
		await Bun.file(join(import.meta.dir, "../PRIVACY.md")).text(),
	);
	const ref = process.env["GITHUB_REF"];
	if (ref && ref !== "refs/heads/main")
		console.log(`::warning::PRIVACY.md of ${ref}, not of main`);
	console.log(
		`${sending ? "Sending" : "Would send"} as the privacy policy (${LOCALE}) of ${ADDON}, ${text.length} characters:\n`,
	);
	console.log(`${text}\n`);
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
