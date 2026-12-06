const { test } = require("node:test");
const assert = require("node:assert/strict");
const { mkdirSync } = require("node:fs");
const { resolve } = require("node:path");
const { chromium } = require("playwright");

const root = "http://arca.test/";
const cdn = "https://cdn.jsdelivr.net/npm/dhtmlx-gantt@10.0.3/codebase/";
const issuesURL = "https://api.github.com/repos/JaredJomar/ARCA/issues";
const archives = process.env.GANTT_SCREENSHOTS;
const issue = (number, title, date, dep, user = "jared") => ({
  number, id: number + 500, title, state: "open",
  created_at: "2026-12-01T12:00:00Z",
  body: "GanttStart: " + date + (dep ? "\nDepende de: #" + dep : ""),
  assignees: [{ login: user }]
});

test("live Gantt on desktop and phone with simulated GitHub responses", { timeout: 45_000 }, async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors = [];
    const patches = [];
    let rejectPatch = false;
    let failNextList = false;
    const creationTokens = [];
    let issues = [issue(1, "Diseñar catálogo", "2026-12-02"), issue(2, "Integrar calendario", "2026-12-03", "1"), issue(3, "Validar filtros", "2026-12-04")];
    let hierarchy = { 3: [2] };
    page.on("pageerror", e => errors.push(e.message));
    await page.clock.setFixedTime(new Date("2026-12-03T16:00:00Z"));
    await page.route("**/*", async route => {
      const url = route.request().url();
      if (url === root || url === root + "shared.html") {
        await route.fulfill({ path: resolve(url === root ? "index.html" : "shared.html"), contentType: "text/html" });
      } else if (url === root + "subissues.json") {
        await route.fulfill({ json: hierarchy });
      } else if (url === cdn + "dhtmlxgantt.js" || url === cdn + "dhtmlxgantt.css") {
        if (process.env.GANTT_ASSETS) {
          await route.fulfill({ path: resolve(process.env.GANTT_ASSETS, url.slice(cdn.length)), contentType: url.endsWith(".css") ? "text/css" : "application/javascript" });
        } else {
          await route.continue();
        }
      } else if (url.startsWith(issuesURL + "?")) {
        if (failNextList) {
          failNextList = false;
          await route.fulfill({ status: 503 });
        } else if (route.request().headers().authorization !== "Bearer fixture-token") await route.fulfill({ status: 401 });
        else await route.fulfill({ json: issues });
      } else if (url === issuesURL && route.request().method() === "POST") {
        creationTokens.push(route.request().headers().authorization);
        const payload = route.request().postDataJSON();
        const item = { ...issue(issues.length + 1, payload.title), body: payload.body };
        issues.push(item);
        await route.fulfill({ status: 201, json: item });
      } else if (url.includes("/dependencies/blocked_by")) {
        await route.abort("failed");
      } else if (url.startsWith(issuesURL + "/") && route.request().method() === "PATCH") {
        patches.push({ url, body: route.request().postDataJSON(), auth: route.request().headers().authorization });
        if (rejectPatch) await route.abort("failed");
        else {
          const found = issues.find(i => i.number === Number(url.split("/").pop()));
          found.body = patches.at(-1).body.body;
          await route.fulfill({ json: found });
        }
      } else {
        await route.fulfill({ status: 404 });
      }
    });
    await page.goto(root);
    await page.getByLabel("Token de GitHub").fill("fixture-token");
    await page.getByLabel("Token de GitHub").press("Enter");
    await page.waitForFunction(() => gantt.isTaskExists("2") && !isLoading);
    assert.equal(await page.evaluate(() => String(gantt.getParent("2"))), "3");
    assert.equal(await page.getByRole("button", { name: "Semana" }).getAttribute("aria-pressed"), "true");
    if (archives) {
      mkdirSync(archives, { recursive: true });
      await page.screenshot({ path: resolve(archives, "arca-gantt-desktop.png") });
    }

    const search = page.getByLabel("Buscar tarea o número de issue");
    await search.fill("#999");
    await page.getByText("No hay tareas que coincidan con los filtros.").waitFor();
    await page.getByRole("button", { name: "Limpiar filtros" }).click();
    assert.equal(await page.locator("#ganttEmpty").isVisible(), false);
    await page.getByRole("button", { name: "Mes" }).click();
    assert.equal(await page.getByRole("button", { name: "Mes" }).getAttribute("aria-pressed"), "true");
    await page.getByRole("button", { name: "Gráfica", exact: true }).click();
    await page.getByRole("button", { name: "Hoy", exact: true }).click();
    assert.equal(await page.locator("#gantt_here").isVisible(), true);

    // An invalid replacement token must not overwrite a working session.
    await page.getByLabel("Token de GitHub").fill("invalid");
    await page.getByLabel("Token de GitHub").press("Enter");
    await page.getByText(/Token inválido o expirado/).waitFor();
    assert.equal(await page.evaluate(() => localStorage.getItem("arca_gantt_token")), "fixture-token");

    // Reversing a parent/child pair must not create a temporary cycle.
    hierarchy = { 1: [2] };
    await page.evaluate(() => checkForUpdates());
    assert.equal(await page.evaluate(() => String(gantt.getParent("2"))), "1");
    hierarchy = { 2: [1] };
    await page.evaluate(() => checkForUpdates());
    assert.equal(await page.evaluate(() => String(gantt.getParent("1"))), "2");
    assert.equal(await page.evaluate(() => String(gantt.getParent("2"))), "0");

    // A hierarchy-only refresh must move existing rows without losing the link.
    hierarchy = {};
    await page.evaluate(() => checkForUpdates());
    assert.equal(await page.evaluate(() => String(gantt.getParent("1"))), "0");
    issues = [issues[0], issue(2, "Integrar calendario", "2026-12-03", "1 (SS)", "ana"), issues[2]];
    await page.evaluate(() => checkForUpdates());
    assert.equal(await page.evaluate(() => String(gantt.getLink("l1_2").type)), "1");
    assert.equal(await page.locator('#fAssignee option[value="ana"]').count(), 1);

    // Reject a move after DHTMLX has applied it locally.
    rejectPatch = true;
    await page.evaluate(async () => {
      const task = gantt.getTask("1");
      gantt.callEvent("onBeforeTaskDrag", ["1", "move"]);
      task.start_date = parseYMD("2026-12-10");
      task.end_date = parseYMD("2026-12-11");
      await handleDateChange(task);
    });
    assert.equal(await page.evaluate(() => fmtDate(gantt.getTask("1").start_date)), "2026-12-02");
    assert.equal(patches.at(-1).auth, "Bearer fixture-token");
    assert.equal(await page.locator("#status.error").isVisible(), true);

    // Cancel an automatic successor move, then persist only the original task.
    rejectPatch = false;
    issues[1] = issue(2, "Integrar calendario", "2026-12-03", "1", "ana");
    await page.evaluate(() => checkForUpdates());
    await page.getByText("Plan y edición", { exact: true }).click();
    await page.getByLabel("Mover dependientes").check();
    page.once("dialog", dialog => dialog.dismiss());
    await page.evaluate(async () => {
      const task = gantt.getTask("1");
      gantt.callEvent("onBeforeTaskDrag", ["1", "move"]);
      task.start_date = parseYMD("2026-12-08");
      task.end_date = parseYMD("2026-12-09");
      await handleDateChange(task);
    });
    assert.equal(await page.evaluate(() => fmtDate(gantt.getTask("2").start_date)), "2026-12-03");
    assert.equal(patches.length, 2);
    assert.doesNotMatch(patches.at(-1).body.body, /^GanttDue:/m);

    // A successful create uses the active session even after a rejected replacement.
    const createFixture = async title => {
      await page.getByRole("button", { name: "Nueva tarea" }).click();
      await page.getByLabel("Título de la tarea").fill(title);
      await page.getByLabel("Inicio:").fill("2026-12-07");
      await page.getByLabel("Fin:").fill("2026-12-08");
      await page.getByRole("button", { name: "Crear issue" }).click();
    };
    await createFixture("Tarea nueva");
    await page.getByText("Creado #4 (Tarea nueva).", { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => gantt.isTaskExists("4")), true);
    assert.equal(await page.evaluate(() => gantt.getTask("1").type === "milestone"), false);
    assert.equal(await page.evaluate(() => gantt.getTask("1").duration), 1);
    assert.deepEqual(creationTokens, ["Bearer fixture-token"]);

    failNextList = true;
    await createFixture("Creada sin recarga");
    await page.getByText("Creado #5 (Creada sin recarga). No se pudo actualizar el Gantt.", { exact: true }).waitFor();

    // Undo and redo reflect the saved body even if GitHub's native relation is unavailable.
    await page.evaluate(() => gantt.addLink({ id: "l1_4", source: "1", target: "4", type: "0" }));
    await page.getByText(/Enlace guardado.*no se pudo sincronizar/).waitFor();
    await page.getByRole("button", { name: "Deshacer", exact: true }).click();
    await page.getByText(/Deshecho.*no se pudo sincronizar/).waitFor();
    assert.equal(await page.evaluate(() => gantt.isLinkExists("l1_4")), false);
    await page.getByRole("button", { name: "Rehacer", exact: true }).click();
    await page.getByText(/Rehecho.*no se pudo sincronizar/).waitFor();
    assert.equal(await page.evaluate(() => gantt.isLinkExists("l1_4")), true);
    await page.getByText("Plan y edición", { exact: true }).click();

    await page.setViewportSize({ width: 375, height: 812 });
    await page.waitForFunction(() => gantt.config.columns.length === 1);
    const tableWidth = await page.locator(".gantt_grid").evaluate(node => node.clientWidth);
    const timelineWidth = await page.locator(".gantt_task").evaluate(node => node.clientWidth);
    assert.ok(timelineWidth >= 160 && tableWidth >= 138, `table ${tableWidth}, timeline ${timelineWidth}`);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 375);
    if (archives) await page.screenshot({ path: resolve(archives, "arca-gantt-mobile.png"), fullPage: true });
    await page.getByRole("button", { name: "Borrar token" }).click();
    assert.equal(await page.locator("#gantt_here").isVisible(), false);
    assert.equal(await page.evaluate(() => localStorage.getItem("arca_gantt_token")), null);
    assert.deepEqual(errors, []);

    await page.goto(root + "shared.html");
    await page.waitForFunction(() => gantt.getTaskCount() > 0);
    assert.equal(await page.getByLabel("Token de GitHub").count(), 0);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
