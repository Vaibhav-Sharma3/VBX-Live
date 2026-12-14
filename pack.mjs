import fs from 'node:fs';
import {gzipSync} from 'node:zlib';
const read=p=>fs.readFileSync(p,'utf8');
const assets={};for(const f of fs.readdirSync('web'))assets[f]=fs.readFileSync('web/'+f).toString('base64');
assets['licences.txt']=Buffer.from(['CHANGES.txt','NOTICE',...fs.readdirSync('licenses').filter(f=>!['NOTICE','CHANGES.txt'].includes(f))].map(f=>f+'\n\n'+read('licenses/'+f)).join('\n\n——————————\n\n')).toString('base64');
let code="import https from 'node:https';\nimport {randomUUID} from 'node:crypto';\n";
for(const mod of ['constants','http','auth','refresh','expiry','channels','epg','stream','manifest']){
  const src=read('adapted/'+mod+'.mjs');
  const exports=[...src.matchAll(/^export (?:async )?(?:const|function|class) (\w+)/gm)].map(m=>m[1]);
  code+='const {'+exports.join(',')+'}=(()=>{\n'+src.replace(/^import .*$/gm,'').replace(/^export /gm,'')+'\nreturn {'+exports.join(',')+'};})();\n';
}
code+=read('session-store.mjs')+'\n';
code+=read('server.mjs').replace(/^import .*from '\.\/adapted\/.*$/gm,'');
code+='\nconst assets=Object.fromEntries(Object.entries('+JSON.stringify(assets)+').map(([k,v])=>[k,Buffer.from(v,"base64")]));\n';
code+=read('desktop.mjs');
fs.mkdirSync('build',{recursive:true});
fs.writeFileSync('build/desktop.mjs',code);
fs.writeFileSync('build/player.gz',gzipSync(code,{level:9}));

