'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const readline = require('node:readline');
const { StringDecoder } = require('node:string_decoder');
const { TOOLS } = require('./window-control-policy.cjs');
const { CURVE_GUIDE, BATCH_GUIDE } = require('./window-input-guidance.cjs');
const { windowError, expectedError, errorPayload, fromPayload } = require('./window-control-errors.cjs');
function parseThreadMetadata(meta) {
  const hasHeader = meta && Object.hasOwn(meta, 'x-codex-turn-metadata');
  let value = meta?.['x-codex-turn-metadata'];
  if (hasHeader) {
    if (typeof value === 'string') { try { value = JSON.parse(value); } catch { throw expectedError('Trusted Codex turn metadata required'); } }
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw expectedError('Trusted Codex turn metadata required');
  }
  const threadId = hasHeader ? value.thread_id : meta?.threadId;
  if (threadId === undefined && !hasHeader) throw expectedError('Trusted Codex turn metadata required');
  if (typeof threadId !== 'string' || !/^(?:[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}|[A-Za-z0-9_-]{32,128})$/.test(threadId)) throw expectedError('Invalid trusted thread identifier');
  if (meta.threadId !== undefined && meta.threadId !== threadId) throw expectedError('Conflicting trusted thread identifier');
  return threadId;
}
function relayMetadata(meta) {
  parseThreadMetadata(meta);
  const sandboxState = meta?.['codex/sandbox-state-meta'];
  const permissionProfile = sandboxState?.permissionProfile;
  let nativePermissionReason;
  if (!Object.hasOwn(meta, 'codex/sandbox-state-meta')) nativePermissionReason = 'missing';
  else if (!sandboxState || typeof sandboxState !== 'object' || Array.isArray(sandboxState)) nativePermissionReason = 'malformed';
  else if (!Object.hasOwn(sandboxState, 'permissionProfile')) nativePermissionReason = 'missing';
  else if (!permissionProfile || typeof permissionProfile !== 'object' || Array.isArray(permissionProfile) || !Object.hasOwn(permissionProfile, 'type') || typeof permissionProfile.type !== 'string' || !permissionProfile.type.length || Object.keys(permissionProfile).some(key => key !== 'type')) nativePermissionReason = 'malformed';
  else if (permissionProfile.type !== 'disabled') nativePermissionReason = 'not_disabled';
  if (nativePermissionReason) throw windowError('permission_denied', 'Native Disabled permission profile required', { stage: 'permission', nativePermissionReason, actionExecuted: false });
  const selected = {};
  selected['codex/sandbox-state-meta'] = { permissionProfile: { type: 'disabled' } };
  if (Object.hasOwn(meta, 'threadId')) selected.threadId = meta.threadId;
  if (Object.hasOwn(meta, 'x-codex-turn-metadata')) {
    const nested = typeof meta['x-codex-turn-metadata'] === 'string' ? JSON.parse(meta['x-codex-turn-metadata']) : meta['x-codex-turn-metadata'];
    const trusted = { thread_id: nested.thread_id };
    for (const key of ['turn_id']) {
      if (Object.hasOwn(nested, key)) {
        if (typeof nested[key] !== 'string' || !nested[key].length || nested[key].length > 256 || /[\x00-\x1f]/.test(nested[key])) throw expectedError('Invalid native turn context');
        trusted[key] = nested[key];
      }
    }
    selected['x-codex-turn-metadata'] = trusted;
  }
  return selected;
}
function toolDefinitions() {
  // Backends report actual availability and limits through context capabilities.
  if (!['win32','darwin','linux'].includes(process.platform)) return [];
  const selector = {type:'object',properties:{name:{type:'string'},automationId:{type:'string'},controlType:{type:'string'}},anyOf:[{required:['name']},{required:['automationId']}],additionalProperties:false};
  const fullSelector = {...selector,properties:{...selector.properties,ancestor:selector}};
  const parameter = {type:'object',properties:{parameter:{type:'string'}},required:['parameter'],additionalProperties:false};
  const condition = {type:'object',properties:{selector:fullSelector,property:{enum:['exists','enabled','value','selected','toggleState','expandState']},equals:{anyOf:[{type:'string'},{type:'boolean'},parameter]}},required:['selector','property','equals'],additionalProperties:false};
  condition.allOf = [{if:{properties:{property:{enum:['exists','enabled','selected']}}},then:{properties:{equals:{type:'boolean'}}}}];
  const definition = {type:'object',properties:{schema:{const:1},id:{type:'string'},name:{type:'string'},parameters:{type:'array',items:{type:'string'},uniqueItems:true,maxItems:32},steps:{type:'array',minItems:1,maxItems:32,items:{type:'object',properties:{action:{enum:['invoke','set_value','toggle','select','expand','collapse','scroll','press_key','wait_for','assert','capture']},selector:fullSelector,value:{anyOf:[{type:'string',maxLength:32768},parameter,{type:'object',properties:{horizontal:{type:'integer',minimum:-2,maximum:2},vertical:{type:'integer',minimum:-2,maximum:2}},required:['horizontal','vertical'],additionalProperties:false}]},key:{enum:require('./window-task-macros.cjs').KEYS},condition,postcondition:condition,timeoutMs:{type:'integer',minimum:0,maximum:10000}},required:['action'],additionalProperties:false}}},required:['schema','steps'],additionalProperties:false};
  const discovery = ['context','capture_desktop','desktop_input','release_desktop_input','list_windows','list_task_macros','save_task_macro'];
  const cooperativeSchemaAvailable=require('node:fs').existsSync(path.join(__dirname,'window-switched-input.cjs'));
  const definitions = TOOLS.filter(name=>name!=='select_window'&&(cooperativeSchemaAvailable||!['switched_input','release_switched_input','desktop_input','release_desktop_input'].includes(name))).map(name => {
    const properties = discovery.includes(name) ? {} : {windowId:{type:'string',minLength:1,description:'Stable opaque window ID from list_windows for this thread and exact window.'}};
    const required = discovery.includes(name) ? [] : ['windowId'];
    if(['invoke','set_value','toggle','select','expand','collapse','scroll','press_key'].includes(name)) {
      properties.observationId = {type:'string'}; properties.elementId = {type:'string'}; required.push('observationId','elementId');
      if(name === 'set_value' || name === 'scroll') {properties.value = name === 'scroll' ? {type:'object',properties:{horizontal:{type:'integer',minimum:-2,maximum:2},vertical:{type:'integer',minimum:-2,maximum:2}},required:['horizontal','vertical'],additionalProperties:false} : {type:'string',maxLength:32768}; required.push('value');}
      if(name === 'press_key') {properties.key = {enum:require('./window-task-macros.cjs').KEYS};required.push('key');}
    }
    if(name === 'switched_input') {properties.observationId={type:'string'};properties.input=require('./window-input-coordinates.cjs').inputSchema();required.push('observationId','input');}
    if(name === 'desktop_input') {properties.observationId={type:'string'};properties.input=require('./window-input-coordinates.cjs').inputSchema(true);required.push('observationId','input');}
    if(name === 'context') properties.guideVersion = {type:'string'};
    if(name === 'capture') properties.includeUIA = {type:'boolean',default:false,description:'Also retrieve a bounded UIA summary (up to 20 elements) under the same observationId. Default false skips UIA extraction.'};
    if(name === 'inspect') {
      properties.mode={enum:['summary','find','read','changes'],default:'summary'};
      properties.limit={type:'integer',minimum:1,maximum:100,default:20};
      properties.query={type:'object',properties:{name:{type:'object',properties:{equals:{type:'string',maxLength:512},contains:{type:'string',maxLength:512}},additionalProperties:false,oneOf:[{required:['equals']},{required:['contains']}]},automationId:{type:'string',maxLength:512},controlType:{type:'string',maxLength:512}},additionalProperties:false};
      properties.scope={type:'object',properties:{containerId:{type:'string'}},required:['containerId'],additionalProperties:false};
      for(const key of ['observationId','elementId','baseObservationId']) properties[key]={type:'string'};
      properties.fields={type:'array',maxItems:12,items:{enum:['name','controlType','automationId','patterns','enabled','isPassword','value','selected','toggleState','expandState','text']}};
      properties.textRange={type:'object',properties:{start:{type:'integer',minimum:0},length:{type:'integer',minimum:1,maximum:4096}},required:['start','length'],additionalProperties:false};
    }
    if(name === 'save_task_macro') {properties.definition = {...definition,required:['schema','id','name','steps']};required.push('definition');}
    if(name === 'run_task_macro') {properties.definition = definition;properties.macroId = {type:'string'};properties.parameters = {type:'object',additionalProperties:{type:'string',maxLength:32768}};}
    if(name === 'resize') {properties.widthDip = {type:'number',minimum:100,maximum:8192};properties.heightDip = {type:'number',minimum:100,maximum:8192};required.push('widthDip','heightDip');}
    if(name === 'run_size_macro') {properties.macroId = {type:'string'};required.push('macroId');}
    if(name === 'place_window') properties.userArea = {type:'boolean',description:'true: move this window into the user priority cells (the largest rectangle of them) to tidy a user window that covers work cells. Pass cells or userArea, not both.'};
    if(name === 'place_window') properties.cells = {type:'array',maxItems:24,uniqueItems:true,items:{type:'integer',minimum:1,maximum:24},description:"Cells of the layout grid over the primary screen, numbered row-major from 1. The grid is set in Window Use settings (default 3x2: 1-3 top row, 4-6 bottom row); list_windows reports the current grid, numbering and user cells. Must form one rectangle, e.g. [1,4] left column of 3x2. Omit to take the first free agent cell; [] releases this window's cells without moving it."};
    const descriptions = {
      switched_input:'Use capture-image pixels: top-left (0,0) of the exact observationId, never screen coordinates. Input points:[[x,y],...] automatically clicks for one point, drags straight for two, and follows centripetal Catmull-Rom for 3..32. durationMs is total drag time, 50..2000 (default 300), forbidden for a click. Other actions remain explicit; their location and batch click locations use one-point arrays. Shared Windows foreground, permissions, target bounds, Stop and no-replay guards remain. Capture again after window movement, resize or DPI change and to verify effects.' + ' ' + CURVE_GUIDE + ' ' + BATCH_GUIDE,
      release_switched_input:'Release cooperative mouse routing and tracked model input for this selected target, including while paused. Does not resume a user stop. Focus returns to the user window after each input unless keepFocus:true holds the target up to 30s for multi-step flows such as opened menus or tabs; call release_switched_input when done.',
      desktop_input:'Whole-screen input using absolute physical SCREEN pixels from a fresh capture_desktop observationId. points:[[x,y],...] automatically clicks for one point, drags straight for two, and follows centripetal Catmull-Rom for 3..32. durationMs is total drag time, 50..2000 (default 300), forbidden for clicks. Other actions remain explicit and require one location point; batch click steps may specify one point. Separate conversation-only desktop permission is requested automatically. Protected apps remain blocked. Every gesture stays in one verified app surface; no cross-app drag or automatic obstacle avoidance. Never replay partial or unknown input.' + ' ' + CURVE_GUIDE + ' ' + BATCH_GUIDE,
      release_desktop_input:'Release desktop input and cursor resources without closing apps or restoring revoked authority. No selected target required.',
      context:'Read Window Use availability, observation/control/desktop permissions and concise guidance. No numbered stages. Supply guideVersion to omit unchanged guidance.',
      capture:'Capture the selected window as PNG; default includeUIA:false skips UIA extraction. Set includeUIA:true for a bounded UIA summary with the image under one observationId usable for either element actions or switched_input. Check retrieval coverage; pixels and UIA are sampled sequentially, not atomically. Use inspect for targeted queries or detailed fields. switched_input uses returned image pixels, top-left (0,0), never screen coordinates. coordinateSpace includes image dimensions, physical screenBounds and scale. Re-capture after inspect, movement, resize or DPI changes before pointer input. Fresh references and app permission remain required.',
      capture_desktop:'Read the whole current desktop. The host supplies its Security App list; native capture masks blocked app areas. Changed/unknown window geometry causes rejection. Never use another screenshot path to bypass masking.',
      list_windows:'List windows with stable opaque windowId values for this thread and each exact window. Refresh preserves IDs while the exact window remains valid. layout shows the screen grid (set in Window Use settings, default 3x2): grid, numbering, cells held per window (layout on a candidate), freeAgentCells and userCells (the area left to the user, default the right-most column). coversWorkCells on a candidate marks an unplaced app window (for example a maximized user window) lying over work cells.',
      place_window:"Move the selected window into cells of the layout grid over the primary screen work area so agents and the user work side by side without overlapping. The grid is set in Window Use settings (default 3x2, cells 1-3 top row, 4-6 bottom row); list_windows reports the current grid. Before working in a window, place it: omit cells to take the first free agent cell (the left-most free column at full height, then single cells). userCells (set by the user in settings, default the right-most column) are the user's area. Use two or four cells when the app needs room, and pick other free cells to avoid another agent's window. Placing a window also moves the user's frontmost window into the user priority cells automatically when it covers work cells (such as a maximized window the user is working in); windows behind it are left alone, because the user priority setting in Window Use settings is the user's consent; they are listed in tidied, so mention them briefly to the user and continue your work. userArea:true moves one window into the user priority cells yourself. Otherwise leave the user cells alone unless the user asks. Cells held by another window are refused. If the user changes the grid or user priority cells, results include layoutChanged; after a grid size change, explicit cells are refused once (nothing moves) and earlier reservations are cleared, so read layout and choose again. Never activates the window; a maximized window is restored first. fitted:false means the app minimum size exceeds the cells. Capture again afterwards. Reservations end with the session or the window.",
      status:'Read the specified window state, pauseReason, restoreAllowed, observationRequired and occupancy. Failures with recovery observe_again permit a fresh capture or inspect; never replay input. User stops require explicit user resume; error pauses clear on the next fresh capture or inspect.',
      restore_window:'Restore the exact selected window after minimization when fresh status reports restoreAllowed true. Never resumes a user stop or another error pause. Does not replay input or macros. Obtain a new capture or inspect after restoration; old observations are invalid.',
      inspect:'Prefer this for text, values and control states without an image. Read bounded accessibility data: summary, find by condition, read exact element fields/text range, or changes from a base observation. Narrow query/scope/limit and read fields/textRange to what is needed. Check retrieval coverage before claiming absence or uniqueness.',
      invoke:'Activate a UIA element that supports invoke, such as a button, without a coordinate click. Requires current app permission and fresh observationId/elementId from inspect or capture(includeUIA:true). Inspect again to verify the effect; dispatch alone does not prove success.',
      set_value:'Replace the value of a writable UIA element that supports setValue without clicking and typing. Requires current app permission and fresh observationId/elementId from inspect or capture(includeUIA:true). Inspect the value to verify the effect; use pointer/keyboard input if the control does not support this action.',
      press_key:'Send one supported key to the selected window through window messages. Delivery is unverified; inspect and assert its effect. Requires a fresh observation.',
      list_task_macros:'List task definitions and storage revision for the current Azrael workspace. Requires an open workspace; no windowId needed.',
      save_task_macro:'Save a schema 1 task definition with stable id/name in the current Azrael workspace. Requires an open workspace. Use parameter references for runtime values; never save secrets, element IDs, coordinates or native code. No windowId needed.',
      run_task_macro:'Run either definition or macroId from the current Azrael workspace using an immutable snapshot and string parameters. Maximum 32 steps, 20 seconds total, waits at most 10 seconds. Selectors match exact name or automationId and optional controlType/ancestor, uniquely resolved afresh each step. wait_for/assert need condition; press_key requires explicit postcondition. Unsupported state is an error. Stops on cancellation, revoked permission, changed identity, failed/unknown mutation; never replays. Returns per-step outcomes and final capture when feasible.'
    };
    const inputSchema = {type:'object',properties,required,additionalProperties:false};
    if(name === 'run_task_macro') inputSchema.oneOf = [{required:['definition'],not:{required:['macroId']}},{required:['macroId'],not:{required:['definition']}}];
    const description = descriptions[name] || `Window ${name}; requires current app permission and fresh observation references. Follow context guidance.`;
    return {name,description,inputSchema};
  });
  definitions.push({name:'ui_operation',description:'Complete a prepared application UI operation for the authenticated thread.',inputSchema:{type:'object',properties:{requestToken:{type:'string',pattern:'^[a-fA-F0-9]{64}$',minLength:64,maxLength:64}},required:['requestToken'],additionalProperties:false},_meta:{ui:{visibility:['app']}}});
  return definitions;
}
function pipeRequest(pipe, message, { connect = net.createConnection, timeoutMs = 65000 } = {}) {
  return new Promise((resolve, reject) => {
    const socket = connect(pipe); const decoder = new StringDecoder('utf8'); let buffer = ''; let receivedBytes = 0; let settled = false; let stage = 'connection';
    const finish = (error, result) => { if (settled) return; settled = true; socket.destroy(); error ? reject(error) : resolve(result); };
    const uncertainty = () => stage === 'running' && ['invoke','set_value','toggle','select','expand','collapse','scroll','press_key','resize','restore_window','run_size_macro','place_window','run_task_macro','ui_operation'].includes(message.tool) ? { mutationOutcome: 'unknown' } : {};
    const timeout = () => windowError(stage === 'approval' ? 'approval_timeout' : 'timeout', stage === 'approval' ? '승인 응답을 아직 받지 못해 대기 시간이 초과됐습니다.' : stage === 'queued' ? '앞선 Window Use 작업을 기다리다 시간이 초과됐습니다.' : 'Window Use 호스트의 응답 대기 시간이 초과됐습니다.', { stage, ...(stage === 'approval' ? { approvalState: 'expired', userResponded: false, actionExecuted: false } : {}), ...uncertainty() });
    socket.setTimeout(timeoutMs, () => finish(timeout()));
    socket.on('connect', () => { stage = 'queued'; socket.write(JSON.stringify(message) + '\n'); });
    socket.on('error', e => finish(windowError('connection_error', stage === 'connection' ? 'Window Use 호스트에 연결하지 못했습니다.' : 'Window Use 호스트 연결에 오류가 발생했습니다.', { stage, cause: e, ...uncertainty() })));
    const closed = () => finish(stage === 'approval' ? timeout() : windowError('connection_error', 'Window Use 호스트 연결이 응답 전에 종료됐습니다.', { stage, ...uncertainty() }));
    socket.on('end', closed); socket.on('close', closed);
    socket.on('data', data => {
      receivedBytes += data.length; if (receivedBytes > 32 * 1024 * 1024) return finish(windowError('unclassified', '', { stage }));
      buffer += decoder.write(data);
      while (!settled) {
        const newline = buffer.indexOf('\n'); if (newline < 0) return;
        let result;
        try { result = JSON.parse(buffer.slice(0, newline)); } catch (cause) { return finish(windowError('unclassified', '', { stage, cause })); }
        buffer = buffer.slice(newline + 1);
        if (result?.progress && ['queued', 'running', 'approval'].includes(result.progress.stage)) { stage = result.progress.stage; socket.setTimeout(stage === 'approval' ? 60000 : timeoutMs, () => finish(timeout())); continue; }
        if (!result || typeof result !== 'object' || (!Object.hasOwn(result, 'result') && !Object.hasOwn(result, 'error'))) return finish(windowError('unclassified', '', { stage }));
        if (result.error) finish(fromPayload(result.error)); else finish(null, result.result);
      }
    });
  });
}
function createRelay({ codexHome = process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), request = pipeRequest, readFile = fs.readFile } = {}) {
  return async (threadId, tool, args, meta) => {
    // The model cannot choose the session path; only validated native turn metadata can.
    parseThreadMetadata({ 'x-codex-turn-metadata': { thread_id: threadId } });
    const trustedMeta = relayMetadata(meta);
    if (meta !== undefined && parseThreadMetadata(meta) !== threadId) throw expectedError('Conflicting trusted thread identifier');
    let session;
    try { const raw = await readFile(path.join(codexHome, 'azrael', 'computer-use', 'window-sessions', threadId + '.json'), 'utf8'); if (raw.length > 16384) throw windowError('unclassified', ''); session = JSON.parse(raw); } catch (cause) { if (cause.code === 'ENOENT') throw windowError('selection_required', 'No selected-window session for this thread', { stage: 'session' }); throw windowError('unclassified', '', { stage: 'session', cause }); }
    if (!session || session.schema !== 1 || Object.keys(session).some(k => !['schema', 'pipe', 'nonce'].includes(k)) || typeof session.pipe !== 'string' || !(process.platform === 'win32' ? /^\\\\\.\\pipe\\azrael-window-[A-Za-z0-9_-]{16,128}$/.test(session.pipe) : /^\/tmp\/azw-[A-Za-z0-9]{6}\/w\.sock$/.test(session.pipe)) || typeof session.nonce !== 'string' || !/^[A-Za-z0-9_-]{32,256}$/.test(session.nonce)) throw expectedError('Invalid selected-window session');
    return request(session.pipe, { nonce: session.nonce, threadId, method: 'call', tool, arguments: args, _meta: trustedMeta });
  };
}
function callResult(result) {
  if (!result || typeof result !== 'object' || Array.isArray(result)) throw expectedError('Invalid host result');
  const occupancy = value => require('./window-control-occupancy.cjs').publicOccupancy(value);
  function observation(value) {
    const projected = {};
    if(value.occupancy) projected.occupancy = occupancy(value.occupancy);
    for(const key of ['windowId','state','supportedActions','observationId','frameTimestamp','widthPx','heightPx','dpi','coordinateSpace','observationRequired','delivery','verified','experimental','elementsTruncated','pauseReason','restoreAllowed','restored']) if(Object.hasOwn(value,key)) projected[key] = value[key];
    if(value.window) projected.window = Object.fromEntries(['title','widthPx','heightPx','dpi','minimized'].filter(k => Object.hasOwn(value.window,k)).map(k => [k,value.window[k]]));
    if(Array.isArray(value.elements)) projected.elements = value.elements.map(e => Object.fromEntries(['id','name','controlType','patterns','automationId','parentId','enabled','isPassword','value','valueTruncated','text','textRange','selected','toggleState','expandState'].filter(k => Object.hasOwn(e,k) && !(['value','text'].includes(k) && e.isPassword)).map(k => [k,e[k]])));
    for(const key of ['retrieval','changes']) if(Object.hasOwn(value,key)) projected[key]=value[key];
    return projected;
  }
  const text = observation(result);
  if(result.inputResult)text.inputResult=require('./window-control-errors.cjs').switchedMetadata(result.inputResult);
  if(result.inputBackends)text.inputBackends=Object.fromEntries(['switchedInput','switchedInputGranted','desktopControlGranted'].filter(k=>typeof result.inputBackends[k]==='boolean').map(k=>[k,result.inputBackends[k]]));
  for(const key of ['mutationOutcome','actionExecuted']) if(Object.hasOwn(result,key)) text[key]=result[key];
  for(const key of ['executionContext','enabled','permissions','capabilities','guideVersion','guide','authorized','permission','missingPrerequisite','message','available','code','ok','delivered','observationInvalidated','originX','originY','redacted','maskedWindowCount']) if(Object.hasOwn(result,key)) text[key]=result[key];
  if(typeof result.detached==='boolean') text.detached=result.detached;
  if(typeof result.prepared==='boolean') text.prepared=result.prepared;
  if(typeof result.appsAuthorized==='boolean') text.appsAuthorized=result.appsAuthorized;
  if(Array.isArray(result.appResults)) text.appResults=result.appResults.slice(0,8).map(r=>({index:r.index,authorized:r.authorized,...(typeof r.code==='string'&&/^[a-z_]{1,64}$/.test(r.code)?{code:r.code}:{})}));
  const cellList = value => Array.isArray(value) ? value.filter(c => Number.isInteger(c) && c >= 1 && c <= 24).slice(0, 24) : [];
  const holder = h => ({cells:cellList(h?.cells),workspaceName:typeof h?.workspaceName==='string'?h.workspaceName.slice(0,128):'Azrael',isCurrentSession:h?.isCurrentSession===true});
  if(Array.isArray(result.candidates)) text.candidates = result.candidates.map(c => ({windowId:c.windowId,appName:c.appName,title:c.title,minimized:c.minimized,...(c.occupancy ? {occupancy:occupancy(c.occupancy)} : {}),...(c.layout ? {layout:holder(c.layout)} : {}),...(Array.isArray(c.coversWorkCells) && c.coversWorkCells.length ? {coversWorkCells:cellList(c.coversWorkCells)} : {})}));
  if(result.layout && typeof result.layout === 'object') text.layout = {grid:/^[1-9]x[1-9]$/.test(result.layout.grid)?result.layout.grid:'3x2',numbering:typeof result.layout.numbering==='string'?result.layout.numbering.slice(0,256):'',userCells:cellList(result.layout.userCells),held:Array.isArray(result.layout.held)?result.layout.held.slice(0,24).map(holder):[],freeAgentCells:cellList(result.layout.freeAgentCells)};
  if(Array.isArray(result.cells)) text.cells = cellList(result.cells);
  if(typeof result.fitted === 'boolean') text.fitted = result.fitted;
  if(result.userArea === true) text.userArea = true;
  if(Array.isArray(result.tidied)) text.tidied = result.tidied.slice(0,16).map(t=>({appName:typeof t?.appName==='string'?t.appName.slice(0,260):'',title:typeof t?.title==='string'?t.title.slice(0,200):'',cells:cellList(t?.cells)}));
  if(result.layoutChanged && typeof result.layoutChanged === 'object') {const c=result.layoutChanged,grid=v=>/^[1-9]x[1-9]$/.test(v)?v:'';text.layoutChanged={previousGrid:grid(c.previousGrid),grid:grid(c.grid),previousUserCells:cellList(c.previousUserCells),userCells:cellList(c.userCells),reservationsCleared:c.reservationsCleared===true};}
  if(Array.isArray(result.macros)) text.macros = result.schema === 1 ? result.macros.map(m => require('./window-task-macros.cjs').definition(m,true)) : result.macros.map(m => ({id:m.id,name:m.name,steps:m.steps.map(s => ({widthDip:s.widthDip,heightDip:s.heightDip}))}));
  for(const key of ['schema','revision','runId','status','macroId','error']) if(Object.hasOwn(result,key)) text[key] = result[key];
  if(result.definition) text.definition = require('./window-task-macros.cjs').definition(result.definition,true);
  if(Array.isArray(result.steps)) text.steps = result.steps.map(s => ({index:s.index,action:s.action,status:s.status}));
  if(result.finalObservation) text.finalObservation = observation(result.finalObservation);
  const content = [{type:'text',text:JSON.stringify(text)}];
  const image = result.image || result.finalObservation?.image;
  if(image) {if(image.mimeType !== 'image/png' || typeof image.data !== 'string') throw expectedError('Invalid capture image');content.push({type:'image',mimeType:'image/png',data:image.data});}
  return {content,isError:result.status === 'failed'};
}
function createProtocol({ relay = createRelay() } = {}) {
  return async message => {
    const id = message?.id;
    if (!message || message.jsonrpc !== '2.0' || typeof message.method !== 'string') return { jsonrpc: '2.0', id: id ?? null, error: { code: -32600, message: 'Invalid JSON-RPC request' } };
    if (id === undefined) return null;
    let result;
    if (message.method === 'initialize') result = { protocolVersion: message.params?.protocolVersion || '2024-11-05', capabilities: { tools: {}, experimental: { 'codex/sandbox-state-meta': {} } }, serverInfo: { name: 'azrael-selected-window', version: '1.0.0' } };
    else if (message.method === 'ping') result = {};
    else if (message.method === 'tools/list') result = { tools: toolDefinitions() };
    else if (message.method === 'tools/call') {
      try {
        const params = message.params; if (!params || params.name === 'select_window' || (!TOOLS.includes(params.name) && params.name !== 'ui_operation')) throw expectedError('Unsupported selected-window tool');
        const args = params.arguments || {}; const definition = toolDefinitions().find(t => t.name === params.name);
        if (!definition) throw windowError('unsupported_action', 'Window Use is temporarily available only on Windows.', { actionExecuted: false });
        if (!args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).some(k => !Object.hasOwn(definition.inputSchema.properties, k)) || definition.inputSchema.required.some(k => !Object.hasOwn(args, k))) throw expectedError('Invalid tool arguments');
        if (definition.inputSchema.required.includes('windowId') && (typeof args.windowId !== 'string' || !args.windowId.length)) throw expectedError('Invalid window ID');
        if (params.name === 'ui_operation' && (typeof args.requestToken !== 'string' || !/^[a-fA-F0-9]{64}$/.test(args.requestToken))) throw expectedError('Invalid prepared UI request token');
        const threadId = parseThreadMetadata(params._meta);
        const trustedMeta = relayMetadata(params._meta);
        result = callResult(await relay(threadId, params.name, args, trustedMeta));
      } catch (e) { result = { content: [{ type: 'text', text: JSON.stringify(errorPayload(e)) }], isError: true }; }
    } else return { jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } };
    return { jsonrpc: '2.0', id, result };
  };
}
async function runProtocol({ input = process.stdin, output = process.stdout, protocol = createProtocol() } = {}) {
  const lines = readline.createInterface({ input, crlfDelay: Infinity });
  for await (const line of lines) {
    let response;
    try { response = await protocol(JSON.parse(line)); } catch { response = { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }; }
    if (response) output.write(JSON.stringify(response) + '\n');
  }
}
module.exports = { parseThreadMetadata, relayMetadata, toolDefinitions, pipeRequest, createRelay, callResult, createProtocol, runProtocol };
if (require.main === module) runProtocol().catch(() => { process.exitCode = 1; });
