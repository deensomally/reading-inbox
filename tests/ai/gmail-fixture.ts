import { type Message, gmailScope } from "../../service/gmail-api.ts";
import { source } from "./terra-fixture.ts";

export const paragraphs = [
  ...source,
  "The gauges were placed on opposite sides of the harbour. Both instruments recorded a rise in the morning and a drop near sunset.",
  "To decide whether the changes were temporary, the staff will compare the hourly measurements with readings from the sheltered west quay after another calm day.",
];
export function part(text: string, mimeType = "text/plain") {
  return { mimeType, body: { data: Buffer.from(text).toString("base64url") } };
}
export function mailFixture(date = Date.now()) {
  const label = { name: "Reading Box", type: "user", id: "Label_test" };
  const grant = {
    client_id: "test",
    client_secret: "private-test-client",
    refresh_token: "private-test-refresh",
    label: label.id,
  };
  const store = { current: () => "connected", load: async () => grant };
  const headers = [
    { name: "List-Unsubscribe", value: "<https://example.org/ignore>" },
    { name: "Subject", value: "Inlet report" },
    { name: "From", value: "Field reports <editor@publisher.example.org>" },
  ];
  const msg: Message = {
    id: "testMessage",
    labelIds: [label.id, "UNREAD"],
    internalDate: String(date),
    sizeEstimate: 700,
    payload: { headers, ...part(paragraphs.join("\n\n")) },
  };
  const calls: string[] = [];
  const transport: typeof fetch = async (raw, init) => {
    const url = new URL(String(raw));
    if (init?.redirect !== "error") throw Error("Unsafe redirect");
    if (
      url.href === "https://oauth2.googleapis.com/token" &&
      init.method === "POST"
    ) {
      calls.push("token");
      return Response.json({
        access_token: "test-access",
        scope: gmailScope,
        token_type: "Bearer",
      });
    }
    if (
      init.method !== "GET" ||
      url.origin !== "https://gmail.googleapis.com" ||
      new Headers(init.headers).get("authorization") !== "Bearer test-access"
    )
      throw Error("Unexpected access");
    const prefix = "/gmail/v1/users/me/";
    if (url.pathname === prefix + "labels") {
      calls.push("labels");
      return Response.json({ labels: [label] });
    }
    if (
      url.pathname === prefix + "messages" &&
      url.searchParams.get("labelIds") === "Label_test" &&
      url.searchParams.get("includeSpamTrash") === "false"
    ) {
      calls.push("list");
      return Response.json({ messages: [{ id: msg.id }] });
    }
    if (url.pathname === prefix + "messages/" + msg.id) {
      const f = url.searchParams.get("format")!;
      calls.push(f);
      return Response.json(
        f === "full" ? msg : { ...msg, payload: { headers } },
      );
    }
    throw Error("Unscoped request");
  };
  return { headers, store, label, grant, msg, calls, transport };
}
