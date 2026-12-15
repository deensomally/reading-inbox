import { readingPreview } from "./fixture.ts";
const site = await readingPreview("dist", true);
console.log(
  "Fictional preview with hand-written readings in a temporary library. Use a fresh browser profile.",
);
console.log("Open", site.url + "/#/subscriptions/inbox");
console.log(
  "Choose Connect browser and enter this disposable preview code",
  await site.code(),
);
console.log(
  "No model or real publisher requests. Press Ctrl+C to stop and remove the temporary service.",
);
const stop = () => {
  void site.close().then(() => process.exit(0));
};
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
