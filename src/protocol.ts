import {createPublicKey} from 'node:crypto';
import {types as utilTypes} from 'node:util';
import {InputError, type Change, type Code, type Policy, type Receipt, type Snapshot} from './types.js';

type Decoder<T> = (value: unknown, path: string) => T;
type Fields = Record<string, Decoder<unknown>>;
type Decoded<F extends Fields> = { [K in keyof F]: ReturnType<F[K]> };

const forbiddenKeys = new Set(['__proto__', 'prototype', 'constructor']);
const refPattern = /^@(?!(?:__proto__|prototype|constructor)(?:\.|(?![\s\S])))[A-Za-z_][A-Za-z0-9_-]*(?:\.(?!(?:__proto__|prototype|constructor)(?:\.|(?![\s\S])))[A-Za-z_][A-Za-z0-9_-]*)*(?![\s\S])/;
const pemPattern = /^-----BEGIN PUBLIC KEY-----\r?\n((?:[A-Za-z0-9+/]+\r?\n)*[A-Za-z0-9+/]+={0,2})\r?\n-----END PUBLIC KEY-----(?:\r?\n)?(?![\s\S])/;
const codes = ['E001', 'E002', 'W100', 'W110', 'W200', 'W210', 'W300', 'W400'] as const satisfies readonly Code[];

function invalid(path: string, expected: string): never {
  throw new InputError(`${path}: ${expected}`);
}

function property(path: string, key: string): string {
  return /^[A-Za-z0-9_-]+(?![\s\S])/.test(key) ? `${path}.${key}` : `${path}[${JSON.stringify(key)}]`;
}

// Never invoke accessors or proxy traps on input; process only own JSON data.
function record(value: unknown, path: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || utilTypes.isProxy(value) || Array.isArray(value)) {
    invalid(path, 'expected a JSON object');
  }
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) invalid(path, 'expected a plain JSON object');
  const result: Record<string, unknown> = Object.create(null);
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string') invalid(path, 'symbol keys are not JSON properties');
    // Quote field names in errors so control characters never reach the terminal unescaped.
    const child = property(path, key);
    if (forbiddenKeys.has(key)) invalid(child, 'unsafe object key');
    const desc = Object.getOwnPropertyDescriptor(value, key);
    if (!desc?.enumerable || !Object.hasOwn(desc, 'value')) invalid(child, 'expected an enumerable data property');
    result[key] = desc.value;
  }
  return result;
}

function object<R extends Fields, O extends Fields>(required: R, optional: O): Decoder<Decoded<R> & Partial<Decoded<O>>> {
  return (value, path) => {
    const values = record(value, path);
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(values)) {
      if (!Object.hasOwn(required, key) && !Object.hasOwn(optional, key)) {
        invalid(property(path, key), 'unknown property');
      }
    }
    for (const key of Object.keys(required)) {
      if (!Object.hasOwn(values, key)) invalid(`${path}.${key}`, 'required property');
      out[key] = required[key](values[key], `${path}.${key}`);
    }
    for (const key of Object.keys(optional)) {
      if (Object.hasOwn(values, key)) out[key] = optional[key](values[key], `${path}.${key}`);
    }
    // Every required/optional field was decoded by its own typed decoder above.
    return out as Decoded<R> & Partial<Decoded<O>>;
  };
}

function array<T>(item: Decoder<T>): Decoder<T[]> {
  return (value, path) => {
    if (utilTypes.isProxy(value) || !Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) {
      invalid(path, 'expected a JSON array');
    }
    for (const key of Reflect.ownKeys(value)) {
      if (key === 'length') continue;
      if (typeof key !== 'string' || String(Number(key)) !== key || !Number.isInteger(Number(key)) || Number(key) < 0 || Number(key) >= value.length) {
        invalid(path, 'unexpected array property');
      }
    }
    const out: T[] = [];
    for (let i = 0; i < value.length; i++) {
      const child = `${path}[${i}]`;
      const desc = Object.getOwnPropertyDescriptor(value, i);
      if (!desc?.enumerable || !Object.hasOwn(desc, 'value')) invalid(child, 'expected an array element');
      out.push(item(desc.value, child));
    }
    return out;
  };
}

function dictionary<T>(key: Decoder<string>, item: Decoder<T>): Decoder<Record<string, T>> {
  return (value, path) => {
    const values = record(value, path);
    // Policy lookups must never fall back to Object.prototype for an absent key.
    const out: Record<string, T> = Object.create(null);
    for (const name of Object.keys(values)) {
      const child = `${path}[${JSON.stringify(name)}]`;
      key(name, child);
      out[name] = item(values[name], child);
    }
    return out;
  };
}

function one<const T extends readonly string[]>(...choices: T): Decoder<T[number]> {
  return (value, path) => {
    const match = choices.find(choice => choice === value);
    if (match === undefined) invalid(path, `expected ${choices.join(' | ')}`);
    return match;
  };
}

const string: Decoder<string> = (value, path) => {
  if (typeof value !== 'string') invalid(path, 'expected a string');
  return value;
};
const nonempty: Decoder<string> = (value, path) => {
  if (typeof value !== 'string' || !/\S/u.test(value)) invalid(path, 'expected a nonblank string');
  return value;
};
const ref: Decoder<string> = (value, path) => {
  if (typeof value !== 'string' || !refPattern.test(value)) invalid(path, 'expected an @dotted reference');
  return value;
};
const boolean: Decoder<boolean> = (value, path) => {
  if (typeof value !== 'boolean') invalid(path, 'expected a boolean');
  return value;
};
const finite: Decoder<number> = (value, path) => {
  if (typeof value !== 'number' || !Number.isFinite(value)) invalid(path, 'expected a finite number');
  return value;
};
const ed25519: Decoder<string> = (value, path) => {
  const pem = typeof value === 'string' && value.length <= 1024 ? pemPattern.exec(value) : null;
  if (typeof value !== 'string' || !pem) invalid(path, 'expected a single Ed25519 public-key PEM');
  try {
    const base64 = pem[1].replace(/\r?\n/g, '');
    const der = Buffer.from(base64, 'base64');
    const publicKey = createPublicKey({key:der, format:'der', type:'spki'});
    // OpenSSL may otherwise accept valid DER followed by additional bytes.
    if (publicKey.asymmetricKeyType === 'ed25519' && publicKey.export({format:'der', type:'spki'}).toString('base64') === base64) return value;
  } catch {
    // Normalize crypto parse errors without exposing key material.
  }
  return invalid(path, 'expected an Ed25519 public-key PEM');
};

const version = one('1.0');
const common = {schemaVersion:version, project:nonempty};
const position: Decoder<number> = (value,path) => {const n=finite(value,path);if(!Number.isSafeInteger(n)||n<1)invalid(path,'expected a positive integer');return n;};
const subject = object({id:ref, kind:nonempty, scope:nonempty, digest:nonempty}, {path:nonempty,name:nonempty,qualifiedName:nonempty,language:nonempty,line:position,column:position});
const edge = object({from:ref, to:ref, kind:one('owns', 'implements', 'calls'), origin:nonempty}, {});
const capabilityShape = object({scope:nonempty, coverage:one('complete', 'partial', 'unknown')}, {reason:nonempty});
const capability: Decoder<Snapshot['capabilities'][number]> = (value, path) => {
  const decoded = capabilityShape(value, path);
  if (decoded.coverage !== 'complete' && decoded.reason === undefined) invalid(`${path}.reason`, 'required for incomplete coverage');
  return decoded;
};
const snapshot = object({...common, revision:nonempty, scopes:array(nonempty), subjects:array(subject),
  edges:array(edge), capabilities:array(capability)}, {type:one('Snapshot')});

const choice = object({id:ref, subject:ref, alternatives:array(string), impact:nonempty, origin:one('agent', 'confirmed')}, {material:boolean});
const change = object({...common, base:nonempty, head:nonempty, changedSubjects:array(ref), choices:array(choice)}, {type:one('Change')});

const input = object({id:ref, digest:nonempty}, {});
const receipt = object({...common, id:nonempty, provider:nonempty, evidenceRef:ref, subject:ref, scope:nonempty,
  inputs:array(input), outcome:one('pass', 'fail', 'inconclusive'), artifactRef:nonempty}, {type:one('Receipt'), counterexample:nonempty});

const source = object({kind:one('answer', 'spec', 'policy'), scope:nonempty}, {digest:nonempty});
const provider = object({via:array(ref), kinds:array(one('proof', 'test', 'observation', 'acceptance')), scopes:array(nonempty), inputs:array(ref)}, {});
const basis = object({kind:one('rule', 'review'), scope:nonempty, digest:nonempty}, {});
const claim = object({scope:nonempty}, {required:boolean});
const conflict: Decoder<[string, string]> = (value, path) => {
  if (utilTypes.isProxy(value) || !Array.isArray(value) || value.length !== 2) invalid(path, 'expected two claim references');
  const refs = array(ref)(value, path);
  return [refs[0], refs[1]];
};
const policy = object({}, {...common, type:one('Policy'), sources:dictionary(ref, source), providers:dictionary(nonempty, provider),
  bases:dictionary(ref, basis), claims:dictionary(ref, claim), conflicts:array(conflict), severity:dictionary(one(...codes), one('info', 'warning', 'error')),
  trustedEdgeOrigins:array(nonempty), risk:dictionary(nonempty, finite), receiptKeys:dictionary(nonempty, ed25519)});

export function decodeSnapshot(value: unknown): Snapshot {
  const {type: _type, ...payload} = snapshot(value, 'Snapshot');
  return payload;
}

export function decodeChange(value: unknown): Change {
  const {type: _type, ...payload} = change(value, 'Change');
  return payload;
}

export function decodeReceipt(value: unknown): Receipt {
  const {type: _type, ...payload} = receipt(value, 'Receipt');
  return payload;
}

export function decodePolicy(value: unknown): Policy {
  const {type: _type, schemaVersion: _version, ...payload} = policy(value, 'Policy');
  return payload;
}
