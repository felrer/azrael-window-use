'use strict';
const path=require('node:path');
const crypto=require('node:crypto');
const net=require('node:net');
const {configuration}=require('./host-config.cjs');
const {createServiceClient}=require('./shared-client.cjs');
const {createCandidate}=require('./service-candidate.cjs');
const {createLogger}=require('./logger.cjs');
async function run() {
  const index=process.argv.indexOf('--mcp-pipe'),pipeName=process.argv[index+1],token=process.env.WINDOW_USE_PIPE_TOKEN;
  delete process.env.WINDOW_USE_PIPE_TOKEN;
  if(index>=0&&(!(process.platform==='win32'?/^[A-Za-z0-9_-]{1,128}$/.test(pipeName||''):path.isAbsolute(pipeName||'')&&path.basename(pipeName)==='mcp.sock')||!/^[a-f0-9]{64}$/.test(token||'')))throw Error('Start MCP using the WindowUseMCP launcher');
  const config=configuration();
  const {startMcp,SocketTransport}=require('./mcp.cjs');
  const thread=crypto.randomUUID(),log=createLogger(path.join(config.directory,'logs'),config.version);
  let socket,transport;
  if(index>=0){socket=net.createConnection(process.platform==='win32'?'\\\\.\\pipe\\'+pipeName:pipeName);await new Promise((resolve,reject)=>{socket.once('connect',resolve);socket.once('error',reject);});await new Promise((resolve,reject)=>socket.write(token+'\n',error=>error?reject(error):resolve()));transport=new SocketTransport(socket);}
  // Tool definitions are static, so MCP initialization never waits for the
  // shared service. Candidate hashing and service start/upgrade run in the
  // background; tool calls wait for them, and a failed start is retried by the
  // next call instead of failing the client's connection timeout.
  let client,ready,closing;
  function connect(){
    return ready||=(async()=>{
      // A cold service start or upgrade drain can exceed 15s on a busy desktop.
      const next=createServiceClient({directory:config.sharedDirectory,candidate:createCandidate(config),startupTimeoutMs:60000});
      try{await next.ensure();}catch(error){await next.dispose().catch(()=>{});throw error;}
      if(closing){await next.dispose().catch(()=>{});throw Object.assign(new Error('Window Use adapter is closing'),{code:'cancelled'});}
      return client=next;
    })().catch(error=>{ready=null;throw error;});
  }
  connect().catch(error=>log('warn','service','startup_failed',{code:error.code}));
  function close(){return closing||=(async()=>{if(client){await client.closeSession(thread).catch(()=>{});await client.dispose();}socket?.destroy();})();}
  // The SDK creates its standard StdioServerTransport when transport is omitted.
  const server=await startMcp({runtime:{thread,call:async(method,args,signal)=>(await connect()).call(thread,method,args,{signal})},log,transport,onClose:()=>void close()});
  if(index<0){process.stdin.once('end',()=>void server.close().finally(close));process.stdin.once('close',()=>void server.close().finally(close));}
  process.once('SIGINT',()=>void server.close().finally(close));process.once('SIGTERM',()=>void server.close().finally(close));
  return {server,close};
}
module.exports={run};
