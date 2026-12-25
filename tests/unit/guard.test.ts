import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { checkLiveOS } from "../../ops/liveos-guard.mts";
import { collectorPulse } from "@/server/guard";
import type { StatusView } from "@/lib/contract";

afterEach(() => vi.unstubAllGlobals());
it("a responsive app or a new envelope cannot make an old or unavailable collector current", () => {
  const now = Date.now(), fresh = new Date(now).toISOString();
  const node = { id:"ops-scripts/script/live-os-collector", kind:"script", state:"ok", observedAt:fresh, lastUsedAt:fresh };
  const view = { mode:"live", source:{ state:"ok", generatedAt:fresh }, nodes:[node] } as StatusView;
  expect(collectorPulse(view,now)).toBe(now);
  expect(collectorPulse({...view,mode:"mock"},now)).toBeNull();
  node.lastUsedAt=new Date(now-180001).toISOString();expect(collectorPulse(view,now)).toBeNull();
});
it("keeps the independent collector result even when Live OS is down; old data fails separately",async()=>{
  const cfg={origin:"https://ui.invalid",collector:"https://reader.invalid",key:randomUUID()};
  let online=true;
  const read=vi.fn(async (url:string)=>url.endsWith("/api/guard")?Response.json({ok:true,observedAt:Date.now()-181000})
    : Response.json({ok:online||url.startsWith(cfg.collector)}));vi.stubGlobal("fetch",read);
  expect(await checkLiveOS(cfg)).toEqual({liveOS:true,collector:true,freshInDashboard:false});
  online=false;expect(await checkLiveOS(cfg)).toEqual({liveOS:false,collector:true,freshInDashboard:null});
});
