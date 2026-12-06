const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { execFileSync } = require("node:child_process");

const html = process.env.GANTT_BASE
  ? execFileSync("git", ["show", process.env.GANTT_BASE + ":index.html"], { encoding: "utf8" })
  : fs.readFileSync("index.html", "utf8");
const js = html.slice(html.indexOf("<script>") + 8, html.lastIndexOf("</script>"));
const context = vm.createContext({
  document: { querySelector: () => ({ value: "fixture-token" }) },
  localStorage: { getItem: () => null }
});
vm.runInContext(js.slice(0, js.indexOf('// Controles\n'.trim())), Object.assign(context, {
  window: { addEventListener() {} },
  document: {
    querySelector: () => ({ value: "fixture-token" }),
    querySelectorAll: () => [],
    addEventListener() {}
  }
}));
const run = source => vm.runInContext(source, context);

test("a task without a due date occupies exactly one day", () => {
  assert.equal(run(`dayNum(buildData([{number: 1, title: "Test", created_at: "2026-01-05T12:00:00Z", state: "open"}]).tasks[0].end_date) - dayNum(parseYMD("2026-01-05"))`), 1);
});

test("invalid dates and progress above 100 do not distort the timeline", () => {
  assert.equal(run(`parseDateLine("GanttStart: 2026-02-31", "GanttStart")`), null);
  assert.equal(run(`parseProgress("Progreso: 180%", "open")`), 100);
});

test("planning dependent moves leaves live dates untouched", () => {
  run(`
    var successor = { id: "2", start_date: parseYMD("2026-01-06"), end_date: parseYMD("2026-01-08"), inclusiveEnd: parseYMD("2026-01-07") };
    var gantt = {
      getTask: () => successor,
      getLinks: () => [{source: "1", target: "2", type: "0"}],
      updateTask() {},
      hasChild: () => false
    };
    var moves = computeAutoMove({ id: "1" }, parseYMD("2026-01-08"));
  `);
  assert.equal(run("fmtDate(moves[0].newStart)"), "2026-01-09");
  assert.equal(run("fmtDate(successor.start_date)"), "2026-01-06");
});

test("a network failure returns to the caller so it can revert the edit", async () => {
  context.fetch = async () => { throw Error("Offline"); };
  assert.equal(await run(`patchIssueBody({id: "1"}, "new body")`), false);
  assert.equal(run("isSaving"), false);
});
