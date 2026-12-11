export const COUNCIL_RECIPE = String.raw`export const meta = {
  name: "council",
  description: "Two to four advisors answer one question alone, then a judge weighs their answers and recommends one course.",
};
const given = args === null || typeof args !== "object" ? {} : args;
const advisors = Array.isArray(given.advisors) ? given.advisors : [null, null];
if (advisors.length < 2 || advisors.length > 4 || !advisors.every((model) => model === null || typeof model === "string")) {
  throw new Error("council takes args.advisors: two to four model specs, or null for the first listed model; leave it out for two advisors");
}
if (typeof given.question !== "string" || given.question.trim() === "") {
  throw new Error("council needs args.question: the decision the advisors answer");
}
const judge = typeof given.judge === "string" ? given.judge : null;
const brief = "Question: " + given.question + "\nScope: " + (typeof given.scope === "string" ? given.scope : "as the question states");
phase("Reports");
const reports = await parallel(advisors.map((model, index) => () =>
  agent(brief + "\n\nYou are advisor " + (index + 1) + " of " + advisors.length + ". Work alone and only read. Answer in under 600 words: a recommendation, the evidence for it with sources, the risks, your confidence, and what would change your mind.", { label: "Advisor " + (index + 1), model })
));
if (reports.filter((report) => report !== null).length < 2) {
  log("Fewer than two advisors answered, so the council gives no verdict.");
  return { reports, verdict: null };
}
phase("Verdict");
const verdict = await agent(brief + "\n\nThese are independent advisor reports, numbered. Say where they agree, where they disagree and whose evidence is stronger, then recommend one course and name what only the owner can decide.\n\n" + reports.map((report, index) => "Advisor " + (index + 1) + ":\n" + (report === null ? "(no answer)" : report)).join("\n\n"), { label: "Verdict", model: judge });
return { reports, verdict };
`;
