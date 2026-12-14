'use strict';
// Retain: typed characters once reached the user's window because focus returned
// before the target had consumed them. Uses two owned windows on the real desktop:
// the model types into a slow one while the other stands for the user's window.
// Usage: node scripts/verify-input-drain.cjs [--runtime <multi-pointer runtime>] [--rounds <n>] [--delays <ms,ms>]
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {spawn,spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'..'),option=(name,fallback)=>{const i=process.argv.indexOf(name);return i<0?fallback:process.argv[i+1];};
const runtimeDirectory=path.resolve(option('--runtime',path.join(root,'artifacts/runtime/multi-pointer'))),rounds=Number(option('--rounds',5)),delays=option('--delays','0,5,20,60,150,300').split(',').map(Number);
const {createBroker}=require('../vendor/azrael/multi-pointer-mcp.cjs');
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms)),TEXT='typed 0123456789';
async function until(read,label,timeout=10000){const end=Date.now()+timeout;do{const value=read();if(value)return value;await wait(50);}while(Date.now()<end);throw Error('Timed out: '+label);}
async function main(){
  const run=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'window-use-drain-')),fixture=path.join(run,'drain-fixture.exe'),children=[];
  let failures=0,serial=0,retries=5;
  try{
    const built=spawnSync('C:/Windows/Microsoft.NET/Framework64/v4.0.30319/csc.exe',['/nologo','/target:winexe','/out:'+fixture,'/r:System.Windows.Forms.dll','/r:System.Drawing.dll',path.join(__dirname,'drain-fixture.cs')],{encoding:'utf8',windowsHide:true});
    if(built.status!==0)throw Error(built.stdout+built.stderr);
    const open=async(name,delay,left)=>{const report=path.join(run,name);const child=spawn(fixture,[report,String(delay),String(left)]);children.push(child);const info=await until(()=>fs.existsSync(report)&&JSON.parse(fs.readFileSync(report,'utf8')),name+' window');return {...info,child,text:()=>fs.readFileSync(report+'.text','utf8'),input:()=>fs.readFileSync(report+'.input','utf8'),active:()=>fs.readFileSync(report+'.active','utf8')==='1'};};
    for(const delay of delays)for(let round=0;round<(delay<60?rounds:1);round++){
      const id=delay+'-'+(++serial),target=await open('target-'+id,delay,60),user=await open('user-'+id,0,640);await wait(300);
      const targets=path.join(run,'targets-'+id+'.json');
      fs.writeFileSync(targets,JSON.stringify({schema:1,targets:[{id:'selected',pid:target.pid,hwnd:target.hwnd,createdFileTime:target.created,executable:fixture}]}));
      const broker=createBroker({runtimeDirectory,targetsFile:targets});let result,error,returned=false,physical=false;
      try{
        await broker.call('collaboration',{enabled:true});
        await broker.call('create_pointer',{pointerId:'model',targetId:'selected',x:target.x,y:target.y});
        result=await broker.call('batch',{pointerId:'model',maxMs:2000,steps:[{action:'click',button:'left'},{action:'text',text:TEXT}]});
        await wait(150);const input=user.input();
        await until(()=>target.text()===TEXT,'typed text',TEXT.length*delay+4000).catch(()=>{});await wait(delay?2500:300);returned=user.active();physical=user.input()!==input;
      }catch(caught){error=caught;}finally{await broker.close();}
      const typed=target.text(),leaked=user.text(),passed=!error&&typed===TEXT&&leaked===''&&returned;// Someone used the PC: focus returns at once by design, so run it again.
      const disturbed=!passed&&physical&&leaked===''&&retries-->0;if(disturbed)round--;else if(!passed)failures++;
      console.log((passed?'PASS':disturbed?'RETRY (physical input)':'FAIL')+' delay '+delay+'ms target '+JSON.stringify(typed)+' user '+JSON.stringify(leaked)+' focus '+(returned?'returned':'NOT returned')+' '+JSON.stringify(result?.inputDrain??null)+' '+(result?.keyboardReservation?.restoreOutcome??'')+(error?' '+error.message+' '+JSON.stringify(error.details??null).slice(0,4000):''));
      target.child.kill();user.child.kill();await wait(200);
    }
  }finally{for(const child of children)child.kill();await wait(300);fs.rmSync(run,{recursive:true,force:true});}
  process.exitCode=failures?1:0;
}
main().catch(error=>{console.error(error);process.exitCode=1;});
