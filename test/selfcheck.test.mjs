import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const script=readFileSync(new URL('../scripts/selfcheck.mjs',import.meta.url),'utf8');
test('protected runner points trusted unit tests to the candidate artifact',()=>{
 assert.match(script, /WANNA_TEST_DIST=\/candidate\/dist/);
 assert.match(script, /args\.push\('--change'/);
});
