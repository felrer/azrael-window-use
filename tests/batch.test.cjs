'use strict';
// Batch contract: prevent public/legacy schema drift, stale references, partial
// replay or unauthorized images when observation and control paths are rewired.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { fixtureExecutable } = require('./fixture-paths.cjs');
const { createRuntime } = require('../src/runtime.cjs');
const { PermissionService } = require('../src/permissions.cjs');
const { callResult, toolDefinitions, createProtocol } = require('../vendor/azrael/window-control-mcp.cjs');
const { windowError } = require('../vendor/azrael/window-control-errors.cjs');
const capture = {action:'capture'}, inspect = {action:'inspect'};
const click = {action:'click',points:[[11,22]],button:'left'};
const selector = {name:'Apply'}, invoke = {action:'invoke',selector};
const condition = {selector,property:'exists',equals:true};

async function fixture(t, caps = {}) {
  const root = path.resolve(__dirname,'../artifacts/verification/unit');
  fs.mkdirSync(root,{recursive:true});
  const directory = fs.mkdtempSync(path.join(root,'batch-'));
  const permissions = new PermissionService({directory,selfExecutables:[fixtureExecutable('Self.exe')]});
  permissions.save({mode:'full'});
  const window = {hwnd:'1234',pid:42,processCreated:'abcd',executable:fixtureExecutable('Apps/Batch.exe'),
    title:'fixture',minimized:false,widthPx:300,heightPx:200,dpi:96};
  const captureGeometry = {originX:-300,originY:120,widthPx:300,heightPx:200,dpi:96};
  const effects = [], reads = [];
  let serial = 0;
  const backend = {
    getCapabilities:async()=>caps,
    async request(method, args) {
      if (method === 'listWindows') return [window];
      if (method === 'status') return {window,captureGeometry};
      if (method === 'act') { effects.push(args.action); return {window}; }
      reads.push(method);
      assert.ok(['inspect','observe'].includes(method));
      const observationId = 'obs'+(++serial);
      const elements = [{id:'id'+serial,controlType:'Button',name:'Apply'}, {id:'secret',name:'secret',controlType:'Edit',isPassword:true,value:'hidden'}];
      if (method === 'inspect') return {window,observationId,elements,elementsTruncated:false};
      const image = {mimeType:'image/png',data:backend.data || Buffer.from(observationId).toString('base64')};
      return {window,observationId,frameTimestamp:String(serial),...captureGeometry,captureGeometry,
        image,elements:args.includeUIA ? elements : [],elementsTruncated:false};
    }, async dispose(){}
  };
  const switchedInput = {
    async input(thread,target,packet,guard) {
      await guard(); effects.push(packet);
      if (switchedInput.error) throw switchedInput.error;
      return {delivered:true};
    }, async release(){}, async dispose(){}
  };
  const runtime = createRuntime({directory,permissions,backend,switchedInput});
  t.after(async()=>{
    await runtime.dispose();permissions.dispose();
    fs.rmSync(directory,{recursive:true});
    assert.equal(fs.existsSync(directory),false);
  });
  const windowId = (await runtime.call('list_windows',{})).candidates[0].windowId;
  const run = (steps,extra={},signal)=>runtime.call('batch',{windowId,steps,...extra},signal);
  return {run,windowId,permissions,runtime,effects,reads,backend,switchedInput};
}

test('one public batch schema; existing direct requests keep their private validation',async t=>{
  const defs=toolDefinitions();
  assert.equal(defs.filter(d=>d.name==='batch').length,1);
  const schema=name=>defs.find(d=>d.name===name).inputSchema;
  for(const name of ['switched_input','desktop_input'])
    assert.ok(!schema(name).properties.input.oneOf.some(d=>d.properties.action?.enum.includes('batch')));
  assert.equal(schema('run_task_macro').properties.definition,undefined);
  assert.ok(schema('run_task_macro').required.includes('macroId'));
  const {runtime,windowId,effects}=await fixture(t);
  const protocol=createProtocol({relay:(_,tool,args)=>runtime.call(tool,args)});
  const reply=await protocol({id:1,jsonrpc:'2.0',method:'tools/call',params:{name:'run_task_macro',
    arguments:{windowId,definition:{schema:1,steps:[invoke]}},_meta:{threadId:'a'.repeat(32),'codex/sandbox-state-meta':{permissionProfile:{type:'disabled'}}}}});
  assert.equal(reply.result.isError,false);
  assert.deepEqual(effects,['invoke']);
  assert.equal(reply.result.content[1].type,'image');
  const observationId=JSON.parse(reply.result.content[0].text).finalObservation.observationId;
  const input={action:'batch',points:[[10,20]],steps:[{action:'click',button:'left'}]};
  await runtime.call('switched_input',{windowId,observationId,input});
  assert.equal(effects[1].action,'batch');
  await assert.rejects(runtime.call('switched_input',{windowId,observationId,input:{...input,extra:true}}),
    {code:'invalid_request'});
});

test('batch emits ordered PNGs and only the final live references; one native FIFO per group',async t=>{
  const {run,runtime,windowId,effects}=await fixture(t);
  const both={...capture,includeUIA:true};
  const raw=await run([both,click,{action:'wait',durationMs:5},{action:'text',text:'private'},
    {action:'press',keys:[13]},invoke,{action:'wait_for',condition,timeoutMs:50},both]);
  const wire=callResult(raw);
  assert.equal(wire.isError,false);
  const text=JSON.parse(wire.content[0].text);
  assert.equal(text.steps.length,8);
  assert.deepEqual(text.observations.map(o=>[o.stepIndex,o.imageIndex]),[[0,0],[7,1]]);
  assert.deepEqual(wire.content.slice(1).map(i=>Buffer.from(i.data,'base64').toString()),['obs1','obs4']);
  assert.doesNotMatch(wire.content[0].text,/private|hidden|obs1|id1/);
  assert.equal(effects.length,2);
  assert.equal(effects[0].action,'batch');
  assert.deepEqual(effects[0].steps[0],{action:'click',button:'left',x:-289,y:142});
  assert.equal(effects[0].steps.length,4);
  assert.equal(effects[1],'invoke');
  assert.equal(text.observations[1].observationId,'obs4');
  await runtime.call('invoke',{windowId,observationId:'obs4',elementId:'id4'});
  const noImage=await run([invoke,inspect]);
  assert.equal(callResult(noImage).content.length,1);
  assert.equal(noImage.observationRequired,false);
  const changed=await run([capture,invoke]);
  assert.equal(changed.observations[0].observationId,undefined);
  assert.equal(changed.observationRequired,true);
});

test('batch rejects unsupported or invalid tails before mutation, including physical key and wait limits',async t=>{
  const caps={platform:'linux',sessionType:'wayland',windowCapture:false};
  const {run,effects,reads}=await fixture(t,caps);
  const denied=await run([invoke,capture]);
  assert.equal(denied.error.stepIndex,1);
  assert.equal(denied.error.code,'unsupported_action');
  assert.equal(denied.actionExecuted,false);
  Object.assign(caps,{platform:'darwin',windowCapture:true,sessionType:undefined});
  for(const step of [click,{...capture,includeUIA:true}]){
    const r=await run([invoke,step]);
    assert.equal(r.error.stepIndex,1);
    assert.equal(r.error.code,'unsupported_action');
  }
  caps.platform='win32';
  for (const bad of [[...Array(5).fill(capture)],[capture,click,{action:'press',keys:[17]}],
    [capture,click,{action:'text',text:'x',points:[[1,2]]}],[capture,inspect,click],
    [{action:'wait_for',condition},{action:'wait',durationMs:1}],[{action:'wait',durationMs:0}],
    [capture,click,{action:'wait',durationMs:750},click],[{...capture,unknown:1}],[...Array(32).fill(inspect)]])
    await assert.rejects(run([invoke,...bad]),{code:'invalid_request'});
  assert.deepEqual(effects,[]);assert.deepEqual(reads,[]);
  assert.equal(callResult(await run(Array(4).fill(capture))).content.length,5);
});

test('read-only batch retains no authority after cancellation; failed assertions return only safe history',async t=>{
  const {run,permissions,effects,reads,backend}=await fixture(t);
  permissions.save({mode:'observe'});
  const failure=await run([capture,{action:'assert',condition:{...condition,equals:false}},capture]);
  assert.equal(failure.error.code,'condition_failed');
  assert.equal(failure.error.stepIndex,1);
  assert.equal(callResult(failure).content.length,2);
  assert.equal(failure.observations[0].observationId,undefined);
  await assert.rejects(run([capture,invoke]),{code:'permission_denied'});
  assert.deepEqual(reads,['observe','inspect']);
  const controller=new AbortController();
  const request=backend.request;
  backend.request=async(method,args)=>{
    const result=await request(method,args);
    if(method==='observe')setImmediate(()=>controller.abort());
    return result;
  };
  const pending=run([capture,{action:'wait',durationMs:500},capture],{},controller.signal);
  const cancelled=await pending;
  assert.equal(cancelled.status,'failed');
  assert.deepEqual(cancelled.observations,[]);
  assert.deepEqual(effects,[]);
});

test('revocation discards already collected images even during result teardown', async t=>{
  const {run,permissions,backend,effects}=await fixture(t);
  backend.hideOverlay=async()=>{ delete backend.hideOverlay; permissions.stop(); };
  await assert.rejects(run([invoke,capture]),{code:'cancelled'});
  assert.deepEqual(effects,['invoke']);
});

test('a replacement window during consecutive reads cannot receive input or release history',async t=>{
  const {run,backend,effects}=await fixture(t);
  const request=backend.request;
  backend.request=async(method,args)=>{
    const result=await request(method,args);
    if(method==='inspect') result.window={...result.window,pid:999};
    return result;
  };
  const result=await run([capture,inspect,invoke]);
  assert.equal(result.error.stepIndex,1);
  assert.deepEqual(result.observations,[]);
  assert.deepEqual(effects,[]);
});

test('a timed-out native read cannot resume its batch when it eventually completes',async t=>{
  const {run,backend,effects}=await fixture(t);
  const request=backend.request, entered=Promise.withResolvers(), finish=Promise.withResolvers();
  backend.request=async(method,args)=>{
    if(method==='inspect') { entered.resolve(); await finish.promise; }
    return request(method,args);
  };
  t.mock.timers.enable({apis:['setTimeout']});
  const pending=run([capture,inspect,invoke]);
  await entered.promise;
  t.mock.timers.tick(20000);
  const result=await pending;
  finish.resolve();
  t.mock.timers.reset();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(result.error.code,'timeout');
  assert.deepEqual(result.observations,[]);
  assert.deepEqual(effects,[]);
});

test('batch enforces aggregate image bytes and never sends the next input',async t=>{
  const {run,backend,effects}=await fixture(t);
  backend.data='A'.repeat(8*1024*1024);
  const result=await run([capture,capture,capture,capture,invoke]);
  assert.equal(result.error.stepIndex,3);
  assert.equal(result.observations.length,3);
  assert.equal(result.observations.at(-1).observationId,undefined);
  assert.deepEqual(effects,[]);
});

test('partial native completion maps back to original steps and never replays',async t=>{
  const {run,switchedInput,effects}=await fixture(t);
  switchedInput.error=windowError('state_changed','interrupted',{mutationOutcome:'unknown',
    switchedInputDetails:{batch:{completedSteps:1,failedStep:1,totalSteps:2,completed:false}}});
  const r=await run([capture,click,{action:'text',text:'secret'},invoke]);
  assert.equal(r.status,'failed');
  assert.equal(r.error.stepIndex,2);
  assert.equal(r.error.mutationOutcome,'unknown');
  assert.deepEqual(r.steps.map(s=>s.status),['completed','completed','failed']);
  assert.equal(effects.length,1);
  assert.equal(r.observations.length,1);
});
