import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync, sign } from 'node:crypto';
import { fileURLToPath } from 'node:url';
const cli=process.env.WANNA_TEST_CLI ?? fileURLToPath(new URL('../dist/cli.js',import.meta.url));
function setup(t){
 const dir=mkdtempSync(join(tmpdir(),'wanna-trust-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const current=join(dir,'candidate'),base=join(dir,'baseline');for(const d of [current,base])mkdirSync(join(d,'.wanna'),{recursive:true});
 writeFileSync(join(current,'app.js'),'a');
 const key=generateKeyPairSync('ed25519');
 const {subjects:[app]}=call(current,0,'scan');
 const policy={sources:{'@policy.app':{kind:'policy',scope:'workspace'}},providers:{ci:{via:['@test.app'],kinds:['test'],scopes:['workspace'],inputs:[app.id]}},receiptKeys:{ci:key.publicKey.export({type:'spki',format:'pem'})}};
 const declarations=`decision app in ${app.id} { require behavior: "runs"; source policy(@policy.app); }\nevidence e for @app.behavior { kind test; subject ${app.id}; via @test.app; }`;
 for(const d of [current,base]){writeFileSync(join(d,'.wanna','policy.json'),JSON.stringify(policy));writeFileSync(join(d,'.wanna','main.war'),declarations);}
 const receipt={schemaVersion:'1.0',project:'workspace',id:'1',provider:'ci',evidenceRef:'@e',subject:app.id,scope:'workspace',inputs:[{id:app.id,digest:app.digest}],outcome:'pass',artifactRef:'ci:run'};
 const path=join(current,'.wanna','run.jsonl');
 function writeReceipt(fields={},signed=true){const value={...receipt,...fields};const payload=JSON.stringify(value);writeFileSync(path,JSON.stringify(signed?{payload,signature:sign(null,Buffer.from(payload),key.privateKey).toString('base64')}:value)+'\n');}
 return {current,base,app,policy,writeReceipt,check:(code)=>call(current,code,'check','--baseline-dir',base,'--receipts','.wanna/run.jsonl')};
}
function call(root,code,...args){const r=spawnSync(process.execPath,[cli,...args,'--root',root,'--json'],{encoding:'utf8'});assert.equal(r.status,code,r.stderr||r.stdout);return JSON.parse(r.stdout);}
const has=(r,code)=>r.diagnostics.some(x=>x.code===code);
test('Git subprocess overrides permissive host transport and lazy-fetch settings',t=>{
 const s=setup(t);assert.equal(spawnSync('git',['-C',s.current,'init']).status,0);const path=join(s.current,'.wanna','git.trace');
 const r=spawnSync(process.execPath,[cli,'check','--root',s.current,'--base','missing','--json'],{encoding:'utf8',env:{...process.env,GIT_TRACE2_EVENT:path,GIT_TRACE2_ENV_VARS:'GIT_ALLOW_PROTOCOL,GIT_NO_LAZY_FETCH',GIT_ALLOW_PROTOCOL:'https',GIT_NO_LAZY_FETCH:'0'}});
 assert.equal(r.status,0,r.stdout||r.stderr);assert.equal(has(JSON.parse(r.stdout),'W100'),true);
 const rows=readFileSync(path,'utf8').trim().split(/\r?\n/).map(JSON.parse);
 assert.ok(rows.some(x=>x.param==='GIT_ALLOW_PROTOCOL'&&x.value===' '));assert.ok(rows.some(x=>x.param==='GIT_NO_LAZY_FETCH'&&x.value==='1'));
});
test('policy can block a missing Git baseline even though fallback is normally advisory',t=>{
 const s=setup(t);
 writeFileSync(join(s.current,'.wanna','policy.json'),JSON.stringify({...s.policy,severity:{W100:'error'}}));
 assert.equal(has(call(s.current,1,'check','--base','missing-base'),'W100'),true);
});
test('receipt envelope rejects unknown keys even with a valid signature',t=>{
 const s=setup(t);s.writeReceipt();const path=join(s.current,'.wanna','run.jsonl');
 const envelope=JSON.parse(readFileSync(path,'utf8'));writeFileSync(path,JSON.stringify({...envelope,unapproved:true}));
 assert.equal(has(s.check(2),'E001'),true);
});
test('protected baseline is loaded from the selected Git commit, never candidate policy',t=>{
 const s=setup(t);const g=(...a)=>{const r=spawnSync('git',['-C',s.current,...a],{encoding:'utf8'});assert.equal(r.status,0,r.stderr);return r.stdout.trim();};
 g('init');g('add','.');g('-c','user.name=wanna-test','-c','user.email=wanna@example.invalid','commit','-m','baseline');const base=g('rev-parse','HEAD');
 s.writeReceipt({outcome:'fail',counterexample:'stored observed failure'});
 assert.equal(has(call(s.current,1,'check','--base',base,'--protected-base','--receipts','.wanna/run.jsonl'),'W400'),true);
 writeFileSync(join(s.current,'.wanna','policy.json'),JSON.stringify({...s.policy,severity:{W400:'info'}}));
 assert.equal(has(call(s.current,2,'check','--base',base,'--protected-base','--receipts','.wanna/run.jsonl'),'E002'),true);
 assert.equal(has(call(s.current,2,'check','--base','missing-base','--protected-base'),'E001'),true);
});
test('protected baseline and change detection work from a nested project',t=>{
 const s=setup(t);const parent=join(s.current,'..');
 const g=(...a)=>{const r=spawnSync('git',['-C',parent,...a],{encoding:'utf8'});assert.equal(r.status,0,r.stderr);return r.stdout.trim();};
 g('init');g('add','candidate');g('-c','user.name=wanna-test','-c','user.email=wanna@example.invalid','commit','-m','nested baseline');
 writeFileSync(join(s.current,'app.js'),'modified');
 const report=call(s.current,0,'check','--base','HEAD','--protected-base');
 assert.ok(report.subjects.find(x=>x.path==='app.js').affected);
 assert.ok(has(report,'W300'));
});
test('signed evidence is accepted, unsigned evidence and stale receipts cannot close the obligation',t=>{
 const s=setup(t);s.writeReceipt();assert.equal(has(s.check(0),'W300'),false);
 s.writeReceipt({},false);let report=s.check(0);assert.equal(has(report,'W300'),true);assert.equal(has(report,'W100'),true);
 const path=join(s.current,'.wanna','run.jsonl');s.writeReceipt();const envelope=JSON.parse(readFileSync(path,'utf8'));envelope.payload=envelope.payload.replace('ci:run','ci:tampered');writeFileSync(path,JSON.stringify(envelope));
 assert.equal(has(s.check(0),'W300'),true);
 s.writeReceipt();writeFileSync(join(s.current,'app.js'),'changed');report=s.check(0);assert.equal(has(report,'W300'),true);
});
test('entry inventory change expires its receipt only, across cold and incremental checks',t=>{
 const s=setup(t);const snapshot=call(s.current,0,'scan');const id=s.app.id;
 const base={schemaVersion:'1.0',project:'workspace',revision:'r1',scopes:['workspace'],subjects:[s.app],edges:[],capabilities:[{scope:'workspace',coverage:'complete'}]};
 base.subjects=[{id,kind:'file',scope:'workspace',digest:s.app.digest,path:'app.js'},{id:'@file.unrelated',kind:'file',scope:'workspace',digest:'unchanged'}];
 const snapshotPath=join(s.current,'.wanna','snap.json');const changePath=join(s.current,'.wanna','change.json');
 const run=(...args)=>call(s.current,0,'check','--baseline-dir',s.base,'--receipts','.wanna/run.jsonl','--snapshot','.wanna/snap.json',...args);
 writeFileSync(snapshotPath,JSON.stringify(base));s.writeReceipt();assert.equal(has(run(),'W300'),false);assert.equal(snapshot.coverage.discovered,1);
 const head={...base,revision:'r2',subjects:[{...base.subjects[0],digest:'entries-public-and-admin'},base.subjects[1],{id:'@file.admin',kind:'entry',scope:'workspace',digest:'new-entry'}]};
 writeFileSync(snapshotPath,JSON.stringify(head));writeFileSync(changePath,JSON.stringify({schemaVersion:'1.0',project:'workspace',base:'r1',head:'r2',changedSubjects:[id,'@file.admin'],choices:[]}));
 const cold=run();assert.deepEqual(run(),cold);const incremental=run('--change','.wanna/change.json');
 const ids=r=>r.diagnostics.map(d=>d.id).sort();assert.deepEqual(ids(cold),ids(incremental));
 assert.ok(incremental.diagnostics.some(d=>d.code==='W300'&&d.reason==='stale_input'));assert.ok(!has(incremental,'W400'));assert.equal(incremental.subjects.find(x=>x.id==='@file.unrelated').affected,false);
 s.writeReceipt({inputs:[{id,digest:head.subjects[0].digest}]});assert.equal(has(run('--change','.wanna/change.json'),'W300'),false);
});
test('protected strict evidence policy rejects both stale and tampered receipts',t=>{
 const s=setup(t);for(const d of [s.current,s.base])writeFileSync(join(d,'.wanna','policy.json'),JSON.stringify({...s.policy,severity:{W300:'error'}}));
 s.writeReceipt();assert.equal(has(s.check(0),'W300'),false);
 s.writeReceipt({inputs:[{id:s.app.id,digest:'obsolete'}]});assert.ok(s.check(1).diagnostics.some(d=>d.code==='W300'&&d.reason==='stale_input'));
 s.writeReceipt();const path=join(s.current,'.wanna','run.jsonl');const envelope=JSON.parse(readFileSync(path,'utf8'));envelope.payload=envelope.payload.replace('ci:run','ci:invalid');writeFileSync(path,JSON.stringify(envelope));
 const report=s.check(1);assert.equal(has(report,'W300'),true);assert.equal(has(report,'W100'),true);
});
test('only a verified counterexample blocks; candidate may not lower protected policy',t=>{
 const s=setup(t);s.writeReceipt({outcome:'fail'});assert.equal(has(s.check(0),'W400'),false);
 s.writeReceipt({outcome:'fail',counterexample:'stored observed failure'});assert.equal(has(s.check(1),'W400'),true);
 writeFileSync(join(s.current,'.wanna','policy.json'),JSON.stringify({...s.policy,severity:{W400:'info'}}));assert.equal(has(s.check(2),'E002'),true);
});
