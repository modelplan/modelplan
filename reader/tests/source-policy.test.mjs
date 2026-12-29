import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdir,writeFile,unlink,rmdir} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
const repo=new URL('../../',import.meta.url);
const root=fileURLToPath(repo);
function check(){return execFileSync(process.execPath,['scripts/check-source-policy.mjs'],{cwd:root,encoding:'utf8',stdio:['ignore','pipe','pipe']})}
test('the real public policy gate rejects private source, official assets and owner paths in verification/tools',async()=>{
 assert.match(check(),/verified/);
 const cases=[['server/','__source_policy_probe__.txt'],['core/','__scoring_probe__.mjs'],['codex/ui/kit/','__source_policy_probe__.svg']];
 for(const directory of ['desktop/native/verification/','tools/'])
  for(const literal of ['/mnt/private/ledger','/home/private/ledger','guardianGO','m1Released','coordinatorConfirmed'])
   cases.push([directory,'__owner_path_probe__.txt',literal]);
 for(const [directory,name,content='Synthetic policy probe; not production data.'] of cases){
  const file=new URL(name,new URL(directory,repo));
  const created=[];
  let wroteProbe=false;
  try{
   let parent=repo;
   for(const part of directory.split('/').filter(Boolean)){
    parent=new URL(part+'/',parent);
    try{
     await mkdir(parent);
     created.unshift(parent);
    }catch(e){if(e.code!=='EEXIST')throw e}
   }
   await writeFile(file,content,{flag:'wx'});
   wroteProbe=true;
   assert.throws(check,error=>{
    if(content.startsWith('/'))assert.match(String(error.stderr),/verification\/tools must use configured paths/);
    else if(['guardianGO','m1Released','coordinatorConfirmed'].includes(content))assert.match(String(error.stderr),/release approval fields belong only/);
    else assert.match(error.message,/Command failed/);
    return true;
   });
  }
  finally{
   if(wroteProbe)await unlink(file);
   for(const path of created)await rmdir(path);
  }
 }
 assert.match(check(),/verified/);
});
