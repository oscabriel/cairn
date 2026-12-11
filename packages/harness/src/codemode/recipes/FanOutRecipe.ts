export const FAN_OUT_RECIPE = String.raw`export const meta = {
  name: "fan-out",
  description: "One node for each of args.items doing args.task on it, then one node that sums up their answers.",
};
const given = args === null || typeof args !== "object" ? {} : args;
if (!Array.isArray(given.items) || given.items.length === 0) {
  throw new Error("fan-out needs args.items: a non-empty list of things to work on, such as paths or names");
}
if (typeof given.task !== "string" || given.task.trim() === "") {
  throw new Error("fan-out needs args.task: what each node does with its item");
}
const model = typeof given.model === "string" ? given.model : null;
phase("Items");
const answers = await pipeline(given.items, (item, _, index) =>
  agent(given.task + "\n\nYour item: " + String(item), { label: "Item " + (index + 1), model })
);
phase("Summary");
const summary = await agent("Sum up these answers, one for each item, for someone who will act on them, and say which items have no answer.\n\n" + answers.map((answer, index) => String(given.items[index]) + ": " + (answer === null ? "(no answer)" : answer)).join("\n\n"), { label: "Summary", model });
return { answers, summary };
`;
