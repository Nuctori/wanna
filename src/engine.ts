import {createHash} from 'node:crypto';
import type {Code, Declaration, Decision, Diagnostic, EvaluationInput, Evidence, Item, Policy, Receipt, Severity, Subject, Warrant} from './types.js';

type Status = 'direct'|'traced'|'used'|'untraced'|'unknown';
type SubjectRow = Subject & {status:Status;owners:string[];usedBy:string[];affected:boolean};
type RootRow = {id:string;decisions:string[];risk:number;affected:boolean;uncovered:number;subjects:string[];callComponent:string[]};
type Explanation = {diagnostic:Diagnostic;paths:string[][]};
export interface EvaluationReport {
  exitCode:0|1|2;
  diagnostics:Diagnostic[];
  coverage:Record<Status,number> & {discovered:number;analyzable:number;scopes:{scope:string;coverage:'complete'|'partial'|'unknown';reason?:string}[]};
  subjects:SubjectRow[];
  roots:RootRow[];
  explain:Record<string,Explanation>;
  verification: {claim:string;root:string;bindings:{subjects:string[];check:string}[];prerequisites:string[]}[];
}

type Claim = {decision:Decision;root:Subject;scope:string};
type Path = string[];
const compare = (a:string,b:string) => a < b ? -1 : a > b ? 1 : 0;
const sorted = (items:Iterable<string>) => [...new Set(items)].sort(compare);
const ref = ({id}:{id:string}) => `@${id}`;
const get = <T>(r:Record<string,T>|undefined,key:string):T|undefined => r && Object.hasOwn(r,key) ? r[key] : undefined;
const keys = (r:object|undefined) => Object.keys(r ?? {}).sort(compare);
const severity:Record<Code,Severity> = {E001:'error',E002:'error',W100:'warning',W110:'info',W200:'warning',W210:'warning',W300:'warning',W400:'error'};
const append = <T>(map:Map<string,T[]>, key:string, value:T) => {
  const list=map.get(key);
  if (list) list.push(value); else map.set(key,[value]);
};

// Policy and declaration arrays are sets/conjunctions; output order does not affect trust.
function fingerprint(value:unknown):string {
  if (Array.isArray(value)) return `[${value.map(fingerprint).sort(compare).join(',')}]`;
  if (value && typeof value==='object') {
    const record=value as Record<string,unknown>;
    return `{${keys(record).filter(k=>record[k]!==undefined).map(k=>`${JSON.stringify(k)}:${fingerprint(record[k])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

function reachable(start:Iterable<string>, graph:Map<string,string[]>):Set<string> {
  const seen=new Set(start);
  for (const id of seen) for (const next of graph.get(id) ?? []) seen.add(next);
  return seen;
}

// Iterative Kosaraju: a program call cycle is visualization metadata, not a proof cycle.
function components(ids:string[], graph:Map<string,string[]>, reverse:Map<string,string[]>):Map<string,string[]> {
  const seen=new Set<string>(), order:string[]=[];
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    const stack:{id:string;index:number}[]=[{id,index:0}];
    while (stack.length) {
      const frame=stack[stack.length-1], next=graph.get(frame.id)?.[frame.index++];
      if (next===undefined) { order.push(frame.id); stack.pop(); }
      else if (!seen.has(next)) { seen.add(next); stack.push({id:next,index:0}); }
    }
  }
  const result=new Map<string,string[]>();
  for (const id of order.reverse()) {
    if (result.has(id)) continue;
    const group=new Set([id]);
    for (const current of group) for (const next of reverse.get(current) ?? []) if (!result.has(next)) group.add(next);
    const members=sorted(group);
    for (const member of members) result.set(member,members);
  }
  return result;
}

export function evaluate(input:EvaluationInput):EvaluationReport {
  const {snapshot,change}=input;
  const policy=input.referencePolicy ?? input.policy;
  const explanations=new Map<string,Explanation>();
  const pathSets=new Map<string,Map<string,Path>>();
  function emit(code:Code,reason:string,subject:string,refs:string[],facts:string[],missing:string[],nextAction:string,paths:Path[]=[],askUser=false):void {
    const normalized=sorted(refs);
    const id=`${code}-${createHash('sha256').update(JSON.stringify([snapshot.project,code,reason,subject,normalized])).digest('hex').slice(0,24)}`;
    const old=explanations.get(id);
    if (old) {
      old.diagnostic.facts=sorted([...old.diagnostic.facts,...facts]);
      old.diagnostic.missing=sorted([...old.diagnostic.missing,...missing]);
      old.diagnostic.askUser ||= askUser;
    } else {
      const level=code.startsWith('E') ? 'error' : get(policy.severity,code) ?? severity[code];
      explanations.set(id,{diagnostic:{id,code,reason,severity:level,subject,refs:normalized,facts:sorted(facts),missing:sorted(missing),nextAction,askUser},paths:[]});
      pathSets.set(id,new Map());
    }
    const collected=pathSets.get(id)!;
    for (const path of paths.length ? paths : [[subject,...normalized.filter(r=>r!==subject)]]) collected.set(JSON.stringify(path),path);
  }
  const invalid = (reason:string,subject:string,refs:string[]=[],facts:string[]=[]) => emit('E001',reason,subject,refs,facts,[],'Correct the input reference or configuration.');
  const protect = (reason:string,id:string,refs:string[]=[]) => emit('E002',reason,id,refs,[],[],'Review and approve the change separately in the protected baseline.');
  if (policy.project!==undefined && policy.project!==snapshot.project) invalid('policy_project_mismatch',snapshot.project);
  if (input.referencePolicy && fingerprint(input.policy)!==fingerprint(input.referencePolicy)) protect('protected_policy_changed',snapshot.project);
  if (change && (change.project!==snapshot.project || change.head!==snapshot.revision)) invalid('change_snapshot_mismatch',snapshot.project);
  if (change && !input.baselineDeclarations) emit('W100','baseline_unavailable',snapshot.project,[],[],['trusted declaration baseline'],'Revalidate all current requirements or supply a trusted baseline.');

  const subjects=new Map<string,Subject>();
  const scopes=new Set(snapshot.scopes);
  for (const row of snapshot.subjects) {
    if (subjects.has(row.id)) invalid('duplicate_subject',row.id);
    else subjects.set(row.id,row);
    if (!scopes.has(row.scope)) invalid('unknown_subject_scope',row.id,[row.scope]);
  }
  const ids=sorted(subjects.keys());
  const capabilities=new Map<string,EvaluationReport['coverage']['scopes'][number]>();
  for (const capability of snapshot.capabilities) {
    if (!scopes.has(capability.scope)) invalid('unknown_capability_scope',capability.scope);
    if (capabilities.has(capability.scope)) invalid('duplicate_capability',capability.scope);
    else capabilities.set(capability.scope,capability);
  }
  const scopeRows=sorted(scopes).map(scope=>capabilities.get(scope) ?? {scope,coverage:'unknown' as const,reason:'no capability reported'});
  for (const {scope,coverage,reason} of scopeRows) if (coverage!=='complete') {
    emit('W100','incomplete_scope',scope,[],reason ? [reason] : [],['complete adapter coverage'],'Provide a complete adapter or narrow the assurance scope.');
  }

  const trustedOrigins=new Set(policy.trustedEdgeOrigins);
  const owns=new Map<string,string[]>(), ownedBy=new Map<string,string[]>();
  const calls=new Map<string,string[]>(), calledBy=new Map<string,string[]>();
  const upstream=new Map<string,string[]>();
  for (const edge of snapshot.edges) {
    if (!subjects.has(edge.from) || !subjects.has(edge.to)) {
      invalid('unknown_edge_endpoint',edge.from,[edge.to]);
      continue;
    }
    if (!trustedOrigins.has(edge.origin)) continue;
    if (edge.kind==='calls') {
      append(calls,edge.from,edge.to); append(calledBy,edge.to,edge.from); append(upstream,edge.to,edge.from);
    } else {
      append(owns,edge.from,edge.to); append(ownedBy,edge.to,edge.from); append(upstream,edge.to,edge.from);
    }
  }
  const componentsBySubject=components(ids,calls,calledBy);
  const changed=new Set(change?.changedSubjects ?? []);
  for (const id of changed) if (!subjects.has(id)) emit('W100','changed_subject_unresolved',id,[],[],['current stable subject identity'],'Verify whether the subject was removed or needs rebinding.');
  const affected=reachable(changed,upstream);

  function index(declarations:Declaration[]):Map<string,Declaration> {
    const result=new Map<string,Declaration>();
    for (const decl of declarations) {
      const id=ref(decl);
      if (result.has(id)) invalid('duplicate_declaration',id);
      else result.set(id,decl);
    }
    return result;
  }
  const declarations=index(input.declarations);
  if (input.baselineDeclarations) {
    const baseline=index(input.baselineDeclarations);
    // Only the baseline versions can use authority in a protected comparison.
    // In particular a candidate cannot retarget an existing source, proof or delegate.
    for (const id of sorted([...baseline.keys(),...declarations.keys()])) {
      const candidate=declarations.get(id), original=baseline.get(id);
      if (fingerprint(candidate)===fingerprint(original)) continue;
      protect('protected_declaration_changed',id);
      if (original) declarations.set(id,original); else declarations.delete(id);
    }
  }
  const namespaceRefs=[...ids,...keys(policy.sources),...keys(policy.bases),...Object.values(policy.providers ?? {}).flatMap(provider=>provider.via)];
  for (const external of sorted(namespaceRefs)) {
    const namespace=external.split('.')[0];
    if (declarations.has(namespace)) invalid('reserved_namespace',namespace,[external]);
  }

  const entries=sorted(declarations.keys()).map(id=>declarations.get(id)!);
  const items=new Map<string,{item:Item;decision:Decision}>(), claims=new Map<string,Claim>();
  const decisionsByRoot=new Map<string,string[]>();
  for (const declaration of entries) if (declaration.kind==='decision') {
    const id=ref(declaration), root=subjects.get(declaration.scope);
    const source=get(policy.sources,declaration.source.ref);
    if (!root) invalid('unknown_decision_root',id,[declaration.scope]);
    if (!source || source.kind!==declaration.source.kind) invalid('untrusted_decision_source',id,[declaration.source.ref]);
    else if (root && source.scope!==root.scope) invalid('decision_source_scope_mismatch',id,[declaration.source.ref,declaration.scope]);
    const trusted=root && source?.kind===declaration.source.kind && source.scope===root.scope;
    if (trusted) append(decisionsByRoot,root.id,id);
    for (const item of declaration.items) {
      const itemRef=`${id}.${item.id}`;
      if (items.has(itemRef)) { invalid('duplicate_decision_item',itemRef,[id]); continue; }
      items.set(itemRef,{item,decision:declaration});
      if (trusted && item.kind==='require') {
        const scope=get(policy.claims,itemRef)?.scope ?? root.scope;
        if (!scopes.has(scope)) invalid('unknown_claim_scope',itemRef,[scope]);
        claims.set(itemRef,{decision:declaration,root,scope});
      }
    }
  }
  function requireRef(id:string,owner:string) {
    if (items.get(id)?.item.kind==='require') return true;
    invalid('expected_requirement',owner,[id]);
    return false;
  }
  for (const [id,{item}] of items) if (item.kind==='delegate') for (const target of item.within) requireRef(target,id);
  for (const id of keys(policy.claims)) {
    const configured=get(policy.claims,id)!;
    if (!scopes.has(configured.scope)) invalid('unknown_claim_scope',id,[configured.scope]);
    if (items.has(id)) requireRef(id,'policy.claims');
    else if (configured.required) emit('W300','missing_claim_declaration',id,[],[],[id],'Restore or bind the required claim to an authoritative decision.');
  }

  const rules=new Map<string,Warrant[]>(), evidenceByClaim=new Map<string,Evidence[]>();
  const dependents=new Map<string,string[]>(), prerequisites=new Map<string,Set<string>>();
  const registeredVia=new Set(Object.values(policy.providers ?? {}).flatMap(provider=>provider.via));
  for (const decl of entries) {
    const id=ref(decl);
    if (decl.kind==='evidence') {
      const claimOk=requireRef(decl.claim,id), subjectOk=subjects.has(decl.subject), viaOk=registeredVia.has(decl.via);
      if (!subjectOk) invalid('unknown_evidence_subject',id,[decl.subject]);
      if (!viaOk) invalid('unknown_evidence_provider',id,[decl.via]);
      if (claimOk && subjectOk && viaOk) append(evidenceByClaim,decl.claim,decl);
    } else if (decl.kind==='warrant') {
      const targetOk=requireRef(decl.conclude,id), basis=get(policy.bases,decl.basis.ref);
      const scopeOk=subjects.has(decl.scope)||scopes.has(decl.scope);
      if (!scopeOk) invalid('unknown_warrant_scope',id,[decl.scope]);
      if (!basis || basis.kind!==decl.basis.kind) invalid('untrusted_warrant_basis',id,[decl.basis.ref]);
      if (!decl.from.length) invalid('empty_warrant_premises',id);
      const refs=sorted([...decl.from,...decl.assuming]);
      const deps=refs.filter(dep=>requireRef(dep,id));
      if (!targetOk||!scopeOk||basis?.kind!==decl.basis.kind||!decl.from.length||deps.length!==refs.length) continue;
      append(rules,decl.conclude,decl);
      const merged=prerequisites.get(decl.conclude) ?? new Set<string>();
      for (const dep of deps) if (!merged.has(dep)) { merged.add(dep); append(dependents,dep,decl.conclude); }
      prerequisites.set(decl.conclude,merged);
    }
  }
  const requirements=sorted([...items].filter(([,entry])=>entry.item.kind==='require').map(([id])=>id));
  const degree=new Map(requirements.map(id=>[id,prerequisites.get(id)?.size ?? 0]));
  const order=requirements.filter(id=>degree.get(id)===0);
  for (let i=0;i<order.length;i++) for (const next of dependents.get(order[i]) ?? []) {
    const count=degree.get(next)!-1;
    degree.set(next,count);
    if (!count) order.push(next);
  }
  if (order.length!==requirements.length) {
    const residual=new Map<string,string[]>();
    const cyclicCandidates=requirements.filter(id=>degree.get(id)!>0);
    for (const id of cyclicCandidates) residual.set(id,(dependents.get(id) ?? []).filter(next=>degree.get(next)!>0));
    const cycles=components(cyclicCandidates,residual,new Map(cyclicCandidates.map(id=>[id,[...prerequisites.get(id) ?? []].filter(dep=>degree.get(dep)!>0)])));
    for (const id of cyclicCandidates) {
      const cycle=cycles.get(id)!;
      if (cycle[0]===id && (cycle.length>1 || prerequisites.get(id)?.has(id))) invalid('argument_cycle',id,cycle);
    }
  }

  for (const [a,b] of policy.conflicts ?? []) {
    const refs=sorted([a,b]);
    const aOk=requireRef(a,'policy.conflicts'), bOk=requireRef(b,'policy.conflicts');
    if (aOk && bOk && a===b) invalid('self_conflict',a,refs);
    if (a!==b && claims.has(a) && claims.get(a)?.scope===claims.get(b)?.scope) {
      emit('W210','registered_conflict',refs[0],refs,refs.map(id=>claims.get(id)!.decision.source.ref),[],'Review both authoritative decisions and reconcile their constraints.',refs.map(id=>[id,ref(claims.get(id)!.decision),claims.get(id)!.decision.source.ref]));
    }
  }

  const receipts=new Map<string,Receipt[]>();
  for (const row of input.receipts) {
    if (row.project!==snapshot.project) { invalid('receipt_project_mismatch',row.id); continue; }
    if (declarations.get(row.evidenceRef)?.kind!=='evidence') {
      // Retained historical receipts may refer to evidence removed or renamed since capture.
      // They cannot become support without a current evidence declaration.
      emit('W100','receipt_evidence_unresolved',row.evidenceRef,[row.evidenceRef],[row.id],['current evidence declaration'],'Rebind the evidence or discard the historical receipt.');
      continue;
    }
    append(receipts,row.evidenceRef,row);
  }
  function receiptGap(row:Receipt,evidence:Evidence,claim:Claim):string|undefined {
    const provider=get(policy.providers,row.provider);
    if (!provider?.via.includes(evidence.via) || !provider.kinds.includes(evidence.method)) return 'untrusted_provider';
    if (row.subject!==evidence.subject) return 'subject_mismatch';
    if (row.scope!==claim.scope || !provider.scopes.includes(row.scope)) return 'scope_mismatch';
    const byId=new Map<string,string>();
    for (const i of row.inputs) {
      if (byId.has(i.id)) return 'duplicate_input';
      byId.set(i.id,i.digest);
    }
    if ([evidence.subject,...provider.inputs].some(id=>!byId.has(id))) return 'dependency_missing';
    if ([...byId].some(([id,digest])=>subjects.get(id)?.digest!==digest)) return 'stale_input';
    if (row.outcome==='inconclusive') return 'inconclusive_receipt';
    if (row.outcome==='fail' && (!row.counterexample?.trim() || !row.artifactRef.trim())) return 'no_counterexample';
    // Acceptance and sampled observations are scope-bound, not universal proof.
    return undefined;
  }

  const supported=new Set<string>(), refuted=new Set<string>();
  const warrantOwners=new Map<string,Set<string>>();
  function inWarrantScope(scope:string,root:string){
    if(!subjects.has(scope))return true;
    let owners=warrantOwners.get(scope);
    if(!owners){owners=reachable([scope],ownedBy);warrantOwners.set(scope,owners);}
    return owners.has(root);
  }
  const basisPaths=new Map<string,Path>(), counterexamplePaths=new Map<string,Path[]>(), gapPaths=new Map<string,Path>();
  const gapPriority=['dependency_missing','stale_input','scope_mismatch','subject_mismatch','no_counterexample','inconclusive_receipt','duplicate_input','untrusted_provider','assumption_unmet','premise_unmet','warrant_scope_mismatch','missing_receipt','missing_evidence'];
  for (const id of order) {
    const claim=claims.get(id);
    if (!claim) continue;
    type Gap = {reason:string;source:string;missing:string[];path:Path;facts:string[]};
    const gaps:Gap[]=[], goodPaths:Path[]=[];
    const decisionPath=[id,ref(claim.decision),claim.decision.source.ref,claim.root.id];
    for (const evidence of evidenceByClaim.get(id) ?? []) {
      const source=ref(evidence), candidates=receipts.get(source) ?? [];
      if (!candidates.length) gaps.push({reason:'missing_receipt',source,missing:[evidence.via],path:[id,source,evidence.via],facts:[]});
      for (const row of candidates) {
        const path=[id,source,evidence.via,row.id,row.artifactRef];
        const reason=receiptGap(row,evidence,claim);
        if (reason) {
          const provider=get(policy.providers,row.provider);
          const missing=reason==='dependency_missing' ? [evidence.subject,...provider?.inputs ?? []].filter(i=>!row.inputs.some(input=>input.id===i)) : reason==='scope_mismatch' ? [claim.scope] : [];
          gaps.push({reason,source,missing,path,facts:[`receipt:${row.id}`,`scope:${row.scope}`]});
        } else if (row.outcome==='fail') {
          refuted.add(id);
          append(counterexamplePaths,id,path);
          emit('W400','counterexample',id,[ref(claim.decision),source],[`receipt:${row.id}`,`artifact:${row.artifactRef}`,`counterexample:${row.counterexample}`],[],'Inspect the failing artifact and reproduce the counterexample in the stated scope.',[decisionPath,path]);
        } else goodPaths.push(path);
      }
    }
    for (const warrant of rules.get(id) ?? []) {
      const source=ref(warrant), graphScope=subjects.get(warrant.scope)?.scope ?? warrant.scope;
      const basis=get(policy.bases,warrant.basis.ref)!;
      const deps=sorted([...warrant.from,...warrant.assuming]);
      if (graphScope!==claim.scope || basis.scope!==claim.scope || !inWarrantScope(warrant.scope,claim.root.id) || deps.some(dep=>claims.get(dep)?.scope!==claim.scope)) {
        gaps.push({reason:'warrant_scope_mismatch',source,missing:[claim.scope],path:[id,source,warrant.basis.ref,...deps],facts:[]});
        continue;
      }
      const assumptions=sorted(warrant.assuming.filter(dep=>!supported.has(dep) || refuted.has(dep)));
      const premises=sorted(warrant.from.filter(dep=>!supported.has(dep) || refuted.has(dep)));
      if (assumptions.length || premises.length || !warrant.from.length) {
        for (const [reason, missing] of [['assumption_unmet',assumptions],['premise_unmet',premises]] as const) if (missing.length) {
          gaps.push({reason,source,missing,path:[id,source,warrant.basis.ref,...missing],facts:missing.filter(dep=>refuted.has(dep)).map(dep=>`refuted:${dep}`)});
        }
      } else goodPaths.push([id,source,warrant.basis.ref,...deps]);
    }
    if (goodPaths.length && !refuted.has(id)) {
      supported.add(id);
      basisPaths.set(id,goodPaths.sort((a,b)=>compare(JSON.stringify(a),JSON.stringify(b)))[0]);
    }
    if (supported.has(id) || refuted.has(id)) continue;
    if (!gaps.length) gaps.push({reason:'missing_evidence',source:ref(claim.decision),missing:['evidence or a warrant'],path:decisionPath,facts:[]});
    const reason=gapPriority.find(r=>gaps.some(gap=>gap.reason===r)) ?? 'missing_evidence';
    const details=gaps.filter(gap=>gap.reason===reason);
    const paths=[decisionPath,...gaps.map(gap=>gap.path),...gaps.flatMap(gap=>gap.missing.flatMap(dep=>{
      const observed=counterexamplePaths.get(dep);
      if (observed) return observed;
      const path=gapPaths.get(dep) ?? basisPaths.get(dep), prereq=claims.get(dep);
      return path ? [path] : prereq ? [[dep,ref(prereq.decision),prereq.decision.source.ref]] : [];
    }))];
    gapPaths.set(id,details.map(gap=>gap.path).sort((a,b)=>compare(JSON.stringify(a),JSON.stringify(b)))[0]);
    const needsPlaytest=details.some(gap=>declarations.get(gap.source)?.kind==='evidence' && (declarations.get(gap.source) as Evidence).method==='acceptance');
    const nextAction=needsPlaytest?'Offer a playable A/B comparison in the target scenario and device; record a fresh acceptance for the current build.':'Collect current evidence for this claim, its dependencies and its exact scope.';
    emit('W300',reason,id,[ref(claim.decision),...details.map(gap=>gap.source)],details.flatMap(gap=>gap.facts),details.flatMap(gap=>gap.missing),nextAction,paths);
  }

  const ownerRoots=sorted(decisionsByRoot.keys());
  const owned=reachable(ownerRoots,owns);
  const coverage:EvaluationReport['coverage']={discovered:ids.length,analyzable:0,direct:0,traced:0,used:0,untraced:0,unknown:0,scopes:scopeRows};
  const subjectRows:SubjectRow[]=ids.map(id=>{
    const subject=subjects.get(id)!;
    const usedBy=sorted(calledBy.get(id) ?? []);
    const status:Status=decisionsByRoot.has(id) ? 'direct' : owned.has(id) ? 'traced' : capabilities.get(subject.scope)?.coverage!=='complete' ? 'unknown' : usedBy.length ? 'used' : 'untraced';
    const owners=owned.has(id) ? sorted([...reachable([id],ownedBy)].filter(root=>decisionsByRoot.has(root))) : [];
    coverage[status]++;
    // Unknown objects remain listed in coverage and subjects; the scope diagnostic carries the shared cause.
    if (status==='used' || status==='untraced') emit('W110',status==='used' ? 'used_without_ownership' : 'untraced',id,[],usedBy.map(user=>`usedBy:${user}`),['confirmed intent ownership'],'Identify or confirm the behavior root; do not infer ownership from calls.',usedBy.map(user=>[id,user]));
    return {...subject,status,owners,usedBy,affected:affected.has(id)};
  });
  coverage.analyzable=coverage.discovered-coverage.unknown;
  const bySubject=new Map(subjectRows.map(row=>[row.id,row]));
  const risk=(id:string)=>get(policy.risk,id) ?? 0;
  const roots=subjectRows.filter(row=>row.status!=='traced').map(row=>{
    const group=sorted(reachable([row.id],owns));
    return {id:row.id,decisions:sorted(decisionsByRoot.get(row.id) ?? []),risk:risk(row.id),affected:row.affected,subjects:group,uncovered:group.filter(id=>{const status=bySubject.get(id)?.status;return status==='used' || status==='untraced';}).length,callComponent:componentsBySubject.get(row.id) ?? [row.id]};
  }).sort((a,b)=>b.risk-a.risk || +b.affected-+a.affected || b.uncovered-a.uncovered || compare(a.id,b.id));

  const seenChoices=new Set<string>();
  for (const choice of change?.choices ?? []) {
    if (seenChoices.has(choice.id)) { invalid('duplicate_choice',choice.id); continue; }
    seenChoices.add(choice.id);
    if (!subjects.has(choice.subject)) { invalid('unknown_choice_subject',choice.id,[choice.subject]); continue; }
    if (!affected.has(choice.subject) || choice.material===false || new Set(choice.alternatives).size<2) continue;
    const target=items.get(choice.id);
    const root=target?.decision.scope;
    const owners=bySubject.get(choice.subject)?.owners;
    const authorized=target?.item.kind==='delegate' && root && owners?.includes(root) &&
      target.item.within.every(id=>{
        // A constraint over another root cannot bound a choice unless that root
        // is also bound to this subject by approved ownership.
        const claim=claims.get(id);
        return claim && owners.includes(claim.root.id);
      });
    if (!authorized) {
      const reason=target?.item.kind==='open' ? 'open_choice' : target?.item.kind==='require' ? 'requirement_change' : 'unauthorized_choice';
      emit('W200',reason,choice.subject,[choice.id],[],['authoritative selection or delegation'],'Check existing decisions; if none authorize the trade-off, ask for a decision.',[[choice.subject,choice.id,...(target ? [ref(target.decision),target.decision.source.ref] : [])]],input.mode==='check');
    }
  }

  const affectedDiagnostic=(d:Diagnostic)=>affected.has(d.subject) || affected.has(claims.get(d.subject)?.root.id ?? '');
  const diagnosticRisk=(d:Diagnostic)=>risk(claims.get(d.subject)?.root.id ?? d.subject);
  const diagnostics=[...explanations.values()].map(x=>x.diagnostic).sort((a,b)=>Number(affectedDiagnostic(b))-Number(affectedDiagnostic(a)) || compare(a.code,b.code) || diagnosticRisk(b)-diagnosticRisk(a) || compare(a.subject,b.subject) || compare(a.reason,b.reason) || compare(a.id,b.id));
  let ask=false;
  for (const diagnostic of diagnostics) if (diagnostic.askUser) {
    if (ask || diagnostics.some(d=>d.code.startsWith('E'))) diagnostic.askUser=false;
    else ask=true;
  }
  const exitCode=diagnostics.some(d=>d.code.startsWith('E')) ? 2 : diagnostics.some(d=>d.severity==='error') ? 1 : 0;
  const explain=Object.fromEntries(diagnostics.map(d=>[d.id,{diagnostic:d,paths:[...pathSets.get(d.id)!.entries()].sort(([a],[b])=>compare(a,b)).map(([,p])=>p)}]));
  const providersByVia=new Map<string,NonNullable<Policy['providers']>[string][]>();
  for(const provider of Object.values(policy.providers??{}))for(const via of provider.via)append(providersByVia,via,provider);
  const verification=sorted(claims.keys()).map(claim=>{
    const model=claims.get(claim)!;const evidence=evidenceByClaim.get(claim)??[];
    return {claim,root:model.root.id,bindings:evidence.map(e=>({check:e.via,subjects:sorted([e.subject,...(providersByVia.get(e.via)??[]).filter(p=>p.kinds.includes(e.method)&&p.scopes.includes(model.scope)).flatMap(p=>p.inputs)])})),prerequisites:sorted(prerequisites.get(claim)??[])};
  });
  return {exitCode,diagnostics,coverage,subjects:subjectRows,roots,explain,verification};
}
