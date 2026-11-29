import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const cli=process.env.WANNA_TEST_CLI??fileURLToPath(new URL('../dist/cli.js',import.meta.url));
test('Unity root is discovered and rewired serialized events change the static observation',t=>{
 const root=mkdtempSync(join(tmpdir(),'wanna-unity-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const project=join(root,'repos','game');mkdirSync(join(project,'Assets'),{recursive:true});mkdirSync(join(project,'ProjectSettings'));writeFileSync(join(project,'ProjectSettings','ProjectVersion.txt'),'m_EditorVersion: 2022.3.0f1');
 writeFileSync(join(project,'Assets','Panel.cs'),'namespace UI { public class Panel { public void CompleteQuest() {} public void Other() {} } }');
 const prefab=join(project,'Assets','Panel.prefab');const write=(method,target='{fileID: 55}')=>writeFileSync(prefab,`%YAML 1.1\n--- !u!1 &55\nGameObject:\n  m_Name: WrongTarget\n--- !u!114 &40\nMonoBehaviour:\n  m_OnClick:\n    m_PersistentCalls:\n      m_Calls:\n      - m_Target: ${target}\n        m_TargetAssemblyTypeName: UI.Panel, Game\n        m_MethodName: ${method}\n        m_CallState: 2\n`);
 function scan(){const p=spawnSync(process.execPath,[cli,'scan','--root',root,'--json'],{encoding:'utf8'});assert.equal(p.status,0,p.stdout||p.stderr);return JSON.parse(p.stdout);}
 write('CompleteQuest');const a=scan();assert.equal(a.unity.root,'repos/game');assert.ok(a.subjects.some(s=>s.name==='CompleteQuest'&&s.kind==='method'));
 assert.equal(a.unity.events[0].method,'CompleteQuest');assert.equal(a.unity.events[0].evidence,'static');
 assert.ok(a.diagnostics.some(d=>d.reason==='unity_event_unverified'),'same-name C# method must not hide a dangling prefab fileID');
 write('Other');const b=scan();assert.equal(b.unity.events.length,a.unity.events.length);assert.equal(b.unity.events[0].method,'Other');assert.equal(b.unity.events[0].id,a.unity.events[0].id);assert.notEqual(b.unity.events[0].digest,a.unity.events[0].digest);
 assert.equal(b.subjects.find(s=>s.id===b.unity.events[0].id)?.digest,b.unity.events[0].digest);
 write('Other','{guid: 0123456789abcdef0123456789abcdef, fileID: 55, type: 3}');const reordered=scan();assert.equal(reordered.unity.events[0].method,'Other');assert.equal(reordered.unity.events[0].targetFileId,'55');
 write('Other','unsupported');const unknown=scan();assert.equal(unknown.unity.events.length,0);assert.ok(unknown.diagnostics.some(d=>d.reason==='unity_event_unverified'));
 const block=String.raw`m_Calls:`;
 for(const [value,warning] of [['[{ m_Target: {fileID: 55} }]',true],['[ ] # intentionally empty',false]]){
  writeFileSync(prefab,`%YAML 1.1\n--- !u!114 &40\nMonoBehaviour:\n  m_OnClick:\n    m_PersistentCalls:\n      ${block} ${value}\n`);
  const result=scan();assert.equal(result.unity.events.length,0);assert.equal(result.diagnostics.some(d=>d.reason==='unity_event_unverified'),warning);
 }
 write('MissingMethod');const missing=scan();assert.equal(missing.unity.events[0].binding,'unverified');assert.ok(missing.diagnostics.some(d=>d.code==='W100'&&d.reason==='unity_event_unverified'));
 writeFileSync(prefab,'\ufeff%YAML 1.1\n--- !u!114 &40\nMonoBehaviour:\n  m_PersistentCalls:\n    m_Calls:\n    - m_MethodName: Other\n\n      m_Target: {fileID: 55}\n      m_CallState: 1\n      m_TargetAssemblyTypeName: UI.Panel, Game\n    - m_Target: {fileID: 56}\n      m_TargetAssemblyTypeName: UI.Panel, Game\n      m_MethodName: CompleteQuest\n      m_CallState: 2\n');
 const events=scan().unity.events;assert.deepEqual(events.map(e=>[e.method,e.callState,e.line]),[['Other',1,6],['CompleteQuest',2,13]]);
 for(let i=0;i<300;i++)mkdirSync(join(root,'repos','Library',`${i}`),{recursive:true});
 assert.equal(scan().unity.root,'repos/game');
 mkdirSync(join(root,'deeper','nest','candidate'),{recursive:true});
 assert.ok(scan().diagnostics.some(d=>d.reason==='unity_search_depth'));
 const second=join(root,'repos','another');mkdirSync(join(second,'Assets'),{recursive:true});mkdirSync(join(second,'ProjectSettings'));writeFileSync(join(second,'ProjectSettings','ProjectVersion.txt'),'version');
 const ambiguous=spawnSync(process.execPath,[cli,'scan','--root',root,'--json'],{encoding:'utf8'});assert.equal(ambiguous.status,2);assert.match(JSON.parse(ambiguous.stdout).diagnostics[0].facts[0],/ambiguous/);
});
