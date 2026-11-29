export type Severity = 'info'|'warning'|'error';
export type Kind = 'proof'|'test'|'observation'|'acceptance';
export type SourceKind = 'answer'|'spec'|'policy';
export type Item = {kind:'require'|'open';id:string;text:string}|{kind:'delegate';id:string;within:string[]};
export type Decision = {kind:'decision';id:string;scope:string;why?:string;items:Item[];source:{kind:SourceKind;ref:string}};
export type Warrant = {kind:'warrant';id:string;scope:string;conclude:string;from:string[];assuming:string[];basis:{kind:'rule'|'review';ref:string}};
export type Evidence = {kind:'evidence';id:string;claim:string;method:Kind;subject:string;via:string};
export type Declaration = Decision|Warrant|Evidence;
export interface Subject {id:string;kind:string;scope:string;digest:string;path?:string;name?:string;qualifiedName?:string;language?:string;line?:number;column?:number}
export interface Edge {from:string;to:string;kind:'owns'|'implements'|'calls';origin:string}
export interface Capability {scope:string;coverage:'complete'|'partial'|'unknown';reason?:string}
export interface Snapshot {schemaVersion:'1.0';project:string;revision:string;scopes:string[];subjects:Subject[];edges:Edge[];capabilities:Capability[]}
export interface Choice {id:string;subject:string;alternatives:string[];impact:string;origin:'agent'|'confirmed';material?:boolean}
export interface Change {schemaVersion:'1.0';project:string;base:string;head:string;changedSubjects:string[];choices:Choice[]}
export interface Receipt {schemaVersion:'1.0';project:string;id:string;provider:string;evidenceRef:string;subject:string;scope:string;inputs:{id:string;digest:string}[];outcome:'pass'|'fail'|'inconclusive';artifactRef:string;counterexample?:string}
export interface Policy {project?:string;sources?:Record<string,{kind:SourceKind;scope:string;digest?:string}>;providers?:Record<string,{via:string[];kinds:Kind[];scopes:string[];inputs:string[]}>;bases?:Record<string,{kind:'rule'|'review';scope:string;digest:string}>;claims?:Record<string,{scope:string;required?:boolean}>;conflicts?:[string,string][];severity?:Record<string,Severity>;trustedEdgeOrigins?:string[];risk?:Record<string,number>;receiptKeys?:Record<string,string>}
export type Code = 'E001'|'E002'|'W100'|'W110'|'W200'|'W210'|'W300'|'W400';
export interface Diagnostic {id:string;code:Code;reason:string;severity:Severity;subject:string;refs:string[];facts:string[];missing:string[];nextAction:string;askUser:boolean}
export interface EvaluationInput {mode:'scan'|'check';declarations:Declaration[];snapshot:Snapshot;change?:Change;receipts:Receipt[];policy:Policy;referencePolicy?:Policy;baselineDeclarations?:Declaration[]}
export class InputError extends Error {constructor(message:string){super(message);this.name='InputError'}}
