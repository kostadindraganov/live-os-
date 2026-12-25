import { expect, test } from "@playwright/test";
import { login, openProfile } from "./helpers";

test("#199: the agent panel reports an empty reply and a confirmed recovery", async ({ page }) => {
  await login(page);const initial=await (await page.request.get("/api/status")).json();let failed=true;
  await page.route("**/api/status*",(r)=>r.fulfill({json:{...initial,nodes:[...initial.nodes,{
    id:"archestra/agent/check",kind:"agent",parentId:"archestra",label:"Контролен агент",active:false,issues:0,observedAt:initial.serverNow,
    state:failed?"blocked":"ok",blockedReason:failed?"Контролната заявка върна празен отговор.":undefined,
    answerCheck:{at:initial.serverNow,outcome:failed?"empty":"answered"},
  }]}}));
  const refresh=async()=>{await openProfile(page);await page.getByRole("button",{name:/Обнови сега/}).click();await page.keyboard.press("Escape");};
  await refresh();await page.locator('[data-node="archestra"]').click();
  const agents=page.getByTestId("agents");await expect(agents).toBeVisible();
  const search = agents.getByLabel("Търси по име или роля"); if (await search.count()) await search.fill("Контролен");
  await agents.getByRole("button",{name:/Контролен агент/}).click();const panel=page.getByTestId("node-panel");
  await expect(panel).toContainText("Контролната заявка върна празен отговор.");
  await expect(panel).toContainText("Без потвърден отговор");failed=false;await refresh();
  await expect(panel).toContainText("Отговаря");await expect(panel).not.toContainText("празен отговор");
});
