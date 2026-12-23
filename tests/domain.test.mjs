import test from "node:test";
import assert from "node:assert/strict";
import { configured, defaults, normalizeStatus, publicSettings, stats, pair, metricDefs, groupKey, grouped, safeSummary, estimate, canSend, safeError, secretKeys } from "../src/domain.ts";
const fixture=(seq=1,status="passed",proxy="direct")=>({id:"opaque-"+seq,seq,mode:"ptt",status,user:"私人对话",answer:"禁止导出",channels:{},group:{engine:"16k_zh",model:"NOT-EXPORTED",voice_type:101001,proxy},metrics:{},events:Object.entries({human_end:1000,asr_final:1320,model_req:1330,model_first:1580,tts_send:1690,tts_audio:1820,player_first:1860}).map(([name,ms])=>({name,ms}))});
test("计时取原始终点减起点，保留重叠，不将阶段相加",()=>{
  const r=fixture();assert.deepEqual(metricDefs.slice(0,4).map(([key])=>pair(r,key).value),[860,320,250,130]);
  assert.equal(pair(r,"tts_connect").value,undefined);assert.equal(pair(r,"local_play").value,40);
  r.events[0].name="released";assert.equal(pair(r,"stop_to_sound").start.name,"released");
  r.events[0].name="utterance";assert.equal(pair(r,"asr_final").start.name,"utterance");
});
test("分位数仅包含有效样本；取消、失效、其他代理与重置前样本剔除",()=>{
  const r=fixture(),rows=[r,fixture(2,"cancelled"),fixture(3,"failed"),fixture(4,"partial"),fixture(5,"passed","system")];
  const a=grouped(r,rows,0);assert.deepEqual(a.stats("asr_final"),{n:1,mean:320,p50:320,p95:320});
  assert.equal(a.failed,1);assert.equal(a.cancelled,1);assert.equal(a.partial,1);
  assert.equal(grouped(r,rows,1).passed.length,0);
  assert.deepEqual(stats([0,10,20,30,40,null,undefined,-1,Infinity]),{n:5,mean:20,p50:20,p95:40});
  assert.notEqual(groupKey(r),groupKey({...r,group:{...r.group,reused:true}}));
  assert.equal(normalizeStatus("failure"),"failed");
});
test("导出允许列表不含用户内容、日志、凭据或完整 URL",()=>{
  const r=fixture();r.events.push({name:"https://excluded.test?q=key",ms:0});r.events[0].requestId="no-export";
  r.error="sk-NOEXPORT";r.metrics["raw"]="no-export";r.group.session_id="private-id";
  const out=JSON.stringify(safeSummary([r]));
  assert.doesNotMatch(out,/noexport|no-export|private-id|禁止导出|私人对话|https|opaque|not-exported/i);
  assert.match(out,/stop_to_sound/);
  assert.doesNotMatch(safeError("https://excluded.test?a=secret / Bearer faketoken / secret_key=abcd"),/https|faketoken|abcd/i);
});
test("凭据只留下配置状态；标准 API 不强求 AppID，覆盖组不混拼",()=>{
  const s=publicSettings({...defaults,...Object.fromEntries(secretKeys.map(k=>[k,"fake-secret"]))});
  for(const k of secretKeys)assert.equal(s[k],undefined);
  assert.equal(configured("sentence",s),true);assert.equal(configured("realtime",s),false);
  assert.equal(configured("tts_basic",s,"http"),true);
  assert.equal(configured("tts_basic",s,"ws2"),false);
  s.app_id="1";s.asr_override=true;s.has_asr_secret_key=false;
  assert.equal(configured("sentence",s),false);
  assert.equal(configured("tts_basic",s,"ws2"),true);
});
test("上传预估独立区分本地样本、直播流、模型及合成字符",()=>{
  const selected=["file","flash","sentence","tts_basic","async","model"];
  const stat=estimate(selected,3000,{tts_basic:"你好！"},false,false);
  assert.equal(stat.audio,9);assert.equal(stat.count,6);assert.equal(stat.chars,3);assert.equal(stat.streamSeconds,0);
  assert.equal(estimate(selected,null,{}).count,3);assert.equal(estimate(selected,3000,{},true,true).audio,6);
  assert.equal(estimate(selected,3000,{},true,true).streamSeconds,30);
});
test("输入法、Shift+Enter、长按不误发",()=>{
  const e={key:"Enter",keyCode:13,isComposing:false,shiftKey:false,repeat:false};
  assert.equal(canSend(e),true);
  for(const patch of [{key:"x"},{keyCode:229},{isComposing:true},{shiftKey:true},{repeat:true}])assert.equal(canSend({...e,...patch}),false);
  assert.equal(canSend(e,true),false);
});
