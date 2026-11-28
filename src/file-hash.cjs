'use strict';
const fs=require('node:fs');
const crypto=require('node:crypto');
const hashFileSync=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
// Streams the file so large inputs (the bundled node.exe) never block the
// event loop for the whole read.
function hashFile(file){
  return new Promise((resolve,reject)=>{
    const hash=crypto.createHash('sha256'),stream=fs.createReadStream(file,{highWaterMark:1024*1024});
    stream.on('error',reject);stream.on('data',chunk=>hash.update(chunk));stream.on('end',()=>resolve(hash.digest('hex')));
  });
}
module.exports={hashFileSync,hashFile};
