'use strict';
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {hashFileSync,hashFile}=require('./file-hash.cjs');
// Lists the identity inputs without hashing them; createCandidate hashes them
// synchronously and createCandidateAsync streams them.
function candidatePlan({executable=process.env.AZ_WINDOW_USE_HOST_EXECUTABLE,appRoot=path.resolve(__dirname,'..'),runtimeDirectory,args,packaged=false,node=process.env.AZ_WINDOW_USE_NODE||process.execPath,platform=process.platform}={}) {
  if(!path.isAbsolute(executable||'')||!path.isAbsolute(node))throw Error('Absolute host and Node executables required');
  const pkg=JSON.parse(fs.readFileSync(path.join(appRoot,'package.json'),'utf8')),files=[];
  function add(file){if(!files.includes(file)){if(files.length>=128)throw Error('Service candidate exceeds 128 identity files');fs.statSync(file);files.push(file);}}
  function walk(directory){for(const entry of fs.readdirSync(directory,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){if(entry.isSymbolicLink())throw Error('Linked service inputs are unsupported');const file=path.join(directory,entry.name);if(entry.isDirectory())walk(file);else if(entry.isFile())add(file);}}
  return {pkg,executable,packaged,appRoot,collect(receipt){
    if(receipt)add(receipt);
    add(path.join(appRoot,'package.json'));walk(path.join(appRoot,'src'));walk(path.join(appRoot,'vendor'));add(node);
    if(runtimeDirectory){walk(runtimeDirectory);if(platform==='win32')walk(path.join(path.dirname(runtimeDirectory),'multi-pointer'));}
    return files;
  },launchArgs:args||['--shared-service',...(runtimeDirectory?['--runtime-directory',runtimeDirectory]:[])]};
}
function finish(plan,files,executableSha256){
  const identity=crypto.createHash('sha256').update(JSON.stringify([plan.executable,executableSha256,plan.launchArgs,files])).digest('hex').slice(0,24);
  return {id:'window-use-'+identity,version:plan.pkg.version,protocol:1,schema:1,executable:plan.executable,executableSha256,args:plan.launchArgs,files};
}
function createCandidate(options) {
  const plan=candidatePlan(options);
  const receipt=plan.packaged?require('./dependency-integrity.cjs').verifyDependencies(plan.appRoot):undefined;
  const files=plan.collect(receipt).map(file=>({path:file,sha256:hashFileSync(file)}));
  return finish(plan,files,hashFileSync(plan.executable));
}
async function createCandidateAsync(options,{signal}={}) {
  const plan=candidatePlan(options);
  const receipt=plan.packaged?await require('./dependency-integrity.cjs').verifyDependenciesAsync(plan.appRoot):undefined;
  const files=[];for(const file of plan.collect(receipt)){signal?.throwIfAborted();files.push({path:file,sha256:await hashFile(file)});}
  return finish(plan,files,await hashFile(plan.executable));
}
module.exports={createCandidate,createCandidateAsync};
