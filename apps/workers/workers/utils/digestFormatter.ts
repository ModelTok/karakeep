import { DigestLabels, EN_LABELS } from "./digestLabels";

export interface DigestRow {
  title: string | null;
  url: string;
  summary: string | null;
  tags: string[];
}

export interface DigestItem {
  // 1-based id the model cites as [#id]
  id: number;
  title: string;
  url: string;
  domain: string;
  summary: string | null;
  tags: string[];
}

const SUMMARY_CHARS_FOR_PROMPT = 280;
const SUMMARY_CHARS_FALLBACK = 160;
const FALLBACK_HIGHLIGHTS = 8;
const ALSO_SAVED_LIMIT = 25;
// Below this a "briefing" has nothing to synthesise; a plain list serves better
// and saves a model call.
const MIN_ITEMS_FOR_BRIEFING = 4;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_WINDOW_MS = 7 * DAY_MS;

export function shouldWriteBriefing(itemCount: number): boolean {
  return itemCount >= MIN_ITEMS_FOR_BRIEFING;
}

// How a stored note reads when the page behind it never loaded: the summariser
// described the error page instead. About one note in six looks like this
// (mostly sites that block the crawler), and the briefing model would
// otherwise build themes from such an item's title alone.
const FAILED_CRAWL_PATTERNS = [
  // "is / appears to be an error page", not an article that merely mentions one
  /\b(?:is|are|was|appears? to be|seems? to be)\s+(?:an?\s+)?(?:(?:technical|generic|standard|server|http|browser|blank|general)\s+)?(?:error (?:page|message)|broken (?:web)?page)\b|\btemporarily unavailable\b/i,
  /\bexperienc\w* technical\b/i,
  /\b(?:cannot|can['’]t|could not|couldn['’]t|unable to|fail(?:s|ed|ing)? to)\s+(?:be\s+)?(?:load(?:ed)?|accessed|display(?:ed)?)\b/i,
  /\bnot (?:loading|available to load)\b/i,
  /\bno (?:summary or )?content (?:was |is )?(?:provided|available|to summari[sz]e)\b/i,
  /\b404\b[^.]{0,30}\bnot found\b/i,
  /\bfailed (?:load|attempt to load)\b/i,
  /\bloading (?:error|issues?|failure)\b|\b(?:issues?|trouble|problems?) (?:with )?loading\b/i,
  /\bpreventing\b[^.]{0,40}\bload/i,
  /\bbroken link\b/i,
];
const FAILED_CRAWL_LOOKAHEAD = 220;

/**
 * Whether a note describes a page that failed to load. Only the opening is
 * checked, since that is where the summariser says so. A false positive is
 * cheap: the item just stays out of the briefing and is still listed.
 */
export function isFailedCrawlNote(note: string | null | undefined): boolean {
  const head = note
    ?.replace(/\s+/g, " ")
    .trim()
    .slice(0, FAILED_CRAWL_LOOKAHEAD);
  return !!head && FAILED_CRAWL_PATTERNS.some((p) => p.test(head));
}

/** Items whose page never loaded are listed, but not offered to the model. */
export function worthBriefing(item: DigestItem): boolean {
  return !isFailedCrawlNote(item.summary);
}

/**
 * Where this digest's window starts: right after the previous digest, so
 * nothing is missed or repeated however the run is timed. Without a previous
 * digest it is the last day; after a long gap it is capped at a week.
 */
export function digestWindowStart(lastDigestAt: Date | null, now: Date): Date {
  const earliest = new Date(now.getTime() - MAX_WINDOW_MS);
  const start = lastDigestAt ?? new Date(now.getTime() - DAY_MS);
  return start < earliest ? earliest : start;
}

const isoDate = (d: Date): string => d.toISOString().split("T")[0];

export function digestTitle(
  name: string,
  start: Date,
  end: Date,
  labels: DigestLabels = EN_LABELS,
): string {
  const from = isoDate(start);
  const to = isoDate(end);
  // A window of about a day (allowing for run-time jitter) is just "today's" digest.
  return end.getTime() - start.getTime() <= DAY_MS + 60 * 60 * 1000
    ? `${name} — ${to}`
    : `${name} — ${from} ${labels.to} ${to}`;
}

export function getDomain(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/** Canonical form of a URL for spotting the same page saved twice. */
export function normaliseUrl(url: string): string {
  try {
    const u = new URL(url);
    u.hash = "";
    for (const key of [...u.searchParams.keys()]) {
      if (/^(utm_|fbclid$|gclid$|ref$|ref_src$)/i.test(key)) {
        u.searchParams.delete(key);
      }
    }
    const path = u.pathname.replace(/\/+$/, "");
    return `${u.hostname.replace(/^www\./, "").toLowerCase()}${path}${u.search}`;
  } catch {
    return url.trim().toLowerCase();
  }
}

function normaliseTitle(title: string): string {
  return title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

function cleanTitle(title: string): string {
  return title.replace(/\s+/g, " ").trim();
}

/**
 * Keep whole sentences up to `maxChars`; if even the first one is too long,
 * cut it at a word boundary.
 */
export function condense(text: string | null, maxChars: number): string | null {
  const flat = text?.replace(/\s+/g, " ").trim();
  if (!flat) {
    return null;
  }
  if (flat.length <= maxChars) {
    return flat;
  }
  let out = "";
  for (const sentence of flat.split(/(?<=[.!?])\s+/)) {
    const next = out ? `${out} ${sentence}` : sentence;
    if (next.length > maxChars) {
      break;
    }
    out = next;
  }
  if (out) {
    return out;
  }
  const cut = flat.slice(0, maxChars - 1);
  const lastSpace = cut.lastIndexOf(" ");
  return `${(lastSpace > maxChars / 2 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}

/**
 * Drop repeats (same page or same title saved twice, merging their tags) and
 * number what is left.
 */
export function prepareDigestItems(rows: DigestRow[]): DigestItem[] {
  const seen = new Map<string, DigestItem>();
  const items: DigestItem[] = [];

  for (const row of rows) {
    const title = cleanTitle(row.title ?? "") || row.url;
    const urlKey = normaliseUrl(row.url);
    const titleKey = row.title ? `t:${normaliseTitle(title)}` : null;

    const existing =
      seen.get(urlKey) ?? (titleKey ? seen.get(titleKey) : undefined);
    if (existing) {
      existing.tags = [...new Set([...existing.tags, ...row.tags])];
      existing.summary ??= row.summary;
      continue;
    }

    const item: DigestItem = {
      id: items.length + 1,
      title,
      url: row.url,
      domain: getDomain(row.url),
      summary: row.summary,
      tags: [...new Set(row.tags)],
    };
    items.push(item);
    seen.set(urlKey, item);
    if (titleKey) {
      seen.set(titleKey, item);
    }
  }
  return items;
}

/** One compact line per item for the prompt. */
export function formatItemForPrompt(item: DigestItem): string {
  const parts = [`[#${item.id}] ${item.title} (${item.domain})`];
  if (item.tags.length > 0) {
    parts.push(`tags: ${item.tags.slice(0, 5).join(", ")}`);
  }
  const summary = condense(item.summary, SUMMARY_CHARS_FOR_PROMPT);
  if (summary) {
    parts.push(summary);
  }
  return parts.join(" | ");
}

/** Target length scales gently with the amount saved, but stays short. */
export function digestWordBudget(itemCount: number): number {
  return Math.min(450, Math.max(150, 120 + 12 * itemCount));
}

function link(text: string, url: string): string {
  const safe = text.replace(/[[\]]/g, "");
  return `[${safe}](${url.replace(/\)/g, "%29")})`;
}

function stripCodeFence(text: string): string {
  const match = text.trim().match(/^```(?:markdown|md)?\s*\n([\s\S]*?)\n```$/);
  return (match ? match[1] : text).trim();
}

const CITATION_RUN = /(?:\[#\d+\]\s*)+/g;

const HEADING = /^#{1,6}\s+(.*?)\s*#*\s*$/;
const STARTS_WITH_CITATION = /^\s*(?:[-*]\s+)?\**\s*\[#\d+\]/;

function wordCount(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

/**
 * Small models tack on things the prompt forbids: a title or "Overview"
 * heading, a re-listing of the items, a generic conclusion. Cut those, but
 * hand the text back untouched if that would leave next to nothing.
 */
function trimModelExtras(text: string): string {
  let lines = text.split("\n");

  // A title line before the overview.
  const first = lines.findIndex((l) => l.trim() !== "");
  if (first >= 0) {
    const l = lines[first].trim();
    const heading = l.match(HEADING)?.[1] ?? "";
    if (
      /^\*\*[^*]+\*\*:?$/.test(l) ||
      /^(overview|summary|key takeaways?|(the )?(daily |weekly )?briefing\b.*|the (week|day)\b.*)$/i.test(
        heading,
      )
    ) {
      lines = lines.slice(first + 1);
    }
  }

  // A closing section: from its heading to the next heading, or the end.
  const out: string[] = [];
  let skipping = false;
  for (const l of lines) {
    const heading = l.trim().match(HEADING)?.[1];
    if (heading !== undefined) {
      skipping =
        /^(in )?(conclusion|final thoughts|closing thoughts)\b/i.test(
          heading,
        ) || /^(podsumowanie|wnioski|na koniec)\b/i.test(heading);
    }
    if (!skipping) {
      out.push(l);
    }
  }
  lines = out;

  // A list of items re-typed at the very end, plus its label. A trailing
  // "Read first" list is the one legitimate list, so leave that alone.
  let end = lines.length;
  while (end > 0 && lines[end - 1].trim() === "") {
    end--;
  }
  let start = end;
  while (
    start > 0 &&
    (STARTS_WITH_CITATION.test(lines[start - 1]) ||
      lines[start - 1].trim() === "")
  ) {
    start--;
  }
  if (start < end) {
    let section = "";
    for (let i = start - 1; i >= 0; i--) {
      const h = lines[i].trim().match(HEADING)?.[1];
      if (h !== undefined) {
        section = h;
        break;
      }
    }
    if (!/read first|przeczytaj najpierw/i.test(section)) {
      const label = lines[start - 1]?.trim() ?? "";
      const isLabel =
        label.length > 0 &&
        label.length <= 60 &&
        (/^\*\*.+\*\*:?$/.test(label) || label.endsWith(":"));
      lines = lines.slice(0, isLabel ? start - 1 : start);
    }
  }

  const cleaned = lines.join("\n").trim();
  return cleaned.length < 40 ? text : cleaned;
}

/**
 * Replace the model's [#id] citations with real links: a bullet that opens
 * with a citation becomes a bold title link, any other run of citations becomes
 * "(domain, domain)". Ids the model made up are dropped.
 */
function resolveCitations(
  body: string,
  byId: Map<number, DigestItem>,
  cited: Set<number>,
): string {
  const idsIn = (run: string) =>
    [...run.matchAll(/\[#(\d+)\]/g)]
      .map((m) => byId.get(Number(m[1])))
      .filter((i): i is DigestItem => i !== undefined);

  const inline = (text: string) =>
    text
      .replace(CITATION_RUN, (run) => {
        const found = idsIn(run);
        found.forEach((i) => cited.add(i.id));
        if (found.length === 0) {
          return "";
        }
        return `(${found.map((i) => link(i.domain, i.url)).join(", ")}) `;
      })
      .replace(/\s+([.,;:!?])/g, "$1")
      .replace(/\s+$/, "");

  return body
    .split("\n")
    .map((line) => {
      // Models like to bold the citation, e.g. "- **[#2] Title:** why".
      const bullet = line.match(/^(\s*[-*]\s+)\**\s*((?:\[#\d+\]\s*)+)(.*)$/);
      if (!bullet) {
        return inline(line);
      }
      const [first, ...others] = idsIn(bullet[2]);
      if (!first) {
        return bullet[1] + inline(bullet[3]);
      }
      cited.add(first.id);
      others.forEach((i) => cited.add(i.id));
      // Drop leftover bold markers and a title the model echoed back.
      let rest = bullet[3].replace(/\*\*/g, "").trimStart();
      if (rest.toLowerCase().startsWith(first.title.toLowerCase())) {
        rest = rest.slice(first.title.length).trimStart();
        // ...and the "(domain)" the prompt format invites after the title.
        if (rest.toLowerCase().startsWith(`(${first.domain.toLowerCase()})`)) {
          rest = rest.slice(first.domain.length + 2);
        }
      }
      const reason = inline(rest.replace(/^[\s—–:-]+/, ""));
      const title = `**${link(first.title, first.url)}**`;
      return `${bullet[1]}${title}${reason ? ` — ${reason}` : ""}`;
    })
    .join("\n");
}

function alsoSaved(items: DigestItem[], labels: DigestLabels): string {
  if (items.length === 0) {
    return "";
  }
  const shown = items
    .slice(0, ALSO_SAVED_LIMIT)
    .map((i) => `- ${link(i.title, i.url)}`);
  if (items.length > ALSO_SAVED_LIMIT) {
    shown.push(`- ${labels.andMoreSaved(items.length - ALSO_SAVED_LIMIT)}`);
  }
  return `## ${labels.alsoSaved}\n\n${shown.join("\n")}`;
}

/** A one-line entry, with a short note unless the page never loaded. */
function noteLine(item: DigestItem, withDomain: boolean): string {
  const summary = isFailedCrawlNote(item.summary)
    ? null
    : condense(item.summary, SUMMARY_CHARS_FALLBACK);
  return `- ${link(item.title, item.url)}${withDomain ? ` (${item.domain})` : ""}${summary ? ` — ${summary}` : ""}`;
}

/** The articles the recommendation engine thinks fit the reader best. */
function pickedForYou(
  picks: DigestItem[],
  withNotes: boolean,
  labels: DigestLabels,
): string {
  if (picks.length === 0) {
    return "";
  }
  const lines = picks.map((i) =>
    withNotes ? noteLine(i, true) : `- ${link(i.title, i.url)} (${i.domain})`,
  );
  return `## ${labels.pickedForYou}\n\n${lines.join("\n")}`;
}

function plainFallback(
  items: DigestItem[],
  picks: DigestItem[],
  labels: DigestLabels,
): string {
  const pickIds = new Set(picks.map((p) => p.id));
  const others = items.filter((i) => !pickIds.has(i.id));
  const header = labels.savedSinceLast(items.length);
  // With picks, they lead; without, the first few articles do, as before.
  const lead =
    picks.length > 0
      ? pickedForYou(picks, true, labels)
      : others
          .slice(0, FALLBACK_HIGHLIGHTS)
          .map((i) => noteLine(i, false))
          .join("\n");
  const rest = alsoSaved(
    picks.length > 0 ? others : others.slice(FALLBACK_HIGHLIGHTS),
    labels,
  );
  return [header, lead, rest].filter(Boolean).join("\n\n");
}

/**
 * Final markdown for the digest bookmark. `modelOutput` is the editor-style
 * briefing from the LLM (or null when inference is unavailable or failed); we
 * resolve its citations and append anything it did not cite as a compact
 * "Also saved" list so nothing is lost.
 */
export function renderDigest(
  modelOutput: string | null,
  items: DigestItem[],
  maxWords?: number,
  picks: DigestItem[] = [],
  labels: DigestLabels = EN_LABELS,
): string {
  if (!modelOutput) {
    return plainFallback(items, picks, labels);
  }

  const byId = new Map(items.map((i) => [i.id, i]));
  const text = trimModelExtras(stripCodeFence(modelOutput));

  // A model that blows well past the word limit has usually ignored the brief
  // and started enumerating, or it hit the output cap mid-sentence.
  if (maxWords !== undefined && wordCount(text) > maxWords * 2) {
    return plainFallback(items, picks, labels);
  }
  // Mostly invented ids means the model is not describing these items.
  const ids = [...text.matchAll(/\[#(\d+)\]/g)].map((m) => Number(m[1]));
  const invented = ids.filter((id) => !byId.has(id)).length;
  if (invented > ids.length - invented) {
    return plainFallback(items, picks, labels);
  }

  const cited = new Set<number>();
  const body = resolveCitations(text, byId, cited).trim();

  // No usable citations means the model ignored the format; don't ship it.
  if (cited.size === 0 || body.length < 40) {
    return plainFallback(items, picks, labels);
  }

  // Picked articles get their own section, so they are not repeated below.
  const pickIds = new Set(picks.map((p) => p.id));
  const uncited = items.filter((i) => !cited.has(i.id) && !pickIds.has(i.id));
  return [
    body,
    pickedForYou(picks, false, labels),
    alsoSaved(uncited, labels),
  ]
    .filter(Boolean)
    .join("\n\n");
}
