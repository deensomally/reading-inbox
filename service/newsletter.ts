import { parseFragment } from "parse5";
import { element, attr, type HtmlNode } from "./structure.ts";
import {
  privateUses,
  paywallText,
  storageBan,
  previewEnding,
} from "./private-policy.ts";
import type { Message, Part } from "./gmail-api.ts";

export interface Target {
  id: string;
  revision: string;
  seq: number;
  title: string;
  publication: string;
  url: string;
  date: number;
}

const normal = (s: string) =>
  s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
function header(p: Part, key: string) {
  const found = p.headers?.filter((h) => h.name.toLowerCase() === key);
  return found?.length === 1 ? found[0].value.trim() : "";
}

// Use metadata to avoid fetching bodies that cannot fill any visible gap.
// Only a single publication and edition may match the subject.
export function matchNewsletter(msg: Message, targets: Target[]) {
  const p = msg.payload;
  if (
    !p ||
    (!header(p, "list-unsubscribe") && !header(p, "list-id")) ||
    header(p, "in-reply-to") ||
    header(p, "references")
  )
    return;
  const subject = header(p, "subject");
  if (!subject || /^(?:re|fwd?|aw)\s*:/i.test(subject)) return;
  const title = normal(subject);
  const from = header(p, "from")
    .toLowerCase()
    .match(
      /^(?:[^<>@]*<([^<>\s@]+)@([a-z0-9.-]+)>|([^\s<>@]+)@([a-z0-9.-]+))$/,
    );
  if (!from) return;
  const user = from[1] ?? from[3],
    domain = from[2] ?? from[4];
  const matches = targets.filter((a) => {
    const headline = normal(a.title);
    const publication = normal(a.publication);
    return (
      headline.length >= 6 &&
      (headline === title ||
        publication + " " + headline === title ||
        headline + " " + publication === title) &&
      Math.abs(a.date - Number(msg.internalDate)) <= 7 * 86400000
    );
  });
  if (matches.length !== 1) return;
  const target = matches[0];
  if (!URL.canParse(target.url)) return;
  const url = new URL(target.url);
  if (!/^https?:$/.test(url.protocol) || url.username || url.password) return;
  const host = url.hostname.replace(/^www\./, "");
  const samePublication =
    domain === "substack.com"
      ? host === user + ".substack.com" ||
        normal(user).replaceAll(" ", "") ===
          normal(target.publication).replaceAll(" ", "")
      : domain === host || domain.endsWith("." + host);
  return { target, samePublication };
}

function inline(p: Part, depth = 0): Part[] {
  if (
    depth > 8 ||
    p.filename ||
    p.body?.attachmentId ||
    /^(?:attachment|inline\s*;.*filename)/i.test(
      header(p, "content-disposition"),
    )
  )
    return [];
  if (p.mimeType === "text/html" || p.mimeType === "text/plain")
    return p.body?.data ? [p] : [];
  if (!/^multipart\/(?:alternative|mixed|related)$/i.test(p.mimeType ?? ""))
    return [];
  const children = (p.parts ?? []).map((child) => inline(child, depth + 1));
  // Keep a complete alternative group inside mixed/related mail.
  if (p.mimeType === "multipart/alternative") return children.flat();
  return children.find((group) => group.length) ?? [];
}

function content(raw: string, html: boolean) {
  if (!html)
    return {
      text: raw,
      notices: raw,
      links: raw.match(/https?:\/\/\S+/gi) ?? [],
    };
  const links: string[] = [],
    lines: string[] = [],
    all: string[] = [];
  let count = 0;
  function visit(n: HtmlNode, hide = false, depth = 0) {
    if (depth > 90 || ++count > 30000) throw Error("Structure limit");
    if ("value" in n) {
      all.push(n.value);
      if (!hide) lines.push(n.value.replace(/\s+/g, " "));
      return;
    }
    const el = element(n) ? n : undefined,
      tag = el?.tagName ?? "";
    const block = /^(?:p|br|hr|div|li|section|article|td|tr|h[1-6])$/.test(tag);
    if (el) {
      hide ||=
        /^(?:script|style|iframe|template|nav|aside|svg|form|footer|head|button|object|noscript)$/.test(
          tag,
        ) ||
        el.attrs.some((a) => a.name === "hidden") ||
        attr(el, "aria-hidden") === "true" ||
        /display\s*:\s*none|visibility\s*:\s*hidden|font-size\s*:\s*0\b/i.test(
          attr(el, "style"),
        ) ||
        /(?:^|[-_ ])(?:preheader|footer|gmail_quote|advertisement|sponsor|promotion|tracking|unsubscribe)(?:$|[-_ ])/i.test(
          attr(el, "class"),
        );
      if (!hide && tag === "a") links.push(attr(el, "href"));
    }
    if (block && !hide) lines.push("\n");
    if ("childNodes" in n)
      for (const c of n.childNodes) visit(c, hide, depth + 1);
    if (block && !hide) lines.push("\n");
  }
  visit(parseFragment(raw));
  return { text: lines.join(""), notices: all.join(" "), links };
}

function articleURL(s: string) {
  if (!URL.canParse(s)) return;
  const u = new URL(s);
  if (
    !/^https?:$/.test(u.protocol) ||
    u.username ||
    u.password ||
    u.pathname === "/"
  )
    return;
  u.hash = "";
  for (const k of [...u.searchParams.keys()])
    if (
      /^(?:utm_.+|ref|source|r|triedRedirect|publication_id|post_id)$/i.test(k)
    )
      u.searchParams.delete(k);
  return u.href.replace(/\/$/, "");
}

export function newsletter(msg: Message, targets: Target[]) {
  const match = matchNewsletter(msg, targets);
  if (!match || !msg.payload) return;
  const { target, samePublication } = match;
  const parts = inline(msg.payload);
  const chosen = parts.find((p) => p.mimeType === "text/html") ?? parts[0];
  if (!chosen?.body?.data || chosen.body.data.length > 1000000) return;
  const raw = new TextDecoder("utf-8", { fatal: true }).decode(
    Buffer.from(chosen.body.data, "base64url"),
  );
  const { text, notices, links } = content(
    raw,
    chosen.mimeType === "text/html",
  );
  const url = articleURL(target.url);
  if (!samePublication && !(url && links.some((s) => articleURL(s) === url)))
    return;
  // A notice in a second representation or a discarded footer still counts.
  const policy = parts
    .map((p) => {
      if (p === chosen) return raw + "\n" + notices;
      const other = new TextDecoder("utf-8", { fatal: true }).decode(
        Buffer.from(p.body!.data!, "base64url"),
      );
      return other + "\n" + content(other, p.mimeType === "text/html").notices;
    })
    .join("\n");
  if (
    storageBan.test(policy) ||
    /\b(?:noarchive|nosnippet|no[- ]?ai)\b/i.test(policy) ||
    paywallText.test(policy) ||
    !privateUses(true, null, "", policy).summarise
  )
    return;
  const paragraphs: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (line.length > 16000) return;
    const part = line
      .replace(/https?:\/\/\S+|www\.\S+|[^\s@]+@[^\s@]+\.[^\s@]+/gi, "")
      .replace(/\s+/g, " ")
      .trim();
    if (
      /^(?:unsubscribe|manage (?:your )?(?:email |newsletter )?(?:preferences|subscription)|you(?:'re| are) receiving|you received this|sent to |©|forwarded this email\?|view subscription)/i.test(
        part,
      ) &&
      paragraphs.length
    )
      break;
    if (
      !part ||
      normal(part) === normal(target.title) ||
      normal(part) === normal(target.publication) ||
      /^(?:view (?:in|this)|read (?:in|on) |open (?:in|on) |subscribe|share\b|like\b.{0,15}$|advertisement|sponsored by|hi [^,]{1,30},$|dear [^,]{1,30},$|unsubscribe)|^>/i.test(
        part,
      )
    )
      continue;
    paragraphs.push(part);
  }
  const body = paragraphs.join("\n");
  if (
    body.length < 350 ||
    body.split(/\s+/).length < 65 ||
    paragraphs.length > 500 ||
    Buffer.byteLength(body) > 100000 ||
    previewEnding.test(body) ||
    /(?:read (?:the )?(?:full (?:story|post|article)|rest)|continue reading|this is a preview|article continues|to keep reading)/i.test(
      body,
    )
  )
    return;
  return { target, paragraphs };
}
