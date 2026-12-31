// Keep the Gmail surface deliberately small. No threads, attachments,
// message writes, remote resources, redirects or arbitrary search strings.
export const gmailScope = "https://www.googleapis.com/auth/gmail.readonly";
export const labelName = "Reading Box";
export interface Client {
  client_id: string;
  client_secret: string;
}
export type Grant = Client & { refresh_token: string; label: string };
export interface Part {
  mimeType?: string;
  filename?: string;
  headers?: { name: string; value: string }[];
  body?: { data?: string; attachmentId?: string };
  parts?: Part[];
}
export interface Message {
  id: string;
  labelIds?: string[];
  internalDate?: string;
  sizeEstimate?: number;
  payload?: Part;
}
export class Reconnect extends Error {}
export class MissingLabel extends Error {}

async function decode<T>(response: Response, limit = 1048576): Promise<T> {
  if (!response.ok || !response.body) {
    if (response.status === 401 || response.status === 400)
      throw new Reconnect();
    throw Error("Request failed");
  }
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if ((size += value.length) > limit) {
      await reader.cancel();
      throw Error("Response too large");
    }
    chunks.push(value);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

export async function exchange(
  client: Client,
  fields:
    | { refresh_token: string }
    | { code: string; code_verifier: string; redirect_uri: string },
  signal: AbortSignal,
  transport = fetch,
) {
  const response = await transport("https://oauth2.googleapis.com/token", {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
    body: new URLSearchParams({
      client_id: client.client_id,
      client_secret: client.client_secret,
      grant_type: "code" in fields ? "authorization_code" : "refresh_token",
      ...fields,
    }),
  });
  const token = await decode<{
    access_token: string;
    refresh_token?: string;
    scope?: string;
    token_type: string;
  }>(response, 16384);
  if (
    token.token_type !== "Bearer" ||
    !token.access_token ||
    (token.scope !== undefined && token.scope !== gmailScope) ||
    ("code" in fields && (token.scope !== gmailScope || !token.refresh_token))
  )
    throw new Reconnect();
  return token;
}

export function gmail(token: string, signal: AbortSignal, transport = fetch) {
  const get = (path: string) =>
    transport("https://gmail.googleapis.com/gmail/v1/users/me/" + path, {
      method: "GET",
      redirect: "error",
      headers: { Authorization: "Bearer " + token },
      signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
    });
  async function label(expected?: string) {
    const data = await decode<{
      labels: { type: string; name: string; id: string }[];
    }>(await get("labels?fields=labels(id,name,type)"));
    const found = data.labels.filter(
      (l) => l.type === "user" && l.name === labelName,
    );
    if (
      found.length !== 1 ||
      !/^Label_[a-zA-Z0-9_-]+$/.test(found[0].id) ||
      (expected !== undefined && found[0].id !== expected)
    )
      throw new MissingLabel();
    return found[0].id;
  }
  return {
    label,
    // Separate opt-in. This search cannot produce handles for message bodies.
    async *substackIds(start: number) {
      let pageToken = "";
      for (let page = 0; page < 5; page++) {
        const params = new URLSearchParams({
          q: "from:(@substack.com) after:" + (Math.floor(start / 1000) - 1),
          includeSpamTrash: "false",
          maxResults: "100",
          fields: "messages(id),nextPageToken",
        });
        if (pageToken) params.set("pageToken", pageToken);
        const response = await get("messages?" + params);
        if (response.status === 204) return;
        const data = await decode<{
          messages?: { id: string }[];
          nextPageToken?: string;
        }>(response);
        for (const m of (data.messages ?? []).slice(0, 100))
          if (/^[a-zA-Z0-9_-]{1,128}$/.test(m.id)) yield m.id;
        if (!data.nextPageToken) return;
        pageToken = data.nextPageToken;
      }
    },
    async substackHeaders(id: string) {
      if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) return;
      const params = new URLSearchParams({
        format: "metadata",
        fields: "id,labelIds,internalDate,payload(headers)",
      });
      for (const name of [
        "From",
        "List-Id",
        "List-Unsubscribe",
        "Authentication-Results",
        "References",
        "In-Reply-To",
      ])
        params.append("metadataHeaders", name);
      const response = await get("messages/" + id + "?" + params);
      if (response.status === 404) return;
      const msg = await decode<Message>(response, 65536);
      if (
        msg.id === id &&
        msg.labelIds &&
        !msg.labelIds.some((x) =>
          ["SPAM", "TRASH", "DRAFT", "SENT", "CHAT"].includes(x),
        )
      )
        return msg;
    },
    // No method for reading an arbitrary message. Only return handles
    // for the results of this particular label-scoped request.
    async selected(expected: string) {
      if (!expected) throw new MissingLabel();
      const id = await label(expected);
      const query = new URLSearchParams({
        labelIds: id,
        includeSpamTrash: "false",
        q: "newer_than:30d",
        maxResults: "100",
        fields: "messages(id)",
      });
      const response = await get("messages?" + query);
      // A partial response with only messages(id) can be empty for a new label.
      if (response.status === 204) return [];
      const result = await decode<{ messages?: { id: string }[] }>(response);
      return (result.messages ?? [])
        .slice(0, 100)
        .filter((m) => /^[a-zA-Z0-9_-]{1,128}$/.test(m.id))
        .map((m) => {
          async function read(format: "metadata" | "minimal" | "full") {
            const params = new URLSearchParams({
              format,
              fields:
                format === "minimal"
                  ? "id,labelIds"
                  : "id,labelIds,internalDate,sizeEstimate,payload",
            });
            if (format === "metadata")
              for (const header of [
                "Subject",
                "From",
                "List-ID",
                "List-Unsubscribe",
                "In-Reply-To",
                "References",
              ])
                params.append("metadataHeaders", header);
            const response = await get("messages/" + m.id + "?" + params);
            if (response.status === 404) return;
            const msg = await decode<Message>(response, 3000000);
            if (
              msg.id !== m.id ||
              !msg.labelIds?.includes(id) ||
              msg.labelIds.some((x) =>
                ["SPAM", "TRASH", "DRAFT", "SENT", "CHAT"].includes(x),
              )
            )
              return;
            return msg;
          }
          return {
            id: m.id,
            async newsletter(accept: (msg: Message) => boolean) {
              const headers = await read("metadata");
              if (
                !headers ||
                !accept(headers) ||
                !(Number(headers.sizeEstimate) <= 1500000)
              )
                return;
              const full = await read("full");
              if (full && accept(full)) return full;
            },
            async stillSelected() {
              await label(expected);
              return !!(await read("minimal"));
            },
          };
        });
    },
  };
}
