// @vitest-environment happy-dom
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {mount,unmount,tick} from 'svelte';
import {fromStore,get,writable} from 'svelte/store';
import App from '../src/App.svelte';
import AppUpdates from '../src/components/AppUpdates.svelte';
import SettingsPanel from '../src/components/Settings.svelte';
import UpdateNotification from '../src/components/UpdateNotification.svelte';
import {checkUpdates,defaultUpdateSettings,oneClickUpdate,updateSettingsForLanguage,updateState,updateDownload,UPSTREAM_UPDATE_GITHUB,UPSTREAM_UPDATE_MANIFEST} from '../src/lib/updates';
import {setLanguage} from '../src/lib/i18n';
import type {Settings,UpdateInfo,UpdateSettings} from '../src/lib/types';

const {invoke}=vi.hoisted(()=>({invoke:vi.fn()}));
vi.mock('@tauri-apps/api/core',()=>({invoke,Channel:class{onmessage:((value:unknown)=>void)|undefined}}));
vi.mock('@tauri-apps/api/event',()=>({listen:vi.fn(async()=>()=>{})}));
vi.mock('@tauri-apps/api/window',()=>({getCurrentWindow:()=>({onCloseRequested:async()=>()=>{}})}));
vi.mock('@tauri-apps/plugin-dialog',()=>({open:vi.fn()}));

const latest:UpdateInfo={current_version:'0.4.9',latest_version:'0.4.10',available:true,notes:'修复与改进',download_url:'https://luckymiya.cc/sag-wiki/updates/releases/0.4.10/SAG-Wiki-0.4.10-Windows-x64-setup.exe'};
const settings:Settings={answer:{url:'https://example.com/v1',model:'test',models:['test'],has_key:false},jev:{url:'https://example.com/v1',model:'jev',models:[],has_key:false},retrieval:{candidate_k:50,seed_k:10,expansion_term_limit:20,max_hops:1,top_k:10,chunk_chars:2200},theme:'light',start_page:'ask',editor_size:15,show_hidden:true,watch:true,excluded:['.git'],timeout_secs:120,answer_context_tokens:65536,answer_output_tokens:2048};
const apps:ReturnType<typeof mount>[]=[];
const click=(text:string)=>{
 const button=[...document.querySelectorAll<HTMLButtonElement>('button')].find(button=>button.textContent?.trim()===text);
 expect(button, text).toBeDefined();button!.click();
};

function setupAppMocks(overrides:{language?:string;updateInfo?:UpdateInfo;onDownload?:(args:any)=>Promise<void>;onInstall?:(args:any)=>Promise<void>}={}){
 localStorage.setItem('sag.onboarding.seen','1');
 const appSettings={...settings,language:overrides.language??'zh-CN',updates:{...defaultUpdateSettings}};
 invoke.mockImplementation(async(command,args)=>{
  if(command==='get_settings')return appSettings;
  if(command==='check_app_update')return overrides.updateInfo??latest;
  if(command==='download_app_update'){
   if(overrides.onDownload)return overrides.onDownload(args);
   return undefined;
  }
  if(command==='install_app_update'){
   if(overrides.onInstall)return overrides.onInstall(args);
   return undefined;
  }
  if(command==='get_index_status')return{paused:false,tasks:[]};
  if(command==='list_roots')return[{path:'/notes',name:'Notes',status:'ready',count:1,error:null}];
  if(command==='list_files')return[{id:1,path:'/notes/doc.md',name:'doc.md'}];
  if(command==='list_entries')return[{path:'/notes/doc.md',name:'doc.md',directory:false,symlink:false}];
  if(command==='read_document')return{path:args.path,name:'doc.md',body:'# 标题\n\n正文。\n',hash:'original'};
  return[];
 });
}

beforeEach(()=>{setLanguage('zh-CN');localStorage.clear();updateDownload.set({version:'',stage:'idle',downloaded:0,total:null,error:''});updateState.set({key:'',checking:false,info:null,error:''});invoke.mockReset();invoke.mockResolvedValue(latest)});
afterEach(async()=>{for(const app of apps.splice(0))await unmount(app);vi.useRealTimers();document.body.innerHTML='';localStorage.clear()});

it('uses VPS manifest by default and normalizes legacy upstream update configs while preserving custom URLs',()=>{
 expect(defaultUpdateSettings).toEqual({
  source:'website',
  github_url:'https://github.com/stallonefennec/SAG-Wiki',
  website_url:'https://luckymiya.cc/sag-wiki/updates/latest-v2.json',
  follow_language:false,
 });
 expect(updateSettingsForLanguage(defaultUpdateSettings,'zh-CN')).toEqual(defaultUpdateSettings);
 expect(updateSettingsForLanguage(defaultUpdateSettings,'en')).toEqual(defaultUpdateSettings);

 const legacyWebsite={source:'website' as const,github_url:UPSTREAM_UPDATE_GITHUB,website_url:UPSTREAM_UPDATE_MANIFEST,follow_language:true};
 const legacyGithub={source:'github' as const,github_url:'https://github.com/zleap-ai/sag-wiki.git/',website_url:'',follow_language:true};
 expect(updateSettingsForLanguage(legacyWebsite,'zh-CN')).toEqual(defaultUpdateSettings);
 expect(updateSettingsForLanguage(legacyWebsite,'en')).toEqual(defaultUpdateSettings);
 expect(updateSettingsForLanguage(legacyGithub,'en')).toEqual(defaultUpdateSettings);

 const customGithub={source:'github' as const,github_url:'https://github.com/customer/wiki',website_url:defaultUpdateSettings.website_url,follow_language:false};
 const customWebsite={source:'website' as const,github_url:defaultUpdateSettings.github_url,website_url:'https://example.com/custom.json',follow_language:false};
 expect(updateSettingsForLanguage(customGithub,'en')).toEqual(customGithub);
 expect(updateSettingsForLanguage(customWebsite,'en')).toEqual(customWebsite);
});

it('checks at startup without rendering a duplicate floating update banner',async()=>{
 apps.push(mount(UpdateNotification,{target:document.body,props:{config:{...defaultUpdateSettings}}}));
 await vi.waitFor(()=>expect(invoke).toHaveBeenCalledExactlyOnceWith('check_app_update',{config:defaultUpdateSettings}));
 expect(document.querySelector('.update-notification')).toBeNull();
});

it('checks every 30 minutes while mounted and stops checking after unmount',async()=>{
 vi.useFakeTimers({toFake:['setInterval','clearInterval']});
 const interval=30*60*1000;
 apps.push(mount(UpdateNotification,{target:document.body,props:{config:{...defaultUpdateSettings}}}));
 await tick();expect(invoke).toHaveBeenCalledOnce();
 await vi.advanceTimersByTimeAsync(interval-1);
 expect(invoke).toHaveBeenCalledOnce();
 await vi.advanceTimersByTimeAsync(1);
 expect(invoke).toHaveBeenCalledTimes(2);
 await vi.advanceTimersByTimeAsync(interval);
 expect(invoke).toHaveBeenCalledTimes(3);
 await unmount(apps.pop()!);
 await vi.advanceTimersByTimeAsync(interval);
 expect(invoke).toHaveBeenCalledTimes(3);
});

it('skips scheduled checks while a request is pending and retries on a later interval',async()=>{
 vi.useFakeTimers({toFake:['setInterval','clearInterval']});
 let resolve!:(info:UpdateInfo)=>void;
 invoke.mockImplementationOnce(()=>new Promise<UpdateInfo>(done=>resolve=done));
 apps.push(mount(UpdateNotification,{target:document.body,props:{config:{...defaultUpdateSettings}}}));
 await tick();expect(invoke).toHaveBeenCalledOnce();
 await vi.advanceTimersByTimeAsync(30*60*1000);
 expect(invoke).toHaveBeenCalledOnce();
 resolve(latest);await tick();
 await vi.advanceTimersByTimeAsync(30*60*1000);
 expect(invoke).toHaveBeenCalledTimes(2);
});

it('hides the topbar update button when up-to-date and shows blue Find update button in .workspace-actions when a new version exists',async()=>{
 setupAppMocks({updateInfo:{...latest,available:false,download_url:null}});
 const firstApp=mount(App,{target:document.body});
 apps.push(firstApp);
 await vi.waitFor(()=>expect(invoke).toHaveBeenCalledWith('check_app_update',{config:defaultUpdateSettings}));
 await tick();
 expect(document.querySelector('.workspace-actions .topbar-update-button')).toBeNull();
 await unmount(firstApp);apps.pop();document.body.innerHTML='';

 setupAppMocks({language:'zh-CN',updateInfo:latest});
 const zhApp=mount(App,{target:document.body});
 apps.push(zhApp);
 await vi.waitFor(()=>expect(document.querySelector('.workspace-actions .topbar-update-button')?.textContent?.trim()).toBe('发现更新'));
 expect(document.querySelector('.update-notification')).toBeNull();
 await unmount(zhApp);apps.pop();document.body.innerHTML='';

 setupAppMocks({language:'en',updateInfo:latest});
 apps.push(mount(App,{target:document.body}));
 await vi.waitFor(()=>expect(document.querySelector('.workspace-actions .topbar-update-button')?.textContent?.trim()).toBe('Find update'));
});

it('completes one-click update from topbar button (progress -> verify -> install) in a single click',async()=>{
 let finishDownload!:()=>void;
 let progressChannel:any;
 setupAppMocks({
  onDownload:args=>new Promise<void>(resolve=>{
   progressChannel=args.onProgress;
   finishDownload=resolve;
  }),
 });
 apps.push(mount(App,{target:document.body}));
 const btn=await vi.waitFor(()=>{
  const el=document.querySelector<HTMLButtonElement>('.workspace-actions .topbar-update-button');
  expect(el).not.toBeNull();
  return el!;
 });
 expect(btn.textContent?.trim()).toBe('发现更新');

 btn.click();
 await vi.waitFor(()=>expect(invoke).toHaveBeenCalledWith('download_app_update',{config:defaultUpdateSettings,version:'0.4.10',onProgress:expect.anything()}));
 expect(btn.disabled).toBe(true);
 expect(btn.textContent?.trim()).toBe('更新中…');

 progressChannel.onmessage({stage:'downloading',downloaded:42,total:100});
 await vi.waitFor(()=>expect(btn.textContent?.trim()).toBe('更新中 42%'));

 progressChannel.onmessage({stage:'verifying',downloaded:100,total:100});
 await vi.waitFor(()=>expect(btn.textContent?.trim()).toBe('校验中…'));

 finishDownload();
 await vi.waitFor(()=>expect(invoke).toHaveBeenCalledWith('install_app_update',{version:'0.4.10'}));
});

it('aborts one-click update when onBeforeInstall returns false and recovers to retry on download failure',async()=>{
 const onBeforeInstall=vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
 const aborted=await oneClickUpdate(defaultUpdateSettings,latest,onBeforeInstall);
 expect(aborted).toEqual({ok:false,aborted:true});
 expect(invoke).not.toHaveBeenCalledWith('download_app_update',expect.anything());

 let shouldFail=true;
 setupAppMocks({
  onDownload:async()=>{
   if(shouldFail)throw new Error('Signature verification failed');
  },
 });
 apps.push(mount(App,{target:document.body}));
 const btn=await vi.waitFor(()=>{
  const el=document.querySelector<HTMLButtonElement>('.workspace-actions .topbar-update-button');
  expect(el).not.toBeNull();
  return el!;
 });

 btn.click();
 await vi.waitFor(()=>expect(btn.textContent?.trim()).toBe('点击重试更新'));
 expect(btn.disabled).toBe(false);
 expect(document.querySelector('#notice')?.textContent).toContain('Signature verification failed');
 expect(invoke).not.toHaveBeenCalledWith('install_app_update',expect.anything());

 shouldFail=false;
 btn.click();
 await vi.waitFor(()=>expect(invoke).toHaveBeenCalledWith('install_app_update',{version:'0.4.10'}));
});

it('downloads in app, keeps progress across settings navigation, and only installs on request',async()=>{
 apps.push(mount(AppUpdates,{target:document.body,props:{config:{...defaultUpdateSettings}}}));
 expect(invoke).not.toHaveBeenCalled();
 click('检查更新');
 await vi.waitFor(()=>expect(document.body.textContent).toContain('发现新版本 0.4.10'));
 expect(document.querySelectorAll('.app-updates button')).toHaveLength(1);
 expect(document.querySelector('.app-updates .setting-row button')?.textContent).toBe('下载更新');
 await vi.waitFor(()=>expect(document.body.textContent).toContain('修复与改进'));
 let finish!:()=>void;
 invoke.mockImplementationOnce((_command,args)=>new Promise<void>(resolve=>{
  finish=resolve;
  args.onProgress.onmessage({stage:'downloading',downloaded:50,total:100});
 }));
 click('下载更新');
 await vi.waitFor(()=>expect(document.body.textContent).toContain('50%'));
 expect(invoke).toHaveBeenLastCalledWith('download_app_update',{config:defaultUpdateSettings,version:'0.4.10',onProgress:expect.anything()});
 expect(document.querySelector<HTMLButtonElement>('.setting-row button')!.disabled).toBe(true);
 await unmount(apps.pop()!);
 apps.push(mount(AppUpdates,{target:document.body,props:{config:{...defaultUpdateSettings}}}));
 await tick();
 expect(document.body.textContent).toContain('50%');
 finish();
 await vi.waitFor(()=>expect(document.body.textContent).toContain('重启并更新'));
 expect(invoke).not.toHaveBeenCalledWith('install_app_update',expect.anything());
 click('重启并更新');
 await vi.waitFor(()=>expect(invoke).toHaveBeenCalledWith('install_app_update',{version:'0.4.10'}));
 expect(invoke.mock.calls.map(call=>call[0])).not.toContain('open_update_download');
});

it('reports up-to-date versions and surfaces check and download failures',async()=>{
 invoke.mockResolvedValueOnce({...latest,available:false,download_url:null});
 apps.push(mount(AppUpdates,{target:document.body,props:{config:{...defaultUpdateSettings}}}));
 click('检查更新');
 await vi.waitFor(()=>expect(document.body.textContent).toContain('当前已是最新版本（0.4.9）'));
 expect([...document.querySelectorAll('button')].some(button=>button.textContent?.trim()==='下载更新')).toBe(false);
 for(const failure of ['更新检查失败（HTTP 503）','Network connection failed']){
  invoke.mockRejectedValueOnce(failure);click('检查更新');
  await vi.waitFor(()=>expect(document.querySelector('[role=alert]')?.textContent).toContain(failure));
 }
 invoke.mockResolvedValueOnce(latest);click('检查更新');
 await vi.waitFor(()=>expect(document.body.textContent).toContain('发现新版本 0.4.10'));
 invoke.mockRejectedValueOnce('Signature verification failed');click('下载更新');
 await vi.waitFor(()=>expect(document.querySelector('[role=alert]')?.textContent).toContain('Signature verification failed'));
});

it('prevents duplicate checks while a request is pending',async()=>{
 let resolve!:(info:UpdateInfo)=>void;
 invoke.mockImplementationOnce(()=>new Promise<UpdateInfo>(done=>resolve=done));
 const first=checkUpdates(defaultUpdateSettings);
 await checkUpdates(defaultUpdateSettings);
 expect(invoke).toHaveBeenCalledOnce();expect(get(updateState).checking).toBe(true);
 resolve(latest);await first;
 expect(get(updateState).checking).toBe(false);
});

it('keeps update addresses hidden and preserves configured sources when saving settings',async()=>{
 const onSave=vi.fn();
 const configured={...settings,updates:{...defaultUpdateSettings,source:'github' as const,github_url:'https://github.com/customer/wiki',follow_language:false}};
 apps.push(mount(SettingsPanel,{target:document.body,props:{value:configured,initial:'about',onSave,onClose:vi.fn()}}));
 await tick();
 expect(document.querySelector('[aria-label="GitHub 项目地址"]')).toBeNull();
 expect(document.querySelector('[aria-label="更新地址"]')).toBeNull();
 expect(document.body.textContent).not.toContain('修改地址后');
 expect(document.body.textContent).not.toContain('官网');
 expect(document.querySelector('[aria-label="更新来源"]')).toBeNull();
 document.querySelector('form')!.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));
 await vi.waitFor(()=>expect(onSave).toHaveBeenCalled());
 expect(onSave.mock.calls[0][0].updates).toEqual(configured.updates);
 expect(updateSettingsForLanguage(configured.updates,'zh-CN')).toEqual(configured.updates);
 const website={...defaultUpdateSettings,website_url:'https://example.com/custom.json'};
 expect(updateSettingsForLanguage(website,'en')).toEqual(website);
 expect(settings.updates).toBeUndefined();
});

it('does not let a draft repository check trigger another startup check',async()=>{
 apps.push(mount(UpdateNotification,{target:document.body,props:{config:{...defaultUpdateSettings}}}));
 await vi.waitFor(()=>expect(get(updateState).checking).toBe(false));
 const draft={...defaultUpdateSettings,github_url:'https://github.com/customer/wiki'};
 await checkUpdates(draft);await tick();
 expect(invoke).toHaveBeenCalledTimes(2);
 expect(get(updateState).key).toContain('customer/wiki');
});

it('renders update controls in English',async()=>{
 setLanguage('en');
 apps.push(mount(AppUpdates,{target:document.body,props:{config:{...defaultUpdateSettings}}}));
 expect(document.body.textContent).toContain('Check for updates');
 expect(document.body.textContent).not.toMatch(/[\u3400-\u9fff]/);
});

it('keeps an already verified update available after the official source changes with language',async()=>{
 await checkUpdates(defaultUpdateSettings);
 await import('../src/lib/updates').then(module=>module.downloadUpdate(defaultUpdateSettings,latest));
 const config={...defaultUpdateSettings,source:'github' as const};
 apps.push(mount(AppUpdates,{target:document.body,props:{config}}));
 await tick();click('重启并更新');
 await vi.waitFor(()=>expect(invoke).toHaveBeenCalledWith('install_app_update',{version:latest.latest_version}));
});

it('keeps a failed download visible and checks the new source after a saved language change',async()=>{
 const initialConfig={...defaultUpdateSettings,follow_language:true};
 const configStore=writable<UpdateSettings>(initialConfig);
 const config=fromStore(configStore);
 const sourceProps={get config(){return config.current}};
 apps.push(mount(UpdateNotification,{target:document.body,props:{get config(){return config.current}}}));
 apps.push(mount(AppUpdates,{target:document.body,props:sourceProps}));
 await vi.waitFor(()=>expect(document.querySelector('.app-updates')?.textContent).toContain('发现新版本'));
 let failDownload!:(error:Error)=>void;
 invoke.mockImplementationOnce(()=>new Promise((_resolve,reject)=>{failDownload=reject}));
 click('下载更新');
 await vi.waitFor(()=>expect(get(updateDownload).stage).toBe('downloading'));

 const github=updateSettingsForLanguage(initialConfig,'en');
 configStore.set(github);
 await tick();
 expect(invoke).toHaveBeenCalledTimes(2);
 failDownload(new Error('Download failed'));

 await vi.waitFor(()=>expect(document.querySelector('.app-updates [role=alert]')?.textContent??'').toContain('Download failed'));
 await vi.waitFor(()=>expect(invoke).toHaveBeenLastCalledWith('check_app_update',{config:github}));
 expect(invoke).toHaveBeenCalledTimes(3);
 expect(document.querySelector('.app-updates .update-recheck')).not.toBeNull();
 click('重新检查更新');
 await vi.waitFor(()=>expect(document.querySelector('.app-updates [role=alert]')).toBeNull());
 expect(invoke).toHaveBeenCalledTimes(4);
 expect(invoke).toHaveBeenLastCalledWith('check_app_update',{config:github});
});

it('requires saved-document approval and retains a verified update after installation failure',async()=>{
 await checkUpdates(defaultUpdateSettings);
 await import('../src/lib/updates').then(module=>module.downloadUpdate(defaultUpdateSettings,latest));
 const onBeforeInstall=vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
 apps.push(mount(AppUpdates,{target:document.body,props:{config:{...defaultUpdateSettings},onBeforeInstall}}));
 await tick();click('重启并更新');await tick();
 expect(invoke).not.toHaveBeenCalledWith('install_app_update',expect.anything());
 await vi.waitFor(()=>expect(document.querySelector<HTMLButtonElement>('.setting-row button')!.disabled).toBe(false));
 invoke.mockRejectedValueOnce('Permission denied');click('重启并更新');
 await vi.waitFor(()=>expect(document.querySelector('[role=alert]')?.textContent).toContain('Permission denied'));
 expect(get(updateDownload).stage).toBe('ready');
 expect(document.querySelector('.setting-row button')?.textContent).toBe('重启并更新');
});

it('does not offer installation after signature verification fails and allows a download retry',async()=>{
 await checkUpdates(defaultUpdateSettings);
 invoke.mockRejectedValueOnce('Invalid signature');
 apps.push(mount(AppUpdates,{target:document.body,props:{config:{...defaultUpdateSettings}}}));
 await tick();click('下载更新');
 await vi.waitFor(()=>expect(document.querySelector('[role=alert]')?.textContent).toContain('Invalid signature'));
 expect(get(updateDownload).stage).toBe('idle');
 expect(document.querySelector('.setting-row button')?.textContent).toBe('下载更新');
 invoke.mockResolvedValueOnce(undefined);click('下载更新');
 await vi.waitFor(()=>expect(get(updateDownload).stage).toBe('ready'));
 expect(document.querySelector('[role=alert]')).toBeNull();
});
