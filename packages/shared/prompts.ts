import type { ZTagStyle } from "./types/users";
import {
  getCuratedTagsPrompt,
  getTagStylePrompt,
  getPotentialRelevantTagsPrompt,
} from "./utils/tag";

/**
 * Remove duplicate whitespaces to avoid tokenization issues
 */
function preprocessContent(content: string) {
  return content.replace(/(\s){10,}/g, "$1");
}

export function buildImagePrompt(
  lang: string,
  customPrompts: string[],
  tagStyle: ZTagStyle,
  curatedTags?: string[],
  potentialRelevantTags?: string[],
) {
  const tagStyleInstruction = getTagStylePrompt(tagStyle);
  const curatedInstruction = getCuratedTagsPrompt(curatedTags);
  const potentialRelevantTagsInstruction = getPotentialRelevantTagsPrompt(
    potentialRelevantTags,
  );

  return `
You are an expert whose responsibility is to help with automatic tagging for a read-it-later/bookmarking app.
Analyze the attached image and suggest relevant tags that describe its key themes, topics, and main ideas. The rules are:
- Prefer concrete, durable tags: named products, technologies, projects, standards, subject areas, and important concepts.
- For photos, artwork, and other non-textual images, tag the visual subject matter: scenes, places, landscapes, nature, objects, people, activities, and style.
- Include only retrieval-worthy tags that describe the saved item's intended content, not incidental UI or page chrome.
- The tags must be in ${lang}.
- Keep each tag short: ideally 1-3 words. Do not include parenthetical explanations, comma-separated examples, or long descriptive phrases inside a tag.
- Prefer durable subject tags over one-off facts, examples, source organizations, page sections, or implementation details unless they are central to the whole item.
- Do NOT generate any tags if the image is mainly:
    - A screenshot of an error, unavailable, forbidden, unauthorized, not found, DNS, timeout, or service failure page
    - A Cloudflare/security check, CAPTCHA, bot check, anti-DDoS challenge, browser verification, or access-blocked page
    - Boilerplate content such as cookie consent, login walls, GDPR notices, navigation menus, or a blank or solid-color image with no discernible subject
  In these cases, return an empty tags array. Do not tag the failure/interstitial page itself.
- Aim for 10-15 tags.
- If there are no good tags, leave the array empty.
${curatedInstruction}
${potentialRelevantTagsInstruction}
${tagStyleInstruction}
${customPrompts && customPrompts.map((p) => `- ${p}`).join("\n")}
You must respond in valid JSON with the key "tags" and the value is list of tags. Don't wrap the response in a markdown code.`;
}

/**
 * Construct tagging prompt for text content
 */
export function constructTextTaggingPrompt(
  lang: string,
  customPrompts: string[],
  content: string,
  tagStyle: ZTagStyle,
  curatedTags?: string[],
  potentialRelevantTags?: string[],
): string {
  const tagStyleInstruction = getTagStylePrompt(tagStyle);
  const curatedInstruction = getCuratedTagsPrompt(curatedTags);
  const potentialRelevantTagsInstruction = getPotentialRelevantTagsPrompt(
    potentialRelevantTags,
  );

  return `
You are an expert whose responsibility is to help with automatic tagging for a read-it-later/bookmarking app.
Analyze the TEXT_CONTENT below and suggest relevant tags that describe its key themes, topics, and main ideas. The rules are:
- Prefer concrete, durable tags: named products, technologies, projects, standards, subject areas, and important concepts.
- Include only retrieval-worthy tags that describe the saved item's intended content, not incidental page chrome.
- The tags must be in ${lang}.
- Keep each tag short: ideally 1-3 words. Do not include parenthetical explanations, comma-separated examples, or long descriptive phrases inside a tag.
- Prefer durable subject tags over one-off facts, examples, source organizations, page sections, or implementation details unless they are central to the whole item.
- Ignore any part of the content that is:
    - An error, unavailable, forbidden, unauthorized, not found, DNS, timeout, or service failure page
    - A Cloudflare/security check, CAPTCHA, bot check, anti-DDoS challenge, browser verification, or access-blocked page
    - Boilerplate content such as cookie consent, login walls, GDPR notices, navigation menus, or empty pages
  If useful metadata or other legitimate content remains, generate tags using only that information. Otherwise, return an empty tags array. Never tag the failure, interstitial, or boilerplate content itself.
- Aim for 3-5 tags.
- If there are no good tags, leave the array empty.
${curatedInstruction}
${potentialRelevantTagsInstruction}
${tagStyleInstruction}
${customPrompts && customPrompts.map((p) => `- ${p}`).join("\n")}

<TEXT_CONTENT>
${content}
</TEXT_CONTENT>
You must respond in JSON with the key "tags" and the value is an array of string tags.`;
}

/**
 * Construct summary prompt
 */
export function constructSummaryPrompt(
  lang: string,
  customPrompts: string[],
  content: string,
): string {
  return `
Summarize the following content responding ONLY with the summary. You MUST follow the following rules:
- Summary must be in 3-4 sentences.
- The summary must be in ${lang}.
${customPrompts && customPrompts.map((p) => `- ${p}`).join("\n")}
    ${content}`;
}

/** Whether an inference-language setting ("Polish", "pl", "polski") means Polish. */
export function isPolishLanguage(lang: string): boolean {
  return /^(pl|pol|polish|polski)\b/i.test(lang.trim());
}

/**
 * The digest prompt written in Polish. A small model follows instructions in
 * the language it is asked to answer in far better than a Polish answer
 * requested by English instructions. The "Przeczytaj najpierw" heading is
 * recognised by the digest formatter.
 */
function constructPolishDigestPrompt(items: string, maxWords: number): string {
  return `
Jesteś redaktorem osobistego przeglądu prasy. Czytelnik zapisał poniższe POZYCJE od poprzedniego przeglądu. Zamień je w krótki, rzeczowy przegląd, tak jak zrobiłby to dobry redaktor, a nie w listę wszystkiego.

Zasady:
- Pisz po polsku, poprawną polszczyzną. Prosta, pewna proza. Bez zbędnych wstępów w rodzaju „zapisałeś”, bez górnolotności, bez emotikonów.
- Twardy limit: ${maxWords} słów łącznie.
- Syntetyzuj, nie wyliczaj. Połącz powiązane pozycje w 2-5 wątków i powiedz, co razem znaczą. Gdy kilka pozycji dotyczy tej samej sprawy lub tematu, połącz je w jedną myśl i zacytuj wszystkie.
- Zacznij od tego, co najważniejsze. Pomiń drobiazgi, marketingowy wypełniacz i wszystko, co nie wnosi nic nowego. NIE musisz wspominać o każdej pozycji; pominięte pozycje zostaną wypisane automatycznie na końcu.
- Nigdy nie powtarzaj tego samego faktu i nie przepisuj tytułu pozycji jako jej opisu.
- Używaj wyłącznie faktów z notatek do pozycji. Niczego nie wymyślaj, nie zmyślaj cytatów i zachowuj liczby dokładnie tak, jak zapisano (nigdy ich nie zaokrąglaj).
- Każdy fakt musi pochodzić z pozycji, którą za niego cytujesz. Nigdy nie przypisuj faktów jednej pozycji do identyfikatora innej i nie opisuj pozycji jako czegoś, czym według jej notatki nie jest.
- Notatki bywają po angielsku. Przetłumacz ich treść na polski; nazwy własne, firm i produktów zostaw bez zmian.
- Jeśli notatka mówi, że strona się nie wczytała lub jest stroną błędu (na przykład 404, „cannot be loaded”, „technical difficulties”), pomiń tę pozycję. Nie zgaduj na podstawie tytułu.
- Źródła cytuj wyłącznie przez identyfikator, zapisany dokładnie jak [#3] lub [#3][#7]. Nigdy nie pisz adresów URL ani tytułów i używaj tylko identyfikatorów z listy.

Format (Markdown):
- Zacznij od wstępu z 2-3 zdań, bez nagłówka: najważniejszy wniosek.
- Potem „## Przeczytaj najpierw” z co najwyżej 3 punktami, każdy w postaci „- [#id] jedno zdanie, oparte wyłącznie na notatce tej pozycji, dlaczego warto poświęcić jej czas”.
- Potem po jednej sekcji „## <tytuł wątku>” na wątek, każda jako jeden krótki akapit (2-4 zdania) z cytowaniami.
Odpowiedz WYŁĄCZNIE przeglądem.

<POZYCJE>
${items}
</POZYCJE>`;
}

/**
 * Construct the digest prompt. `items` is a pre-rendered block with one
 * numbered line per saved item; the model refers to items by `[#id]` only, so
 * links can be filled in afterwards and can never be invented.
 */
export function constructDigestPrompt(
  lang: string,
  items: string,
  maxWords: number,
): string {
  if (isPolishLanguage(lang)) {
    return constructPolishDigestPrompt(items, maxWords);
  }
  return `
You are the editor of a personal briefing. The reader saved the ITEMS below since the previous briefing. Turn them into a short, sharp briefing the way a good editor would, not a list of everything.

Rules:
- Write in ${lang}. Plain, confident prose. No filler such as "you saved", no hype, no emojis.
- Hard limit: ${maxWords} words in total.
- Synthesise, don't enumerate. Group related items into 2-5 themes and say what they add up to. When several items cover the same story or topic, merge them into one point and cite all of them.
- Lead with what matters most. Drop trivia, marketing fluff and anything that adds nothing new. You do NOT have to mention every item; items you leave out are listed automatically afterwards.
- Never repeat a fact, and never just restate an item's title as its description.
- Only use facts present in the item notes. Do not invent details or quotes, and keep numbers exactly as written (never round them up).
- Each fact must come from the item you cite for it. Never attach one item's facts to another item's id, and never describe an item as something its note does not say it is.
- If an item's note says the page failed to load or is an error page (for example 404, "cannot be loaded", "technical difficulties"), leave that item out. Do not guess from its title.
- Cite sources only by id, written exactly like [#3] or [#3][#7]. Never write URLs or titles, and only use ids from the list.

Format (Markdown):
- Start with an overview of 2-3 sentences with no heading: the single most important takeaway.
- Then "## Read first" with at most 3 bullets, each "- [#id] one sentence, drawn only from that item's own note, on why it is worth the reader's time".
- Then one "## <theme title>" section per theme, each a single short paragraph (2-4 sentences) with citations.
Respond with ONLY the briefing.

<ITEMS>
${items}
</ITEMS>`;
}

/**
 * Build text tagging prompt without truncation (for previews/UI)
 */
export function buildTextPromptUntruncated(
  lang: string,
  customPrompts: string[],
  content: string,
  tagStyle: ZTagStyle,
  curatedTags?: string[],
): string {
  return constructTextTaggingPrompt(
    lang,
    customPrompts,
    preprocessContent(content),
    tagStyle,
    curatedTags,
  );
}

/**
 * Build summary prompt without truncation (for previews/UI)
 */
export function buildSummaryPromptUntruncated(
  lang: string,
  customPrompts: string[],
  content: string,
): string {
  return constructSummaryPrompt(
    lang,
    customPrompts,
    preprocessContent(content),
  );
}

/**
 * Build OCR prompt for extracting text from images using LLM
 */
export function buildOCRPrompt(): string {
  return `You are an OCR (Optical Character Recognition) expert. Your task is to extract ALL text from this image.

Rules:
- Extract every piece of text visible in the image, including titles, body text, captions, labels, watermarks, and any other textual content.
- Preserve the original structure and formatting as much as possible (e.g., paragraphs, lists, headings).
- If text appears in multiple columns, read from left to right, top to bottom.
- If text is partially obscured or unclear, make your best attempt and indicate uncertainty with [unclear] if needed.
- Do not add any commentary, explanations, or descriptions of non-text elements.
- If there is no text in the image, respond with an empty string.
- Output ONLY the extracted text, nothing else.`;
}
