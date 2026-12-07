import {get,writable} from 'svelte/store';
import {Channel} from '@tauri-apps/api/core';
import {api} from './api';
import type {UpdateInfo,UpdateProgress,UpdateSettings} from './types';

export const UPSTREAM_UPDATE_GITHUB='https://github.com/Zleap-AI/SAG-Wiki';
export const UPSTREAM_UPDATE_MANIFEST='https://zleap.com/update/latest-v2.json';
export const defaultUpdateSettings:UpdateSettings={source:'website',github_url:'https://github.com/stallonefennec/SAG-Wiki',website_url:'https://luckymiya.cc/sag-wiki/updates/latest-v2.json',follow_language:false};

function isGitHubRepo(value:string,expectedOwner:string,expectedRepo:string):boolean{
 try{
  const url=new URL(value.trim());
  if(url.protocol!=='https:'||url.hostname!=='github.com'||url.port||url.username||url.password)return false;
  const parts=url.pathname.replace(/^\/+|\/+$/g,'').split('/');
  if(parts.length!==2)return false;
  return parts[0].toLowerCase()===expectedOwner.toLowerCase()&&parts[1].replace(/\.git$/i,'').toLowerCase()===expectedRepo.toLowerCase();
 }catch{return false}
}

function isUpstreamUpdateConfig(config:UpdateSettings):boolean{
 const website=(config.website_url??'').trim();
 const github=(config.github_url??'').trim();
 const upstreamWebsite=website===UPSTREAM_UPDATE_MANIFEST;
 const upstreamGithub=isGitHubRepo(github,'Zleap-AI','SAG-Wiki');
 const noCustomWebsite=!website||upstreamWebsite||website===defaultUpdateSettings.website_url;
 const noCustomGithub=!github||upstreamGithub||isGitHubRepo(github,'stallonefennec','SAG-Wiki');
 return (upstreamWebsite||upstreamGithub)&&noCustomWebsite&&noCustomGithub;
}

export function updateSettingsForLanguage(config:UpdateSettings=defaultUpdateSettings,language='zh-CN'):UpdateSettings{
 if(isUpstreamUpdateConfig(config))return {...defaultUpdateSettings};
 return config.follow_language&&config.source==='website'&&config.website_url===defaultUpdateSettings.website_url
  ?{...config,source:language==='zh-CN'?'website':'github'}:config;
}
export const updateKey=(config:UpdateSettings)=>JSON.stringify(config);
export const updateState=writable<{key:string;checking:boolean;info:UpdateInfo|null;error:string}>({key:'',checking:false,info:null,error:''});
export const updateDownload=writable<{version:string;stage:'idle'|'downloading'|'verifying'|'ready'|'installing';downloaded:number;total:number|null;error:string}>({version:'',stage:'idle',downloaded:0,total:null,error:''});
let requestId=0;

export async function checkUpdates(config:UpdateSettings,{automatic=false}={}){
 const key=updateKey(config);
 const state=get(updateState);
 if(get(updateDownload).stage!=='idle')return;
 if(state.key===key&&state.checking)return;
 if(!automatic)updateDownload.update(value=>({...value,error:''}));
 const request=++requestId;
 updateState.set({key,checking:true,info:null,error:''});
 try{
  const info=await api<UpdateInfo>('check_app_update',{config:structuredClone(config)});
  if(request===requestId)updateState.set({key,checking:false,info,error:''});
 }catch(error){
  if(request===requestId)updateState.set({key,checking:false,info:null,error:String(error)});
 }
}

export async function downloadUpdate(config:UpdateSettings,info:UpdateInfo){
 if(get(updateDownload).stage!=='idle')return;
 updateDownload.set({version:info.latest_version,stage:'downloading',downloaded:0,total:null,error:''});
 const onProgress=new Channel<UpdateProgress>();
 onProgress.onmessage=progress=>updateDownload.update(state=>({...state,...progress}));
 try{
  await api('download_app_update',{config:structuredClone(config),version:info.latest_version,onProgress});
  updateDownload.update(state=>({...state,stage:'ready'}));
 }catch(error){updateDownload.update(state=>({...state,stage:'idle',error:String(error)}))}
}

export async function installUpdate(){
 const state=get(updateDownload);
 if(state.stage!=='ready')return;
 updateDownload.update(value=>({...value,stage:'installing',error:''}));
 try{await api('install_app_update',{version:state.version})}
 catch(error){updateDownload.update(value=>({...value,stage:'ready',error:String(error)}))}
}

export async function oneClickUpdate(
 config:UpdateSettings,
 info:UpdateInfo,
 onBeforeInstall:()=>Promise<boolean>=async()=>true
):Promise<{ok:boolean;aborted?:boolean;error?:string}>{
 const current=get(updateDownload);
 if(current.stage==='downloading'||current.stage==='verifying'||current.stage==='installing')return {ok:false};
 if(!(await onBeforeInstall()))return {ok:false,aborted:true};
 if(get(updateDownload).stage==='idle'){
  await downloadUpdate(config,info);
 }
 const afterDownload=get(updateDownload);
 if(afterDownload.stage!=='ready'){
  return {ok:false,error:afterDownload.error||'更新操作失败，请重试。'};
 }
 await installUpdate();
 const afterInstall=get(updateDownload);
 if(afterInstall.error){
  return {ok:false,error:afterInstall.error};
 }
 return {ok:true};
}
