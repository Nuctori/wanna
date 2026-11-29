import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const cli = process.env.WANNA_TEST_CLI ?? fileURLToPath(new URL('../dist/cli.js', import.meta.url));
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'wanna-test-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  await writeFile(join(root,'play.js'),'export const play = true;\n');
  return root;
}
function run(root, ...args) {return spawnSync(process.execPath,[cli,...args,'--root',root,'--json'],{encoding:'utf8'});}
function report(r,status) {assert.equal(r.status,status,r.stderr || r.stdout);return JSON.parse(r.stdout);}
test('zero-config scan accounts for debt, without blocking',async t=>{
 const root=await fixture(t);const a=report(run(root,'scan'),0);assert.equal(a.coverage.discovered,1);assert.ok(a.diagnostics.some(d=>d.code==='W110'));
 assert.deepEqual(a,report(run(root,'scan'),0));
});
test('unknown explanation and mutually exclusive baselines return structured input errors',async t=>{
  const root=await fixture(t);
  const unknown=report(run(root,'explain','W300-nonexistent'),2);
  assert.equal(unknown.diagnostics[0].code,'E001');assert.match(unknown.diagnostics[0].facts[0],/diagnostic not found/);
  const conflict=report(run(root,'check','--base','HEAD','--protected-base','--baseline-dir','unused'),2);
  assert.equal(conflict.diagnostics[0].code,'E001');assert.match(conflict.diagnostics[0].facts[0],/excludes --baseline-dir/);
});
test('bad declaration fails closed',async t=>{
 const root=await fixture(t);await mkdir(join(root,'.wanna'));await writeFile(join(root,'.wanna','bad.war'),'decision broken {');const a=report(run(root,'check'),2);assert.ok(a.diagnostics.some(d=>d.code.startsWith('E0')));
});
test('trusted decision binds file, missing runtime evidence does not imply violation',async t=>{
 const root=await fixture(t);await mkdir(join(root,'.wanna'));
 const a=report(run(root,'scan'),0);const id=a.subjects[0].id;
 await writeFile(join(root,'.wanna','play.war'),`decision play in ${id} { require timing: "two seconds"; source policy(@policy.play); }`);
 await writeFile(join(root,'.wanna','policy.json'),JSON.stringify({sources:{'@policy.play':{kind:'policy',scope:'workspace'}}}));
 const b=report(run(root,'check'),0);assert.equal(b.coverage.direct,1);assert.ok(b.diagnostics.some(d=>d.code==='W300'));assert.ok(!b.diagnostics.some(d=>d.code==='W400'));
});
