import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const dist=process.env.WANNA_TEST_DIST;
const load=(name)=>import(dist?pathToFileURL(join(dist,name)).href:new URL(`../dist/${name}`,import.meta.url).href);
const {InputError}=await load('types.js');
const protocol=await load('protocol.js');
const snapshot = () => ({schemaVersion:'1.0', project:'shop', revision:'rev2', scopes:['checkout-e2e'], subjects:[{id:'@symbol.submitPayment', kind:'function', scope:'checkout-e2e', digest:'build-2', path:'src/checkout.js'}], edges:[{from:'@symbol.submitPayment', to:'@artifact.checkoutWeb', kind:'calls', origin:'adapter'}], capabilities:[{scope:'checkout-e2e', coverage:'complete'},{scope:'single-request',coverage:'partial',reason:'adapter not complete'}]});
const change = () => ({schemaVersion:'1.0',project:'shop',base:'rev1',head:'rev2',changedSubjects:['@symbol.submitPayment'],choices:[{id:'@checkout.retryCount',subject:'@symbol.submitPayment',alternatives:['3','5'],impact:'调整重试次数，不修改预算',origin:'agent',material:true}]});
const receipt = () => ({schemaVersion:'1.0',project:'shop',id:'run-17',provider:'ci-tests',evidenceRef:'@deadline',subject:'@artifact.checkoutWeb',scope:'single-request',inputs:[{id:'@artifact.checkoutWeb',digest:'build-2'}],outcome:'pass',artifactRef:'ci:run-17'});
const policy = () => ({project:'shop',sources:{'@policy.checkout':{kind:'policy',scope:'workspace',digest:'docs-1'}},providers:{'ci-tests':{via:['@runner.checkoutDeadline'],kinds:['test'],scopes:['checkout-e2e'],inputs:['@artifact.checkoutWeb']}},bases:{'@rules.timeout':{kind:'rule',scope:'checkout-e2e',digest:'rules-1'}},claims:{'@checkout.budget':{scope:'checkout-e2e',required:true}},conflicts:[['@checkout.budget','@checkout.limit']],severity:{W300:'warning'},trustedEdgeOrigins:['adapter'],risk:{'checkout-e2e':1.5}});
const messages = {Snapshot:snapshot,Change:change,Receipt:receipt,Policy:policy};
function decode(name) {
  assert.equal(typeof protocol[`decode${name}`], 'function', `decode${name} must be exported`);
  return protocol[`decode${name}`];
}
function reject(name, input, path) {
  const fn = decode(name);
  assert.throws(() => fn(input), err => err instanceof InputError && err.message.includes(path));
}

test('all decoders accept design shapes with or without their matching discriminator', () => {
  for (const [name,factory] of Object.entries(messages)) {
    const payload = factory();
    const fn = decode(name);
    assert.deepEqual(JSON.parse(JSON.stringify(fn(payload))),payload);
    assert.deepEqual(JSON.parse(JSON.stringify(fn({...payload,type:name}))),payload);
    reject(name,{...payload,type:'Wrong'},'type');
    reject(name,{...payload,type:undefined},'type');
  }
  assert.deepEqual(decode('Policy')({}),{});
  assert.deepEqual(decode('Policy')({type:'Policy',schemaVersion:'1.0'}),{});
});

test('strict shapes reject bad schema versions, missing fields, nulls, unknown fields and enums', () => {
  for (const [name,factory] of Object.entries(messages)) {
    const payload = factory();
    reject(name,{...payload,schemaVersion:'1.1'},'schemaVersion');
    reject(name,{...payload,project:null},'project');
    reject(name,{...payload,other:true},'other');
    reject(name,[],name);
    if (name !== 'Policy') reject(name,{...payload,schemaVersion:undefined},'schemaVersion');
  }
  reject('Snapshot',{...snapshot(),edges:[{...snapshot().edges[0],kind:'imports'}]},'edges[0].kind');
  reject('Snapshot',{...snapshot(),capabilities:[{scope:'checkout-e2e',coverage:'unknown'}]},'reason');
  reject('Snapshot',{...snapshot(),subjects:[{...snapshot().subjects[0],extra:1}]},'subjects[0].extra');
  reject('Change',{...change(),choices:[{...change().choices[0],material:'true'}]},'choices[0].material');
  reject('Receipt',{...receipt(),outcome:'maybe'},'outcome');
  reject('Receipt',{...receipt(),signature:'base64'},'signature');
  reject('Policy',{...policy(),conflicts:[['@checkout.budget']]},'conflicts[0]');
  reject('Policy',{...policy(),risk:{workspace:Infinity}},'risk');
});

test('ref positions are @-qualified and do not accept malformed or dangerous segments', () => {
  for (const bad of ['symbol.x','@1bad','@a..b','@a.b\n','@a.constructor']) {
    reject('Snapshot',{...snapshot(),subjects:[{...snapshot().subjects[0],id:bad}]},'subjects[0].id');
    reject('Change',{...change(),changedSubjects:[bad]},'changedSubjects[0]');
    reject('Receipt',{...receipt(),evidenceRef:bad},'evidenceRef');
    reject('Policy',{...policy(),claims:{[bad]:{scope:'workspace'}}},'claims');
  }
});

test('non-JSON object shapes and dangerous keys fail before access or trust', () => {
  for (const key of ['__proto__','constructor','prototype']) {
    reject('Policy',JSON.parse(`{"providers":{"${key}":{}}}`),'providers');
    reject('Receipt',JSON.parse(`{"${key}":1}`),key);
  }
  reject('Snapshot',{...snapshot(),subjects:new Array(1)},'subjects[0]');
  reject('Snapshot',{...snapshot(),scopes:Object.assign(['workspace'],{prototype:'polluted'})},'scopes');
  reject('Policy',Object.assign(Object.create({providers:{}}),{project:'shop'}),'Policy');
  let invoked = false;
  const getter = Object.defineProperty(policy(),'project',{enumerable:true,get(){invoked=true;return 'shop';}});
  reject('Policy',getter,'project');
  assert.equal(invoked,false);
  const proxy = new Proxy(policy(),{getPrototypeOf(){invoked=true;return Object.prototype;}});
  reject('Policy',proxy,'Policy');
  assert.equal(invoked,false);
  const revoked = Proxy.revocable([], {});
  revoked.revoke();
  reject('Snapshot',{...snapshot(),scopes:revoked.proxy},'scopes');
  reject('Policy',{conflicts:[revoked.proxy]},'conflicts[0]');
});

test('Policy receiptKeys only accepts Ed25519 public-key PEM; decoder does not trust inherited names', () => {
  const {publicKey, privateKey} = generateKeyPairSync('ed25519');
  const pem = publicKey.export({type:'spki',format:'pem'});
  const decoded = decode('Policy')({...policy(),receiptKeys:{'ci-tests':pem}});
  assert.equal(decoded.receiptKeys['ci-tests'],pem);
  assert.equal(decoded.receiptKeys.toString,undefined);
  assert.equal(decoded.providers.toString,undefined);
  const {publicKey:other} = generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  const der = publicKey.export({type:'spki',format:'der'});
  const extraDER = `-----BEGIN PUBLIC KEY-----\n${Buffer.concat([der, Buffer.from([0])]).toString('base64')}\n-----END PUBLIC KEY-----\n`;
  for (const key of [42,'not a pem',privateKey.export({type:'pkcs8',format:'pem'}),other.export({type:'spki',format:'pem'}),pem+pem,extraDER]) {
    reject('Policy',{receiptKeys:{'ci-tests':key}},'receiptKeys');
  }
});

test('five public schemas are parseable, restrict fields and document exact discriminators', () => {
  for (const name of [...Object.keys(messages),'Diagnostic']) {
    const path = new URL(`../schemas/${name.toLowerCase()}.schema.json`,import.meta.url);
    assert.equal(existsSync(path),true,`missing public schema for ${name}`);
    const schema = JSON.parse(readFileSync(path,'utf8'));
    assert.equal(schema.$schema,'https://json-schema.org/draft/2020-12/schema');
    assert.equal(schema.type,'object');
    assert.equal(schema.additionalProperties,false);
    assert.equal(schema.properties.type.const,name);
    assert.equal(schema.properties.schemaVersion.const,'1.0');
    assert.ok(!schema.required?.includes('type'));
    if (!['Policy','Diagnostic'].includes(name)) assert.ok(schema.required.includes('schemaVersion'));
    if (name === 'Receipt') assert.ok(!Object.hasOwn(schema.properties,'signature'));
    if (name === 'Policy') assert.ok(schema.properties.receiptKeys);
  }
});
