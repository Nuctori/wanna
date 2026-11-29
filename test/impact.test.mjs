import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {generateKeyPairSync,sign} from 'node:crypto';
const cli=process.env.WANNA_TEST_CLI??fileURLToPath(new URL('../dist/cli.js',import.meta.url));
test('check summary uses observed changes and registered verification dependencies',t=>{
 const root=mkdtempSync(join(tmpdir(),'wanna-impact-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 for(const dir of ['Assets','ProjectSettings','.wanna'])mkdirSync(join(root,dir));
 const put=(path,text)=>writeFileSync(join(root,path),typeof text==='string'?text:JSON.stringify(text));
 put('ProjectSettings/ProjectVersion.txt','version');put('Assets/Other.cs','class Other {}');
 const filesOnly=run(0,'scan','--inventory','--files-only');assert.equal(filesOnly.coverage.observationStatus,'partial');assert.equal(filesOnly.coverage.fileInventoryStatus,'complete');assert.ok(filesOnly.coverage.reasons.includes('symbol_discovery_disabled'));
 const wire=(method)=>put('Assets/Panel.prefab',`%YAML 1.1\n--- !u!114 &40\nMonoBehaviour:\n  m_OnClick:\n    m_PersistentCalls:\n      m_Calls:\n      - m_Target: {fileID: 55}\n        m_TargetAssemblyTypeName: UI.Panel, Game\n        m_MethodName: ${method}\n        m_CallState: 2\n`);
 const key=generateKeyPairSync('ed25519');
 function run(status,...args){const r=spawnSync(process.execPath,[cli,...args,'--root',root,'--json'],{encoding:'utf8'});assert.equal(r.status,status,r.stdout||r.stderr);return JSON.parse(r.stdout);}
 wire('CompleteQuest');const prior=run(0,'scan');const e=prior.unity.events[0];const other=prior.subjects.find(s=>s.path==='Assets/Other.cs'&&s.kind==='file');
 const compact=run(0,'scan','--inventory');assert.ok(!Object.hasOwn(compact,'diagnostics'));assert.equal(compact.revision,prior.revision);
 assert.equal(compact.coverage.observationStatus,'partial');
 const outside=mkdtempSync(join(tmpdir(),'wanna-baseline-'));t.after(()=>rmSync(outside,{recursive:true,force:true}));
 const baseline=join(outside,'before.json');
 const exported=spawnSync(process.execPath,[cli,'scan','--inventory','--root',root],{encoding:'utf8'});assert.equal(exported.status,0);assert.equal(exported.stdout.trim().split('\n').length,1);writeFileSync(baseline,exported.stdout);
 const unchanged=run(0,'check','--compare',baseline,'--summary');assert.equal(unchanged.impact.status,'partial');assert.equal(unchanged.impact.changedCount,0);
 put('.wanna/baseline.json',prior);assert.equal(run(0,'check','--compare','.wanna/baseline.json','--summary').impact.status,'partial');
 put('.wanna/baseline.json',compact);
 const check=(...args)=>run(0,'check','--compare','.wanna/baseline.json',...args).impact;
 wire('Other');const empty=check();assert.equal(empty.observations[0].before.method,'CompleteQuest');assert.equal(empty.observations[0].after.method,'Other');assert.equal(empty.observations[0].evidence,'static');assert.deepEqual(empty.observations[0].checks,[]);
 put('.wanna/main.war',`decision panel in ${e.id} { require binding: "button invokes the reviewed callback"; source policy(@policy.panel); }\ndecision other in ${other.id} { require behavior: "other behavior"; source policy(@policy.panel); }\nevidence editor for @panel.binding { kind test; subject ${e.id}; via @test.editor; }`);
 put('.wanna/policy.json',{sources:{'@policy.panel':{kind:'policy',scope:'workspace'}},providers:{ci:{via:['@test.editor'],kinds:['test'],scopes:['workspace'],inputs:[]}},receiptKeys:{ci:key.publicKey.export({type:'spki',format:'pem'})}});
 const receipt=(digest)=>{const payload=JSON.stringify({schemaVersion:'1.0',project:'workspace',id:'test',provider:'ci',evidenceRef:'@editor',subject:e.id,scope:'workspace',inputs:[{id:e.id,digest}],outcome:'pass',artifactRef:'editor:run'});put('.wanna/test.jsonl',{payload,signature:sign(null,Buffer.from(payload),key.privateKey).toString('base64')});};
 receipt(e.digest);const gap=check('--receipts','.wanna/test.jsonl');assert.deepEqual(gap.openChecks.map(x=>[x.claim,x.reason,x.checks]),[['@panel.binding','stale_input',['@test.editor']]]);
 const compactImpact=run(0,'check','--compare','.wanna/baseline.json','--summary','--receipts','.wanna/test.jsonl');assert.deepEqual(compactImpact.impact,gap);assert.ok(!Object.hasOwn(compactImpact,'subjects'));
 receipt(empty.observations[0].after.digest);assert.deepEqual(check('--receipts','.wanna/test.jsonl').openChecks,[]);
 wire('CompleteQuest');put('Assets/Other.cs','class Other { int x; }');const unrelated=check();assert.ok(unrelated.openChecks.every(x=>x.claim!=='@panel.binding'));assert.deepEqual(unrelated.changedPaths,['Assets/Other.cs']);
 const missing=run(0,'check','--base','missing-ref','--summary');assert.equal(missing.impact.status,'unavailable');assert.equal(missing.impact.changedCount,null);
 put('.wanna/snapshot.json',{schemaVersion:'1.0',project:'workspace',revision:'head',scopes:[],subjects:[],edges:[],capabilities:[]});
 put('.wanna/change.json',{schemaVersion:'1.0',project:'workspace',base:'base',head:'head',changedSubjects:[],choices:[]});
 rmSync(join(root,'.wanna','main.war'));
 const external=run(0,'check','--snapshot','.wanna/snapshot.json','--change','.wanna/change.json','--summary').impact;
 assert.equal(external.status,'partial');assert.equal(external.source,'declared');assert.equal(external.coverage.after.observationStatus,'unknown');
 const incomplete={...compact,coverage:{...compact.coverage,fileInventoryStatus:'partial',observationStatus:'complete'}};
 put('.wanna/baseline.json',incomplete);assert.equal(run(0,'check','--compare','.wanna/baseline.json','--summary').impact.status,'partial');
 put('notes.md','outside Unity observation scope');
 const trusted=join(outside,'trusted');mkdirSync(join(trusted,'.wanna'),{recursive:true});
 const decision=`decision notes in @file.p${Buffer.from('notes.md').toString('hex')} { require behavior: "keep notes"; source policy(@policy.panel); }`;
 for(const [severity,status] of [['warning',0],['error',1]]){
  const policy={sources:{'@policy.panel':{kind:'policy',scope:'workspace'}},severity:{W300:severity}};
  put('.wanna/main.war',decision);put('.wanna/policy.json',policy);
  writeFileSync(join(trusted,'.wanna','main.war'),decision);writeFileSync(join(trusted,'.wanna','policy.json'),JSON.stringify(policy));
  run(status,'check','--baseline-dir',trusted);run(status,'check','--baseline-dir',trusted,'--compare',baseline,'--summary');
 }
 put('.wanna/main.war',decision.replace('keep notes','changed notes'));run(2,'check','--baseline-dir',trusted);run(2,'check','--baseline-dir',trusted,'--compare',baseline,'--summary');
 rmSync(join(root,'.wanna','main.war'));put('.wanna/policy.json',{});
 const {coverage,...legacy}=compact;put('.wanna/baseline.json',legacy);assert.equal(check().coverage.before.observationStatus,'unknown');
 for(const field of ['observationStatus','fileInventoryStatus'])for(const value of [['complete'],null,'invalid']){
  put('.wanna/baseline.json',{...compact,coverage:{...compact.coverage,[field]:value}});
  assert.equal(run(2,'check','--compare','.wanna/baseline.json','--summary').diagnostics[0].code,'E001');
 }
 const {fileInventoryStatus,...oldCoverage}=coverage;
 put('.wanna/baseline.json',{...compact,coverage:oldCoverage});assert.equal(check().coverage.before.fileInventoryStatus,'unknown');
 put('.wanna/baseline.json',{...prior,project:'different'});assert.equal(run(2,'check','--compare','.wanna/baseline.json').exitCode,2);
});
