import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, writeFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const cli=process.env.WANNA_TEST_CLI ?? fileURLToPath(new URL('../dist/cli.js',import.meta.url));
test('default offline scan reports TS and Python symbols, stable identities, and dynamic limits',t=>{
 const root=mkdtempSync(join(tmpdir(),'wanna-symbols-'));t.after(()=>rmSync(root,{force:true,recursive:true}));
 const ts='function run() { function helper() {}\n return helper(); }\n';
 writeFileSync(join(root,'main.ts'),ts);
 writeFileSync(join(root,'game.py'),'def _private():\n    def inner():\n        pass\n    return getattr(player, action)()\n');
 writeFileSync(join(root,'other.rs'),'fn task() {}');
 writeFileSync(join(root,'feature.gleam'),'pub fn feature() { Nil }');
 writeFileSync(join(root,'scope.ts'),"if (condition) { function branch() {} }\nfunction typed(x: 'a b') {}\n");
 writeFileSync(join(root,'broken.ts'),'function visible() {}\nconst = ;');
 function scan(...args){const result=spawnSync(process.execPath,[cli,'scan','--root',root,'--json',...args],{encoding:'utf8'});assert.equal(result.status,0,result.stderr||result.stdout);return JSON.parse(result.stdout);}
 const first=scan();
 const named=(report,name)=>report.subjects.find(s=>s.name===name);
 const has=(report,code,id)=>report.diagnostics.some(d=>d.code===code&&d.subject===id);
 for(const name of ['run','helper','_private','inner']){
  const symbol=named(first,name);assert.ok(symbol,`${name} not found`);assert.ok(symbol.line>=1&&symbol.column>=1);assert.equal(has(first,'W110',symbol.id),true);
 }
 assert.ok(first.diagnostics.some(d=>d.code==='W100'&&d.reason==='dynamic_binding'));
 assert.ok(first.diagnostics.some(d=>d.code==='W100'&&d.reason==='unsupported_language'));
 assert.ok(first.diagnostics.some(d=>d.code==='W100'&&d.reason==='syntax_recovery'));
 assert.equal(has(first,'W110',named(first,'visible').id),true);
 assert.equal(first.symbolDiscovery.mode,'syntax');
 const gleam=first.subjects.find(s=>s.path==='feature.gleam');assert.ok(first.symbolDiscovery.limits.some(l=>l.subject===gleam.id));
 assert.equal(named(first,'branch'),undefined);
 writeFileSync(join(root,'scope.ts'),"if (condition) { function branch() {} }\nfunction typed(x: 'ab') {}\n");
 assert.notEqual(named(scan(),'typed').id,named(first,'typed').id);
 writeFileSync(join(root,'main.ts'),'\n'+ts);const second=scan();const run=named(second,'run');assert.equal(run.id,named(first,'run').id);assert.equal(run.line,2);
 mkdirSync(join(root,'.wanna'));writeFileSync(join(root,'.wanna','policy.json'),JSON.stringify({sources:{'@policy.run':{kind:'policy',scope:'workspace'}}}));
 writeFileSync(join(root,'.wanna','app.war'),`decision run in ${run.id} { require goal: "run command"; source policy(@policy.run); }`);
 const third=scan();assert.equal(has(third,'W110',run.id),false);assert.equal(has(third,'W110',named(third,'helper').id),true);assert.equal(has(third,'W110',named(third,'inner').id),true);
 // Explicitly retains the original file-only scan path.
 rmSync(join(root,'.wanna','app.war'));assert.ok(scan('--files-only').subjects.every(s=>s.kind==='file'));
});
