import {test} from "node:test";
import assert from "node:assert/strict";
import {leaders,requestFor,signalRows,research} from "../src/research.js";
import "../src/model.js";
import "../src/icp.js";
const {evaluate} = globalThis.LinkedXFit;
const {isFeed} = globalThis.LinkedXModel;
const company={id:"91",employees:90,industry:"Software",revenueUsd:8e6,hq:"Seattle, WA"};
const r={status:"sized",company,person:{title:"VP, Sales"}};

test("ICP fields combine with AND, alternatives with OR, and absent or ambiguous facts stay unconfirmed",()=>{
 const p={min:"50",max:"90",revMin:"8",revMax:"10",titles:"Operations, Sales",level:"VP",industries:"Software",places:"Seattle"};
 assert.equal(evaluate(p,r).fits,true);
 assert.equal(evaluate(p,{...r,person:null}).fits,false);
 assert.equal(evaluate({...p,revMin:"9"},r).fits,false);
 assert.equal(evaluate(p,{...r,company:{...company,matchAmbiguous:true}}).fits,false);
 assert.equal(evaluate({},r).fits,false);
 assert.equal(evaluate({min:"1",industries:"Finance"},r).score,50);
});

test("only filter home, searches, explore, lists and the local demo",()=>{
 for (const path of ["/name/status/1","/search/status/2","/name","/messages","/i/listsomething","/homework"]) assert.equal(isFeed(path),false);
 for (const path of ["/home","/search","/explore","/i/lists/123","/demo/"]) assert.equal(isFeed(path),true);
});

test("research requires a declared company filter and all mandatory inputs",async()=>{
 const tool={name:"search_scoops",inputSchema:{properties:{companyIdList:{type:"array",items:{type:"integer"}},userIntent:{},pageSize:{maximum:3}}}};
 const args=requestFor(tool,company,"news");
 assert.deepEqual(args.companyIdList,[91]);
 assert.equal(args.pageSize,3);
 tool.inputSchema.required=["topic"];
 assert.equal(requestFor(tool,company,"news"),null);
 assert.deepEqual(await research({listTools:async()=>[]},company,"growth"),{unavailable:true});
 assert.equal(requestFor({name:"search_contacts",inputSchema:{properties:{}}},company,"leaders"),null);
});

test("executives and signals stay scoped to a company without contact details",()=>{
 const rows=leaders([{companyId:"91",name:"Sam",title:"VP of Sales",email:"private"},{companyId:"92",name:"Lee",title:"CEO"}],company);
 assert.deepEqual(rows,[{name:"Sam",title:"VP of Sales"}]);
 const signals=signalRows({data:[{attributes:{companyId:91,topicName:"Software",intentScore:84}},{companyId:99,topicName:"Wrong"}]},"91","intent");
 assert.deepEqual(signals,[{title:"Software",detail:"Score 84"}]);
});

test("a compatible company signal tool receives one scoped request",async()=>{
 const api={
   async listTools(){return [{name:"enrich_company_signals",inputSchema:{properties:{companies:{type:"array",items:{properties:{companyId:{type:"string"}}}}},required:["companies"]}}]},
   async queryCompany(name,args,c,kind){
    assert.equal(name,"enrich_company_signals");
    assert.deepEqual(args,{companies:[{companyId:"91"}]});
    return signalRows({data:[{companyId:c.id,signalName:"Headcount growth",description:"Hiring in sales"}]},c.id,kind);
   }
 };
 const report=await research(api,company,"growth");
 assert.equal(report.rows[0].title,"Headcount growth");
 assert.equal(report.rows[0].detail,"Hiring in sales");
});
