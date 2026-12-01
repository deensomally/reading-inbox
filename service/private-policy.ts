// Permissions apply to one source edition. A public reading copy does not imply
// a reuse licence or consent to disclose text to an external processor.
export function openLicense(value: string | null | undefined) {
  const match = value
    ?.trim()
    .match(
      /^https?:\/\/creativecommons\.org\/(licenses\/(?:by(?:-nc)?(?:-sa|-nd)?|by-sa|by-nd)\/(?:[1-4]\.0)|publicdomain\/(?:zero|mark)\/1\.0)\/?$/i,
    );
  return match
    ? "https://creativecommons.org/" + match[1].toLowerCase() + "/"
    : null;
}
export const storageBan =
  /\b(?:no[- ](?:store|archive)|do not (?:store|archive|scrape|crawl)|(?:automated (?:access|retrieval|scraping)|storage|archiving) (?:is |are )?(?:not permitted|prohibited|forbidden))\b/i;
export const thirdParty =
  /all rights reserved|reproduced with permission|used with permission|not (?:covered|included) (?:by|in) (?:the|this) licen[cs]e/i;
export const copyBan =
  /\b(?:no[- ]copy(?:ing)?|do not (?:copy|reproduce)|(?:copying|reproduction) (?:is )?prohibited)\b/i;
const rightsFieldBan =
  /\bno[- ]?(?:ai|machine learning)(?![- ](?:model[- ])?training\b)\b/i;
const expressInferenceBan =
  /\b(?:no-?ai(?![- ](?:model[- ])?training\b)|no (?:ai|automated) (?:inference|processing|summari[sz]ation)|no summari[sz]ation|do not (?:summari[sz]e|use (?:this (?:text|article|content) )?for ai(?![- ](?:model[- ])?training\b))|(?:AI inference|AI processing|summari[sz]ation) (?:is )?(?:prohibited|forbidden|not (?:permitted|allowed)))\b/i;
const externalDenial =
  /\b(?:external|cloud|third.party) (?:AI(?: inference| processing)?|processing|summari[sz]ation) (?:is )?(?:prohibited|forbidden|not (?:permitted|allowed))\b/gi;
const externalBan =
  /\b(?:no[- ](?:external|cloud) (?:ai|processing|summari[sz]ation)|local (?:inference|processing) only|do not (?:transmit|send to (?:external|third.party))|tdm-reserved)\b/i;
const declaredGrant =
  /(?:^|[.;]\s*)\s*(?:AI inference|external summari[sz]ation) (?:is )?(?:permitted|allowed)\s*[.!]?$/i;
const conditionalGrant =
  /\b(?:AI inference|external summari[sz]ation) (?:is )?(?:permitted|allowed)\s+(?:only|if|when|provided|subject to|with)\b/i;
function inferenceLimits(directives: string, text = "") {
  // An editorial reference to writing without AI is not a rights declaration.
  // Exclude external-only prohibitions when checking the local restriction.
  const notices = directives + " " + text;
  const localAI =
    rightsFieldBan.test(directives) ||
    expressInferenceBan.test(notices.replace(externalDenial, ""));
  return {
    localAI,
    externalAI:
      localAI ||
      externalBan.test(notices) ||
      notices.search(externalDenial) >= 0,
  };
}
export function restrictedUses(directives: string) {
  const copy = copyBan.test(directives);
  const { localAI, externalAI } = inferenceLimits(directives);
  return copy || externalAI ? { copy, externalAI, localAI } : undefined;
}
export const previewEnding =
  /(?:\b(?:continue reading|read (?:the )?(?:full (?:article|post|story)|rest of (?:the|this) (?:article|post))|read more|this article continues)\s*(?:[.>»→…\s]|<[^>]+>)*$|(?:\[…\]|\[\.\.\.\]|…|\.\.\.)\s*(?:<[^>]+>\s*)*$)/i;
export const paywallText =
  /(?:only (?:available )?to (?:paid )?subscribers|for (?:paid|paying) subscribers|subscriber[- ]only|(?:subscribe|sign in|log in) to (?:read|continue|unlock)|"isAccessibleForFree"\s*:\s*"?false|class=["'][^"']*(?:paywall|subscription-wall))/i;
export function privateUses(
  display: boolean,
  license: string | null,
  directives = "",
  articleText = "",
) {
  const notices = directives + " " + articleText;
  const copyAllowed = !copyBan.test(notices);
  const limits = inferenceLimits(directives, articleText);
  const localAllowed = display && copyAllowed && !limits.localAI;
  const externalAllowed = localAllowed && !limits.externalAI;

  const reusable =
    (!!openLicense(license) ||
      license === "https://www.debian.org/legal/licenses/mit") &&
    !thirdParty.test(notices);
  const licensedInference =
    (reusable && !license?.includes("-nd/")) ||
    (license ===
      "https://www.usgs.gov/information-policies-and-instructions/copyrights-and-credits" &&
      !thirdParty.test(notices));
  return {
    display,
    retain: display,
    copy: display && copyAllowed,
    export: display && reusable && copyAllowed,
    externalAI:
      externalAllowed &&
      !conditionalGrant.test(directives) &&
      (licensedInference || declaredGrant.test(directives.trim())),
    externalReviewable: externalAllowed,
    summarise: localAllowed,
  };
}
export function substackHost(url: string) {
  return /(?:^|\.)substack\.com$/i.test(new URL(url).hostname);
}

export function responseDirectives(headers: Headers) {
  return [
    headers.get("x-robots-tag"),
    headers.get("tdm-reservation")?.trim() === "1" ? "tdm-reserved" : "",
  ].join(" ");
}
