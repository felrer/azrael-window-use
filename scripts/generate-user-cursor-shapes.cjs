'use strict';
const fs=require('node:fs'),path=require('node:path');
const {header}=require('../src/assets/user-cursor-shapes.cjs');
fs.writeFileSync(path.resolve(__dirname,'../native/multi-pointer/user-cursor-shapes.hpp'),header());
