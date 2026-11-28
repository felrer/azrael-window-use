'use strict';
const path=require('node:path');
const crypto=require('node:crypto');
const net=require('node:net');
const {configuration}=require('./host-config.cjs');
const {createServiceClient}=require('./shared-client.cjs');
const {createCandidateAsync}=require('./service-candidate.cjs');
const registry=require('./service-registry.cjs');
const {createLogger}=require('./logger.cjs');
async function run() {
  const elapsed=()=>Math.round(process.uptime()*1000);
  const index=process.argv.indexOf('--mcp-pipe'),pipeName=process.argv[index+1],token=process.env.WINDOW_USE_PIPE_TOKEN;
  delete process.env.WINDOW_USE_PIPE_TOKEN;
  if(index>=0&&(!(process.platform==='win32'?/^[A-Za-z0-9_-]{1,128}$/.test(pipeName||''):path.isAbsolute(pipeName||'')&&path.basename(pipeName)==='mcp.sock')||!/^[a-f0-9]{64}$/.test(token||'')))throw Error('Start MCP using the WindowUseMCP launcher');
  // No PowerShell or hashing before initialize: an MCP client gives the whole
  // start 30s, and a busy desktop can stretch the desktop identity lookup and
  // candidate hashing past it.
  const base=configuration(undefined,undefined,{deferShared:true});
  const {startMcp,SocketTransport}=require('./mcp.cjs');
  const thread=crypto.randomUUID(),log=createLogger(path.join(base.directory,'logs'),base.version);
  let exitReason='exit',client,ready,closing,starting;
  const aborter=new AbortController();
  process.once('exit',code=>log(code?'warn':'info','adapter','exited',{connectionId:thread,code:exitReason,durationMs:elapsed()}));
  const fatal=error=>{exitReason='uncaught_'+(/^[a-z_]{1,40}$/i.test(error?.code||'')?error.code:'error');process.exitCode=1;setTimeout(()=>process.exit(1),2000).unref();void close().finally(()=>process.exit(1));};
  process.once('uncaughtException',fatal);process.once('unhandledRejection',fatal);
  let socket,transport;
  if(index>=0){socket=net.createConnection(process.platform==='win32'?'\\\\.\\pipe\\'+pipeName:pipeName);await new Promise((resolve,reject)=>{socket.once('connect',resolve);socket.once('error',reject);});await new Promise((resolve,reject)=>socket.write(token+'\n',error=>error?reject(error):resolve()));transport=new SocketTransport(socket);}
  // Tool definitions are static, so MCP initialization never waits for the
  // shared service. Candidate hashing and service start/upgrade run in the
  // background; tool calls wait for them, and a failed start is retried by the
  // next call instead of failing the client's connection timeout.
  function connect(){
    return ready||=(async()=>{
      const started=Date.now();
      await registry.loadWindowsIdentity({timeoutMs:20000,signal:aborter.signal});
      const config=configuration();
      const candidate=await createCandidateAsync(config,{signal:aborter.signal});
      if(closing)throw Object.assign(new Error('Window Use adapter is closing'),{code:'cancelled'});
      // A cold service start or upgrade drain can exceed 15s on a busy desktop.
      const next=starting=createServiceClient({directory:config.sharedDirectory,candidate,startupTimeoutMs:60000});
      try{await next.ensure();}catch(error){await next.dispose().catch(()=>{});throw error;}
      if(closing){await next.dispose().catch(()=>{});throw Object.assign(new Error('Window Use adapter is closing'),{code:'cancelled'});}
      log('info','adapter','service_connected',{connectionId:thread,durationMs:Date.now()-started});
      return client=next;
    })().catch(error=>{ready=null;throw error;}).finally(()=>{starting=null;});
  }
  // Closing cancels a service start in progress so EOF exits promptly.
  function close(){return closing||=(async()=>{aborter.abort();await starting?.dispose();if(client){await client.closeSession(thread).catch(()=>{});await client.dispose();}socket?.destroy();})();}
  // The SDK creates its standard StdioServerTransport when transport is omitted.
  const server=await startMcp({runtime:{thread,call:async(method,args,signal)=>(await connect()).call(thread,method,args,{signal})},log,transport,onClose:()=>void close()});
  const stop=reason=>()=>{if(exitReason==='exit')exitReason=reason;void server.close().finally(close);};
  if(index<0){process.stdin.once('end',stop('stdin_end'));process.stdin.once('close',stop('stdin_close'));}
  process.once('SIGINT',stop('sigint'));process.once('SIGTERM',stop('sigterm'));
  log('info','adapter','started',{connectionId:thread,durationMs:elapsed()});
  // Service start runs after the MCP transport is listening, so initialize and
  // tools/list are answered while the identity lookup and hashing proceed.
  setImmediate(()=>connect().catch(error=>log('warn','service','startup_failed',{connectionId:thread,code:error.code,durationMs:elapsed()})));
  return {server,close};
}
module.exports={run};
