import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { AnswerChecks, aliases, type Plan } from "../../collector/answers.mts";
import { Collector } from "../../collector/collector.mts";
import { readConfig } from "../../collector/config.mts";
import type { Row } from "../../collector/readers.mts";
import { SnapshotKeeper } from "@/server/keepers";
import { stateOf } from "@/lib/state";
const hour=3_600_000;
const plan: Plan = { url:"https://probe.invalid/chat/completions", key:randomUUID(), paid:false, aliases: aliases([
  {node:"ninerouter/combo/other",route:"other",cost:"metered"}, {node:"archestra/agent/check",route:"check",cost:"free"},
]) };
const rows: Row[] = [{id:"ninerouter/combo/other",kind:"model",state:"ok"},{id:"archestra/agent/check",kind:"agent",state:"ok"}];
afterEach(() => vi.unstubAllGlobals());

it("checks a real agent reply first, caps the request and never spends for a metered route by default",async()=>{
  const now=Date.now(); const c=new AnswerChecks(); const fn=vi.fn(async (_url:string,init:RequestInit)=>{
    const body=JSON.parse(String(init.body));
    expect(body).toMatchObject({model:"check",max_tokens:8,tool_choice:"none",store:false});
    return Response.json({agent_id:"check",choices:[{message:{role:"assistant",content:body.messages[0].content.split(": ")[1]}}]});
  });vi.stubGlobal("fetch",fn);
  await c.tick({...plan,paid:true},rows,now,()=>true);
  expect(c.project(rows[1]!,now).answerCheck?.outcome).toBe("answered");
  await c.tick({...plan,paid:true},rows,now+899999,()=>true);await c.tick(plan,rows,now+hour,()=>true);
  expect(fn).toHaveBeenCalledTimes(1);expect(c.project(rows[1]!,now+37*hour).answerCheck?.outcome).toBe("pending");
});
it("an empty model answer is a real incident in the collector and stays rate limited across a restart",async()=>{
  const dir=mkdtempSync(join(tmpdir(),"ans-"));const id="ninerouter/model/test";
  try {
    const config=readConfig({COLLECTOR_READ_KEY:randomUUID(),STATE_DIRECTORY:dir,NINEROUTER_URL:"https://models.invalid",NINEROUTER_KEY:randomUUID()});
    config.probes={...plan,aliases:[{node:id,route:"lab",cost:"free"}]};let calls=0;
    vi.stubGlobal("fetch",async (_url:string,init:RequestInit)=>{
      if(init.method==="GET")return Response.json({data:[{id:"lab",owned_by:"provider"}]});
      calls++;return Response.json({model:"lab",choices:[]});
    });
    const once=new Collector({...config,stateFile:null});await once.cycle();
    const selected=(JSON.parse(once.documents!.status).nodes as Row[]).find((n)=>n.id===id);
    expect(selected?.answerCheck?.outcome).toBe("pending");expect(calls).toBe(0);
    for (let i=0;i<2;i++) {
      const c=new Collector(config);await c.cycle();const keeper=new SnapshotKeeper();keeper.ingest(JSON.parse(c.documents!.status));
      expect(keeper.view().nodes.find((n)=>n.id===id)).toMatchObject({state:"blocked",blockedReason:expect.stringContaining("празен"),answerCheck:{outcome:"empty"}});
    }
    expect(calls).toBe(1);
  } finally {rmSync(dir,{recursive:true,force:true});}
});
it("a missing identity or an unconfirmed transport problem is not an outage; two failures are",async()=>{
  const now=Date.now();const c=new AnswerChecks();const agent=rows[1]!;
  vi.stubGlobal("fetch", async()=>Response.json({model:"check",choices:[]}));await c.tick(plan,rows,now,()=>true);
  expect(stateOf({...c.project(agent,now),observedAt:new Date(now).toISOString()},now)).toBe("unknown");
  vi.stubGlobal("fetch", async()=>Response.json({},{status:503}));
  await c.tick(plan,rows,now+24*hour,()=>true);expect(c.project(agent,now+24*hour).unproven).toBe(true);
  await c.tick(plan,rows,now+25*hour,()=>true);expect(c.project(agent,now+25*hour).state).toBe("blocked");
});
it("an unsupported or truncated reply is unknown, not a false incident",async()=>{
  const now=Date.now(),c=new AnswerChecks();const node=rows[1]!;
  vi.stubGlobal("fetch",async()=>Response.json({},{status:501}));
  await c.tick(plan,rows,now,()=>true);expect(c.project(node,now).answerCheck?.outcome).toBe("unavailable");
  vi.stubGlobal("fetch",async()=>Response.json({agent_id:"check",choices:[{finish_reason:"length",message:{role:"assistant",content:"OK"}}]}));
  await c.tick(plan,rows,now+24*hour,()=>true);expect(c.project(node,now+24*hour).answerCheck?.outcome).toBe("unavailable");
});
