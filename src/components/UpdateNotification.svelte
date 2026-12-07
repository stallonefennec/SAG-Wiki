<script lang="ts">
 import {onMount} from 'svelte';
 import {checkUpdates,defaultUpdateSettings,updateDownload,updateKey} from '../lib/updates';
 import type {UpdateSettings} from '../lib/types';
 export let config:UpdateSettings=defaultUpdateSettings;
 export let onOpen:(()=>void)|undefined=undefined;
 void onOpen;
 const UPDATE_CHECK_INTERVAL_MS=30*60*1000;
 let mounted=false,checkedKey='';
 onMount(()=>{
  mounted=true;
  const timer=setInterval(()=>{void checkUpdates(config,{automatic:true})},UPDATE_CHECK_INTERVAL_MS);
  return()=>clearInterval(timer);
 });
 $: key=updateKey(config);
 $: if(mounted&&checkedKey!==key&&$updateDownload.stage==='idle'){
  checkedKey=key;
  void checkUpdates(config,{automatic:true});
 }
</script>
