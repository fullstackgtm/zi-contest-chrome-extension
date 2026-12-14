// Local recording harness. The same worker and content scripts run against fictional fixtures.
let receive;
const changes = [];
const db = {settings:{mode:"sample",aiMatch:false,skin:true,me:{tier:"",kind:""},stageChosen:false}};
const local = {
  getKeys: async () => Object.keys(db),
  get: async key => structuredClone(key == null ? db : Object.fromEntries([].concat(key).map(k=>[k,db[k]]))),
  async set(patch) {
    Object.assign(db,structuredClone(patch));
    const diff = Object.fromEntries(Object.entries(patch).map(([k,newValue])=>[k,{newValue}]));
    changes.forEach(f=>f(diff,"local"));
  },
  async remove(k) { delete db[k]; changes.forEach(f=>f({[k]:{}},"local")); }
};
window.chrome ||= {};
Object.assign(window.chrome,{
  runtime:{id:"demo", onInstalled:{addListener(){}}, onMessage:{addListener(fn){receive ??= fn;}},
    sendMessage(msg,cb){
      if (msg.type==="auth:status") return cb({signedIn:false});
      if (!["settings:get","settings:set","size","person"].includes(msg.type)) return cb({error:"Available in the Chrome extension."});
      receive(msg,{tab:{id:1},url:location.href},cb);
    }},
  storage:{local,onChanged:{addListener(fn){changes.push(fn);}}}
});
for (const path of ["background","icp","content","ui","views","drawer","skin"]) await import("/src/"+path+".js");
