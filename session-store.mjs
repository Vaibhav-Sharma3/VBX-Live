// The browser never gets the account object. Persist only the fields used by
// the existing sign-in adapter. Keep this record separate from viewing.json.
import * as vaultFS from 'node:fs';
import {join as vaultPath, isAbsolute as isFullPath} from 'node:path';
import {execFileSync} from 'node:child_process';
import {randomUUID as vaultId} from 'node:crypto';

function sessionFields(record){
  if(typeof record?.ssoToken!=='string'||!record.ssoToken.trim())throw Error('Missing session');
  const safe={};
  for(const field of ['ssoToken','authToken','refreshToken','crmid','uniqueId','deviceId','userId']){
    const value=record[field]??'';
    if(typeof value!=='string'&&typeof value!=='number')throw Error('Invalid session value');
    safe[field]=String(value);
    if(/[\r\n\0]/.test(safe[field]))throw Error('Invalid session value');
  }
  return safe;
}

export function windowsSessions(directory,launcher){
  const file=vaultPath(directory,'session-v1.dat');
  function transform(operation,input){
    if(!launcher||!isFullPath(launcher))throw Error('Windows protection unavailable');
    // No token in command arguments, environment, log files, or browser storage.
    try{
      const result=execFileSync(launcher,[operation],{
        input,windowsHide:true,timeout:10000,maxBuffer:131072,
        stdio:['pipe','pipe','ignore']
      });
      if(!result.length)throw Error();
      return result;
    }catch{throw Error('Windows session protection failed');}
  }
  return {
    load(){
      let stat;
      try{stat=vaultFS.lstatSync(file);}catch(error){if(error.code==='ENOENT')return null;throw error;}
      if(!stat.isFile()||stat.size>131072||stat.size===0)throw Error('Invalid saved session');
      const plain=transform('--unprotect-session',vaultFS.readFileSync(file));
      try{
        const saved=JSON.parse(plain.toString('utf8'));
        if(saved.version!==1)throw Error('Invalid version');
        return sessionFields(saved.account);
      } finally{plain.fill(0);}
    },
    save(account){
      const plain=Buffer.from(JSON.stringify({version:1,account:sessionFields(account)}));
      let sealed;
      try{
        if(plain.length>96000)throw Error('Session too large');
        sealed=transform('--protect-session',plain);
      } finally{plain.fill(0);}
      const temp=file+'.'+vaultId()+'.tmp';
      try{
        vaultFS.writeFileSync(temp,sealed,{mode:0o600,flag:'wx',flush:true});
        vaultFS.renameSync(temp,file);
      }finally{
        try{vaultFS.unlinkSync(temp);}catch{}
      }
    },
    clear(){
      try{vaultFS.unlinkSync(file);}catch(e){if(e.code!=='ENOENT')throw e;}
    }
  };
}
