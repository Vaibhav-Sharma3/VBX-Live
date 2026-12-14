// Final entry, combined with the local player and offline resources by pack.mjs.
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
async function launch(){
  if(process.argv[2]==='--check'){
    const check=await startPlayer(assets);
    const root=new URL(check.url).origin;
    try{
      let r=await fetch(root);if(!r.ok||!(await r.text()).includes('VBX Live'))throw Error();
      const resp=await fetch(root+'/open',{method:'POST',headers:{origin:root},body:check.url.split('#')[1]});
      if(!resp.ok)throw Error();
      const cookie=resp.headers.get('set-cookie').split(';')[0];
      for(const item of ['vbx.png','hls.min.js','shaka-player.compiled.js','app.js','style.css','licences.txt','test.m3u8','sample.ts']){
        r=await fetch(root+'/'+item,{headers:{cookie}});if(!r.ok||(await r.arrayBuffer()).byteLength<40)throw Error();
      }
      r=await fetch(root+'/state',{method:'POST',headers:{origin:root,cookie,'content-type':'application/json'},body:'{}'});
      if(!r.ok||(await r.json()).signedIn!==false)throw Error();
      console.log('READY');
    }finally{check.close();}
    return;
  }
  const base=path.join(process.env.LOCALAPPDATA,'JTV Desktop');
  const candidates=['Google/Chrome/Application/chrome.exe','Microsoft/Edge/Application/msedge.exe'];
  if(process.env.JTV_EDGE==='1')candidates.reverse();
  const browser=candidates.flatMap(p=>[process.env.ProgramFiles,process.env['ProgramFiles(x86)'],process.env.LOCALAPPDATA].filter(Boolean).map(d=>path.join(d,p))).find(f=>fs.existsSync(f));
  if(!browser){process.exitCode=3;return;}
  fs.mkdirSync(base,{recursive:true});
  const prefs=path.join(base,'viewing.json');
  const session=await startPlayer(assets,{
    sessions:windowsSessions(base,process.env.JTV_LAUNCHER),
    preferences(){try{return JSON.parse(fs.readFileSync(prefs,'utf8'))}catch{return {}}},
    save(obj){fs.writeFileSync(prefs,JSON.stringify(obj),{mode:0o600})}
  },failed=>process.exit(failed?4:0));
  const app=spawn(browser,['--user-data-dir='+path.join(base,path.basename(browser)==='msedge.exe'?'EdgeProfile':'PlayerProfile'),'--no-first-run','--no-default-browser-check','--app='+session.url,'--window-size=1250,795'],{stdio:'ignore',windowsHide:false});
  app.on('error',()=>{session.close();process.exit(3);});
  app.unref();
}
launch().catch(()=>{process.exit(2);});

