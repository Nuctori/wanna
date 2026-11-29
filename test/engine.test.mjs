import test from 'node:test';
import assert from 'node:assert/strict';

import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const dist=process.env.WANNA_TEST_DIST;
const {evaluate}=await import(dist?pathToFileURL(join(dist,'engine.js')).href:'../dist/engine.js');
function run(input) {
  assert.equal(typeof evaluate, 'function', 'engine must export evaluate');
  return evaluate({mode:'check', declarations:[], snapshot, receipts:[], policy, ...input});
}
const subject = (id, scope = 'workspace') => ({id,kind:'file',scope,digest:`hash:${id}`});
const root = '@file.root', lib = '@file.lib', dep = '@file.dep', extra = '@file.extra';
const scope = 'workspace';
const snapshot = {schemaVersion:'1.0',project:'sample',revision:'head',scopes:[scope,'small'],subjects:[root,lib,dep,extra].map(id => subject(id)),edges:[],capabilities:[{scope,coverage:'complete'}]};
const req = id => ({kind:'require',id,text:`the ${id} requirement`});
const decision = (...items) => ({kind:'decision',id:'design',scope:root,items,source:{kind:'policy',ref:'@policy.design'}});
const evidence = (id, claim, method = 'test') => ({kind:'evidence',id,claim:`@design.${claim}`,method,subject:root,via:'@provider.test'});
const warrant = (id, conclude, from, assuming = []) => ({kind:'warrant',id,scope:root,conclude:`@design.${conclude}`,from:from.map(x=>`@design.${x}`),assuming:assuming.map(x=>`@design.${x}`),basis:{kind:'rule',ref:'@rules.rule'}});
const policy = {sources:{'@policy.design':{kind:'policy',scope}},providers:{ci:{via:['@provider.test'],kinds:['test','proof','observation'],scopes:[scope],inputs:[dep]}},bases:{'@rules.rule':{kind:'rule',scope,digest:'rule1'}},trustedEdgeOrigins:['confirmed'],risk:{[root]:10,[lib]:5}};
const digest = id => ({id,digest:`hash:${id}`});
const receipt = (id, ref, options = {}) => ({schemaVersion:'1.0',project:'sample',id,evidenceRef:`@${ref}`,provider:'ci',subject:root,scope,inputs:[digest(root),digest(dep)],outcome:'pass',artifactRef:`ci:${id}`,...options});
const change = (choices, changedSubjects = [root]) => ({schemaVersion:'1.0',project:'sample',base:'base',head:'head',changedSubjects,choices});
const diag = (report, code, subject) => report.diagnostics.filter(d=>d.code===code && (!subject || d.subject===subject));

test('enumerates complete debt, distinguishes ownership from use, and explains stable IDs', () => {
  const edges = [{from:root,to:lib,kind:'owns',origin:'confirmed'},{from:root,to:dep,kind:'calls',origin:'confirmed'},{from:root,to:extra,kind:'owns',origin:'agent'}];
  const input = {snapshot:{...snapshot,edges},declarations:[decision(req('one'))]};
  const result = run(input);
  assert.equal(result.exitCode,0);
  assert.equal(result.coverage.discovered,4);
  assert.equal(result.coverage.direct,1);
  assert.equal(result.coverage.traced,1);
  assert.equal(result.coverage.used,1);
  assert.equal(result.coverage.untraced,1);
  assert.deepEqual(diag(result,'W110').map(d=>d.subject).sort(),[dep,extra].sort());
  const gap = diag(result,'W300','@design.one')[0];
  assert.ok(gap);
  assert.ok(result.explain[gap.id].paths.some(p=>p.includes('@design.one')));
  assert.deepEqual(result,run({...input,snapshot:{...snapshot,edges:edges.toReversed(),subjects:snapshot.subjects.toReversed()}}));
  const partial=run({...input,snapshot:{...input.snapshot,capabilities:[{scope,coverage:'partial',reason:'dynamic entries'}]}});
  assert.ok(diag(partial,'W100').length);
  assert.equal(partial.coverage.unknown,2);
  assert.equal(partial.coverage.direct,1);
});

test('rejects dangling/non-require refs, duplicate top-level IDs and argument cycles', () => {
  for (const declarations of [
    [decision(req('a')),warrant('a','a',['missing'])],
    [decision(req('a'),{kind:'open',id:'pending',text:'not decided'}),evidence('ea','pending')],
    [decision(req('a')),evidence('design','a')],
    [decision(req('a'),req('b')),warrant('wa','a',['b']),warrant('wb','b',['a'])],
    [decision(req('a'),req('b')),warrant('wa','a',['b'],['a'])],
  ]) {
    const result=run({declarations});
    assert.equal(result.exitCode,2);
    assert.ok(result.diagnostics.some(d=>d.code.startsWith('E0')));
  }
});

test('retains independent proof when an assumption fails, but never outvotes a counterexample', () => {
  const declarations = [decision(req('goal'),req('premise'),req('assumption'),req('other')),warrant('dependent','goal',['premise'],['assumption']),warrant('independent','goal',['other']),evidence('ep','premise','proof'),evidence('ea','assumption','observation'),evidence('eo','other','proof'),evidence('eg','goal','observation')];
  const base = [receipt('pr','ep'),receipt('bad-assumption','ea',{outcome:'fail',counterexample:'mismatch'}),receipt('other','eo')];
  const result=run({declarations,receipts:base});
  assert.equal(result.exitCode,1,JSON.stringify(result.diagnostics));
  assert.ok(diag(result,'W400','@design.assumption').length);
  assert.equal(diag(result,'W300','@design.goal').length,0);
  const withoutOther = run({declarations,receipts:base.slice(0,2)});
  const goalGap=diag(withoutOther,'W300','@design.goal')[0];
  assert.ok(goalGap);
  assert.ok(withoutOther.explain[goalGap.id].paths.some(path=>path.includes('bad-assumption')), 'explain shows the observed prerequisite counterexample, not only its decision');
  const refuted=run({declarations,receipts:[...base,receipt('goal-fail','eg',{outcome:'fail',counterexample:'outside budget'}),receipt('goal-pass','eg')]});
  assert.ok(diag(refuted,'W400','@design.goal').length);
  assert.ok(refuted.explain[diag(refuted,'W400','@design.goal')[0].id].paths.some(p=>p.includes('goal-fail')));
});

test('unapproved calls do not affect upstream roots or usage',()=>{
 const edges=[{from:root,to:dep,kind:'calls',origin:'agent'}];
 const result=run({snapshot:{...snapshot,edges},change:change([],[dep])});
 assert.equal(result.subjects.find(s=>s.id===root).affected,false);
 assert.deepEqual(result.subjects.find(s=>s.id===dep).usedBy,[]);
});

test('invalid warrants never contribute dependency edges',()=>{
 const declarations=[decision(req('a'),req('b')),{...warrant('bad','a',['a']),basis:{kind:'rule',ref:'@rules.unapproved'}},warrant('empty','b',[],['b'])];
 const result=run({declarations});
 assert.ok(result.diagnostics.some(d=>d.reason==='untrusted_warrant_basis'));
 assert.ok(result.diagnostics.some(d=>d.reason==='empty_warrant_premises'));
 assert.ok(!result.diagnostics.some(d=>d.reason==='argument_cycle'));
 assert.ok(result.verification.every(v=>!v.prerequisites.length));
});

test('subject-scoped warrant needs an ownership relationship to the claim root',()=>{
 const declarations=[decision(req('a'),req('b')),{...warrant('wrong','a',['b']),scope:lib},evidence('support','b')];
 const receipts=[receipt('current','support')];
 const result=run({declarations,receipts});
 assert.ok(diag(result,'W300','@design.a').some(d=>d.reason==='warrant_scope_mismatch'));
 const trusted=run({declarations,receipts,snapshot:{...snapshot,edges:[{from:root,to:lib,kind:'owns',origin:'confirmed'}]}});
 assert.equal(diag(trusted,'W300','@design.a').length,0);
});

test('filters providers and validates scope, subject, current digests, and required dependency inputs', () => {
  const declarations=[decision(req('a')),evidence('ea','a')];
  const failures=[
    [{provider:'impostor'},'untrusted_provider'],
    [{scope:'small'},'scope_mismatch'],
    [{subject:lib},'subject_mismatch'],
    [{inputs:[digest(root)]},'dependency_missing'],
    [{inputs:[digest(root),{...digest(dep),digest:'old'}]},'stale_input'],
    [{outcome:'fail'},'no_counterexample'],
  ];
  for (const [overrides, reason] of failures) {
    const result=run({declarations,receipts:[receipt('r','ea',overrides)]});
    assert.equal(result.exitCode,0);
    assert.ok(diag(result,'W300','@design.a').some(d=>d.reason===reason),`${reason}: ${JSON.stringify(result.diagnostics)}`);
    assert.equal(diag(result,'W400').length,0);
  }
  assert.equal(diag(run({declarations,receipts:[receipt('r','ea')]}),'W300').length,0);
});

test('a playable acceptance only applies to its target device and current camera build',()=>{
 const camera=dep; const declarations=[decision(req('jump'),req('unrelated')), {...evidence('play','jump'),method:'acceptance'},evidence('other','unrelated')];
 const authority={...policy,providers:{...policy.providers,ci:{...policy.providers.ci,kinds:['test','acceptance']}},claims:{'@design.jump':{scope}}};
 const accepted=receipt('played','play');const other=receipt('unrelated','other',{inputs:[digest(root),digest(camera)]});
 const playAuthority={...authority,providers:{ci:{...authority.providers.ci,inputs:[]},play:{...authority.providers.ci,inputs:[camera]}}};
 const receipts=[{...accepted,provider:'play'}, {...other,inputs:[digest(root)]}];
 assert.equal(diag(run({declarations,policy:playAuthority,receipts}),'W300').length,0);
 for(const [s,r] of [[snapshot,[{...receipts[0],scope:'different-device'},receipts[1]]],[{...snapshot,subjects:snapshot.subjects.map(x=>x.id===camera?{...x,digest:'camera-v2'}:x)},receipts]]){
  const out=run({declarations,policy:playAuthority,snapshot:s,receipts:r});const gaps=diag(out,'W300');assert.equal(gaps.length,1);assert.equal(gaps[0].subject,'@design.jump');assert.match(gaps[0].nextAction,/A\/B/);assert.equal(diag(out,'W400').length,0);
 }
});

test('candidate policy and declarations cannot mint authority or erase a protected requirement', () => {
  const baselineDeclarations=[decision(req('a'),{kind:'delegate',id:'tune',within:['@design.a']})];
  const candidates=[decision({kind:'delegate',id:'tune',within:[]}),{...decision(req('new')),id:'fake'}];
  const result=run({declarations:candidates,baselineDeclarations,referencePolicy:policy,policy:{...policy,severity:{W300:'info'}}});
  assert.equal(result.exitCode,2);
  assert.ok(diag(result,'E002').length);
  assert.ok(diag(result,'W300','@design.a').length);
  assert.equal(diag(result,'W300','@fake.new').length,0);
  const extra = {...decision(req('a')),source:{kind:'answer',ref:'@answer.untrusted'}};
  const untrusted=run({declarations:[extra],referencePolicy:policy,policy:{sources:{'@answer.untrusted':{kind:'answer',scope}}}});
  assert.equal(untrusted.coverage.direct,0);
  const baseline=[decision(req('a'))];
  const rebound=run({declarations:baseline,baselineDeclarations:baseline,snapshot:{...snapshot,subjects:snapshot.subjects.filter(s=>s.id!==root)}});
  assert.equal(rebound.exitCode,2);
  assert.ok(diag(rebound,'E001').some(d=>d.reason==='unknown_decision_root'));
});

test('change prioritizes affected material decisions but retains all debt; only one question is selected', () => {
  const declarations=[decision(req('a'),{kind:'delegate',id:'tune',within:['@design.a']})];
  const choice=(id,subject=root,material=true)=>({id,subject,alternatives:['one','two'],impact:'behavior',origin:'agent',material});
  const result=run({declarations,change:change([choice('@design.tune'),choice('c1'),choice('c2'),choice('small',root,false),choice('elsewhere',lib)])});
  assert.equal(diag(result,'W200').length,2);
  assert.equal(diag(result,'W200').filter(d=>d.askUser).length,1);
  assert.equal(diag(result,'W110').length,3);
  assert.equal(result.roots[0].id,root);
});

test('a delegate cannot borrow its authority from an unrelated decision boundary', () => {
  const declarations=[decision(req('a'),{kind:'delegate',id:'tune',within:['@other.b']}),{...decision(req('b')),id:'other',scope:lib}];
  const result=run({declarations,change:change([{id:'@design.tune',subject:root,alternatives:['one','two'],impact:'behavior',origin:'agent'}])});
  assert.ok(diag(result,'W200',root).length);
});

test('bound assurance includes cross-scope policy claims and keeps a registered conflict diagnostic', () => {
  const declarations=[decision(req('a'),req('b')),evidence('ea','a','observation')];
  const scoped={...policy,providers:{ci:{...policy.providers.ci,scopes:['small']}},claims:{'@design.a':{scope:'small'},'@design.b':{scope:'small'}},conflicts:[['@design.a','@design.b']]};
  const base={declarations,policy:scoped};
  const result=run({...base,receipts:[receipt('r','ea',{scope:'small'})]});
  assert.equal(diag(result,'W300','@design.a').length,0);
  assert.ok(diag(result,'W210','@design.a').length);
  assert.ok(diag(run({...base,receipts:[receipt('r','ea')]}),'W300','@design.a').some(d=>d.reason==='scope_mismatch'));
});
