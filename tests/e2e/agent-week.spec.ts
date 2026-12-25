import { test, expect } from "@playwright/test";
import { login, openProfile } from "./helpers";

test("#204: compare runs on a phone and open the matching profile without inventing costs", async ({ page }) => {
  await page.setViewportSize({width:375,height:812});
  await login(page);
  const base=await (await page.request.get("/api/status")).json();
  const nodeId="archestra/agent/a";
  const nodes=[...base.nodes,{id:nodeId,parentId:"archestra",kind:"agent",state:"ok",observedAt:base.serverNow,active:false,issues:0,label:"Седмичен агент"}];
  const weekly={table:"agent_reports",asOf:base.serverNow,complete:true,agents:[{nodeId,tasks:2,runs:3,done:2,failed:1,blocked:0,running:0,tokens:93,costUsd:null}]};
  await page.route("**/api/status*",r=>r.fulfill({json:{...base,nodes,weekly}}));
  await openProfile(page);await page.getByRole("button",{name:/Обнови сега/}).click();await page.keyboard.press("Escape");
  await page.locator('[data-node="archestra"]').click();
  const list=page.getByTestId("agents");await list.getByLabel(/Работа за 7 дни/).check();
  const search=list.getByLabel("Търси по име или роля");if(await search.count())await search.fill("Седмичен");
  const row=list.locator(`[data-agent="${nodeId}"]`);await expect(row).toContainText("Грешки: 1");await row.click();
  const report=page.getByTestId("agent-week");await expect(report).toContainText("Не се чете");await expect(report).toContainText("93");
  await report.scrollIntoViewIfNeeded();expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBe(0);
  await page.screenshot({path:"test-results/shots/weekly-375.png"});
});
