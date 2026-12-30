import { qwenModel } from "../../service/qwen.ts";
import { localRoot } from "../../service/ollama.ts";

export const draft = {
  point: { text: "The inlet recordings may reflect wind.", ids: [1, 2] },
  context: { text: "Water was higher on Monday.", ids: [1] },
  example: { text: "Two gauges recorded higher water at the inlet.", ids: [1] },
  meaning: {
    text: "The harbour office has not checked the instruments yet.",
    ids: [3],
  },
  explanation: { text: "Monday was unusually windy.", ids: [2] },
  implication: { text: "Wind may explain the readings.", ids: [2] },
  qualification: {
    text: "The harbour office has not checked the instruments yet.",
    ids: [3],
  },
};
export const sound = {
  s1_p1: "supported",
  s1_p2: "supported",
  s1: "supported",
  overall: "supported",
};
export function localFixture() {
  const calls: string[] = [];
  const packets: unknown[] = [];
  const schemas: string[][] = [];
  const data = {
    digest: "4310275f6cc70ead50de05572c74f4fd0abff2037fa9aeabce0358f38853a659",
    remote: false,
    change: undefined as undefined | (() => void),
    review: undefined as unknown,
    point: { text: draft.point.text, via: draft.point.ids },
    edit: {
      focus: "Possible cause of higher inlet recordings",
      text: draft.point.text,
    } as unknown,
    outline: {
      a_focus: "Private editorial focus",
      b_limit: "Private editorial qualification",
    } as unknown,
  };
  const transport: typeof fetch = async (url, init) => {
    const body = JSON.parse(String(init?.body ?? "{}"));
    if (
      init?.redirect !== "error" ||
      new Headers(init.headers).has("authorization")
    )
      throw Error("Unexpected model request");
    if (String(url) === localRoot + "/api/tags")
      return Response.json({
        models: [{ name: qwenModel, digest: data.digest }],
      });
    if (body.model !== qwenModel) throw Error("Unexpected model");
    if (String(url) === localRoot + "/api/show")
      return Response.json({
        model_info: { "general.architecture": "qwen35" },
        remote_model: data.remote ? "other" : undefined,
      });
    if (String(url) !== localRoot + "/api/chat")
      throw Error("Unexpected endpoint");
    const keys: string[] = body.format.required;
    const review = keys.includes("overall");
    const essence = keys.includes("point");
    const edit = keys.includes("focus") && keys.includes("text");
    const tokens = review
      ? keys.length === 1
        ? 90
        : 420
      : edit
        ? 180
        : essence
          ? 540
          : keys.length === 3
            ? 500
            : 920;
    if (
      body.options?.num_ctx !== 16384 ||
      body.options.num_predict !== tokens ||
      body.options.temperature !== 0 ||
      body.options.seed !== 52 ||
      body.think !== false ||
      body.stream !== false ||
      body.truncate !== false ||
      body.keep_alive !== "5m"
    )
      throw Error("Unexpected local model settings");
    if (essence)
      schemas.push(Object.keys(body.format.properties.point.properties).sort());
    packets.push(JSON.parse(body.messages[1].content));
    calls.push(
      review
        ? "review"
        : edit
          ? "edit"
          : essence
            ? "essence"
            : keys.length === 3
              ? "brief"
              : "understanding",
    );
    const value = review
      ? (data.review ?? Object.fromEntries(keys.map((k) => [k, "supported"])))
      : edit
        ? data.edit
        : essence
          ? { ...(data.outline as object), point: data.point }
          : Object.fromEntries(
              keys.map((k) => [
                k,
                draft[k.replace(/^[a-f]_/, "") as keyof typeof draft],
              ]),
            );
    if (!review) data.change?.();
    return Response.json({
      model: qwenModel,
      done: true,
      done_reason: "stop",
      prompt_eval_count: 207,
      message: { content: JSON.stringify(value) },
    });
  };
  return { transport, data, calls, packets, schemas };
}
