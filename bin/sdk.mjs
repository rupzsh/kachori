#!/usr/bin/env node
import { lstat, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import * as typescript from '../src/emit-typescript.mjs';
import * as python from '../src/emit-python.mjs';
import { validate, diff } from '../src/spec.mjs';
import { renderWorkflow } from '../src/workflow.mjs';
import { prepareRelease } from '../src/proposal.mjs';

const usage = 'Usage: sdk generate --spec FILE --language typescript|python --name NAME --version X.Y.Z --out NEW_DIR\n       sdk diff OLD NEW [--fail-on-breaking]\n       sdk workflow --spec FILE --typescript-name NAME --python-name NAME --version X.Y.Z [--output sdk]';
const str = { type: 'string' };
const MAX = 8 * 1024 * 1024;
async function input(path) {
  const file = await stat(path);
  if (!file.isFile() || file.size > MAX) throw new Error('Spec must be a regular JSON file no larger than 8 MiB');
  return validate(JSON.parse(await readFile(path, 'utf8')));
}
function requireFields(values, fields) {
  for (const field of fields) if (!values[field]) throw new Error('Missing --' + field);
}
async function main([cmd, ...args]) {
  if (cmd === '--help' || cmd === 'help') return console.log(usage);
  if (cmd === 'generate') {
    const { values } = parseArgs({args,options:{spec:str,language:str,name:str,version:str,out:str}});
    requireFields(values,['spec','language','name','version','out']);
    const emitter = new Map([['typescript',typescript],['python',python]]).get(values.language);
    if (!emitter) throw new Error('Choose typescript or python');
    const spec = await input(values.spec);
    const files = emitter.emit(spec,{name:values.name,version:values.version});
    const target = resolve(values.out);
    const entries = Object.entries(files);
    for (const [name, body] of entries) {
      if (name.split('/').some(part => !part || part === '.' || part === '..' || part.includes('\\')) || typeof body !== 'string') {
        throw new Error('Invalid generated file: ' + name);
      }
      if (!resolve(target,name).startsWith(target+sep)) throw new Error('Invalid output path');
    }
    const parent = await lstat(dirname(target));
    if (!parent.isDirectory() || parent.isSymbolicLink()) throw new Error('Output parent must be an existing directory');
    await mkdir(target);
    for (const [name, body] of entries) {
      const path = resolve(target,name);
      if (dirname(path) !== target) await mkdir(dirname(path),{recursive:true});
      await writeFile(path,body,{flag:'wx'});
    }
    console.log('Generated ' + entries.length + ' files in ' + basename(target));
    return;
  }
  if (cmd === 'diff') {
    const {values,positionals} = parseArgs({args,allowPositionals:true,options:{'fail-on-breaking':{type:'boolean'}}});
    if (positionals.length !== 2) throw new Error('Pass old and new JSON specs');
    const [oldSpec,newSpec] = await Promise.all(positionals.map(input));
    const result = diff(oldSpec,newSpec);
    console.log(JSON.stringify(result,null,2));
    if (result.breaking && values['fail-on-breaking']) process.exitCode = 2;
    return;
  }
  if (cmd === 'propose') {
    const {values,positionals} = parseArgs({args,allowPositionals:true,options:{'current-version':str,'typescript-name':str,'python-name':str}});
    requireFields(values,['current-version','typescript-name','python-name']);
    if (positionals.length !== 2) throw new Error('Pass old and new JSON specs');
    const [oldSpec,newSpec] = await Promise.all(positionals.map(input));
    const proposal = prepareRelease(oldSpec,newSpec,{currentVersion:values['current-version'],typescriptName:values['typescript-name'],pythonName:values['python-name']});
    console.log(JSON.stringify(proposal,null,2));
    return;
  }
  if (cmd === 'workflow') {
    const {values} = parseArgs({args,options:{spec:str,'typescript-name':str,'python-name':str,version:str,output:str}});
    requireFields(values,['spec','typescript-name','python-name','version']);
    process.stdout.write(renderWorkflow({spec:values.spec,typescriptName:values['typescript-name'],pythonName:values['python-name'],version:values.version,output:values.output}));
    return;
  }
  throw new Error(usage);
}
main(process.argv.slice(2)).catch(error => {
  console.error('sdk:',error.code === 'EEXIST' ? 'Output already exists; choose a new directory.' : error.message);
  process.exitCode = 1;
});
