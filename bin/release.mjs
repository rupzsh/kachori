import { readFileSync, writeFileSync, mkdirSync, readdirSync, lstatSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { prepareRelease } from '../src/proposal.mjs';
import { validate } from '../src/spec.mjs';

const read = path => JSON.parse(readFileSync(path, 'utf8'));
const state = read('sdk/state.json');
const previous = read('sdk/contract.json');
const current = read('api.json');
validate(previous);
validate(current);
const options = {...state, currentVersion: state.version};
const baseline = prepareRelease(previous, previous, options);
const next = prepareRelease(previous, current, options);
const command = process.argv[2];

function checkTree(dir, expected) {
  if (!lstatSync(dir).isDirectory()) throw Error('Invalid directory ' + dir);
  const paths = readdirSync(dir, {recursive:true}).filter(path => {
    const stat = lstatSync(join(dir,path));
    if (stat.isSymbolicLink()) throw Error('Unexpected symlink ' + path);
    return !stat.isDirectory();
  });
  if (paths.length !== Object.keys(expected).length || paths.some(path =>
    !Object.hasOwn(expected,path) || readFileSync(join(dir,path),'utf8') !== expected[path])) {
    throw Error('Generated SDK drift in ' + dir);
  }
}

if (!lstatSync('sdk').isDirectory()) throw Error('Invalid SDK directory');
for (const path of ['sdk/state.json','sdk/contract.json']) {
  if (!lstatSync(path).isFile()) throw Error('Invalid release file ' + path);
}
for (const [lang,files] of Object.entries(baseline.files)) checkTree('sdk/'+lang, files);
if (command === 'prepare') {
  if (next.bump !== 'none') {
    for (const [lang,files] of Object.entries(next.files)) {
      for (const [path,content] of Object.entries(files)) {
        const target = join('sdk',lang,path);
        mkdirSync(dirname(target), {recursive:true});
        writeFileSync(target, content);
      }
    }
    writeFileSync('sdk/contract.json', JSON.stringify(current,null,2)+'\n');
    writeFileSync('sdk/state.json', JSON.stringify({...state,version:next.version},null,2)+'\n');
    console.log(next.prBody.split('This proposal did not')[0].trim());
  }
} else if (command === 'verify') {
  if (next.bump !== 'none') throw Error('Pending API changes. Run npm run release:prepare');
  console.log('Verified SDKs',state.version);
} else throw Error('Expected prepare or verify');
