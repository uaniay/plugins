import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderImpactGraphs } from './render-impact-graphs.mjs';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Script } from 'node:vm';

export const fixture = kind => ({
  kind, status:'complete', summary:'Synthetic example, not CRM evidence', gaps:[],
  repositories:[{repo:'example',projectPath:'/example',baseSha:'base',finalSha:'final',graphVersion:'final',versionStatus:'matched'}],
  queries:[{tool:'example-neighbors',projectPath:'/example',time:'2026-12-16',parameters:'direction=incoming',result:'synthetic fixture'}],
  nodes:[
    {id:'entry',kind:kind==='backend'?'api':'page',label:'Entry',repo:'example',location:'entry:1',changed:false,httpMethod:'GET',route:'/example'},
    {id:'middle',kind:kind==='backend'?'method':'feature',label:'Middle',repo:'example',location:'middle:2',changed:false},
    {id:'changed',kind:kind==='backend'?'method':'component',label:'Changed',repo:'example',location:'changed:3',changed:true},
  ],
  edges:[
    {id:'a',from:'entry',to:'middle',relation:'uses',origin:'extracted',sourceVerified:true,evidence:'entry:1'},
    {id:'b',from:'middle',to:'changed',relation:'calls',origin:'source',sourceVerified:true,evidence:'middle:2'},
  ],
  impacts:[{entryId:'entry',changedId:'changed',edgeIds:['a','b'],reason:'Return contract may affect entry',verification:'unverified',evidence:[]}],
});

test('both graph types expose entry, feature, directed path and evidence',()=>{
  const html=renderImpactGraphs([fixture('backend'),fixture('frontend')]);
  assert.match(html,/GET \/example/);assert.match(html,/Entry → Middle → Changed/);assert.match(html,/feature/);assert.match(html,/unverified/);
  assert.match(html,/data-impact-target="impact-1-node-2"/);assert.equal((html.match(/<svg /g)||[]).length,2);
});
test('rejects broken, reversed and dangling evidence paths',()=>{
  for(const mutate of [g=>g.edges[0].from='missing',g=>g.impacts[0].edgeIds.reverse(),g=>g.impacts[0].changedId='entry',g=>g.nodes.push({...g.nodes[0]})]){
    const g=fixture('backend');mutate(g);assert.throws(()=>renderImpactGraphs([g]));
  }
});
test('no claims of completeness with unknown version, gaps or untraced changes',()=>{
  for(const mutate of [g=>g.repositories[0].versionStatus='unknown',g=>g.gaps.push('cut off'),g=>g.impacts=[]]){
    const g=fixture('backend');mutate(g);assert.throws(()=>renderImpactGraphs([g]));
  }
});
test('frontend requires a concrete feature; passed requires executed evidence',()=>{
  const g=fixture('frontend');g.nodes[1].kind='component';assert.throws(()=>renderImpactGraphs([g]));
  const b=fixture('backend');b.impacts[0].verification='passed';assert.throws(()=>renderImpactGraphs([b]));
});
test('partial empty graph and legacy input explicitly disclose uncertainty',()=>{
  const g=fixture('backend');Object.assign(g,{status:'unavailable',nodes:[],edges:[],impacts:[],gaps:['MCP unavailable']});
  assert.match(renderImpactGraphs([g]),/MCP unavailable/);assert.match(renderImpactGraphs(undefined),/未完成确认/);
});
test('cycles and shared callers render without recursion and retain all paths',()=>{
  const g=fixture('backend');g.edges.push({id:'cycle',from:'changed',to:'middle',relation:'calls',origin:'inferred',sourceVerified:false,evidence:'unresolved'});
  g.nodes.push({...g.nodes[0],id:'second',route:'/second'});g.edges.push({...g.edges[0],id:'second-edge',from:'second'});
  g.impacts.push({...g.impacts[0],entryId:'second',edgeIds:['second-edge','b']});
  assert.match(renderImpactGraphs([g]),/2 个候选 API/);
});
test('escapes untrusted labels and redacts credentials in graph and details',()=>{
  const g=fixture('backend');g.nodes[2].label='</text><script>alert(1)</script> Bearer abcdefghijkl afp_testsecret';
  const html=renderImpactGraphs([g]);assert.ok(!html.includes('<script>'));assert.ok(!html.includes('abcdefghijkl'));assert.ok(!html.includes('afp_testsecret'));assert.match(html,/&lt;script&gt;/);
});
test('oversized graphs fail explicitly rather than silently omit nodes',()=>{
  const g=fixture('backend');g.nodes=Array.from({length:81},(_,i)=>({...g.nodes[0],id:String(i)}));assert.throws(()=>renderImpactGraphs([g]),/budget/);
});
test('full builder emits one offline HTML with syntactically valid inline JS',()=>{
  const dir=mkdtempSync(join(tmpdir(),'delivery-svg-test-'));const input=join(dir,'input.json'), output=join(dir,'report.html');
  writeFileSync(input,JSON.stringify({title:'Synthetic SVG test',impactGraphs:[fixture('backend'),fixture('frontend')]}));
  execFileSync(process.execPath,[fileURLToPath(new URL('./build-delivery-report.mjs',import.meta.url)),'--input',input,'--output',output]);
  const html=readFileSync(output,'utf8');assert.ok(Buffer.byteLength(html)<8*1024*1024);assert.match(html,/API \/ 页面功能影响明细/);
  assert.ok(!/<script[^>]+src=|<link[^>]+href="https?:/i.test(html));
  for(const match of html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g))new Script(match[1]);
});
