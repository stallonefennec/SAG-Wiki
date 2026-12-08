<script lang="ts">
 import {onMount} from 'svelte';
 import {Button, Popover, IsUsingKeyboard} from 'bits-ui';
 import {t, language} from '../lib/i18n';
 import {icon} from '../lib/icons';
 import {api} from '../lib/api';
 import {surface} from '../lib/motion';
 import {isAgyCliAddress} from '../lib/providers';
 import type {AgyUsage, AgyUsageBucket, AgyUsageGroup, ModelConfig} from '../lib/types';

 let {
  config,
  refreshKey = 0,
 }: {
  config: ModelConfig;
  refreshKey?: number;
 } = $props();

 const keyboard = new IsUsingKeyboard();
 let usage =$state<AgyUsage | null>(null);
 let loading = $state(false);
 let failed =$state(false);
 let requestSeq = 0;

 function percentOf(fraction: number): number {
  if (!Number.isFinite(fraction)) return 0;
  return Math.min(100, Math.max(0, Math.round(fraction * 100)));
 }

 function isFiveHourBucket(bucket: AgyUsageBucket): boolean {
  const text = `${bucket.window} ${bucket.id} ${bucket.name}`.toLowerCase();
  return text.includes('5h') || text.includes('5_h') || text.includes('5-h') || text.includes('5 hour') || text.includes('five_hour') || text.includes('hour');
 }

 function isWeeklyBucket(bucket: AgyUsageBucket): boolean {
  const text = `${bucket.window} ${bucket.id} ${bucket.name}`.toLowerCase();
  return text.includes('week');
 }

 function pickGroup(groups: AgyUsageGroup[], modelName: string): AgyUsageGroup | null {
  if (!groups.length) return null;
  const lower = (modelName || '').toLowerCase();
  if (lower.includes('claude') || lower.includes('gpt') || lower.includes('opus') || lower.includes('sonnet') || lower.includes('o1') || lower.includes('o3')) {
   const found = groups.find(group => {
    const name = group.name.toLowerCase();
    return name.includes('claude') || name.includes('gpt');
   });
   if (found) return found;
  }
  if (lower.includes('gemini') || !lower || lower === 'auto') {
   const found = groups.find(group => group.name.toLowerCase().includes('gemini'));
   if (found) return found;
  }
  return groups[0];
 }

 function formatResetTime(iso: string, locale: string): string {
  if (!iso) return '';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime()) || parsed.getTime() <= 0) return '';
  try {
   return new Intl.DateTimeFormat(locale || undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
   }).format(parsed);
  } catch {
   return parsed.toLocaleString();
  }
 }

 const activeGroup = $derived(usage ? pickGroup(usage.groups ?? [], config.model) : null);
 const fiveHour = $derived(activeGroup?.buckets.find(isFiveHourBucket) ?? null);
 const weekly = $derived(activeGroup?.buckets.find(isWeeklyBucket) ?? null);
 const fallbackBucket = $derived(!fiveHour && !weekly ? (activeGroup?.buckets[0] ?? null) : null);

 const lowestPercent = $derived.by(() => {
  const list = [fiveHour, weekly, fallbackBucket].filter((item): item is AgyUsageBucket => !!item);
  if (!list.length) return null;
  return Math.min(...list.map(item => percentOf(item.remaining_fraction)));
 });

 const badgeText = $derived.by(() => {
  if (failed || !usage || !activeGroup) return $t('额度 --');
  const parts: string[] = [];
  if (fiveHour) parts.push(`5h ${percentOf(fiveHour.remaining_fraction)}%`);
  if (weekly) parts.push($t('周 {value0}%', {value0: percentOf(weekly.remaining_fraction)}));
  if (!parts.length && fallbackBucket) parts.push(`${percentOf(fallbackBucket.remaining_fraction)}%`);
  return parts.length ? parts.join(' · ') : $t('额度 --');
 });

 const severity = $derived(lowestPercent === null ? '' : lowestPercent <= 10 ? 'critical' : lowestPercent < 20 ? 'low' : '');

 async function fetchUsage() {
  if (!isAgyCliAddress(config?.url)) return;
  const seq = ++requestSeq;
  loading = true;
  try {
   const next = await api<AgyUsage>('agy_usage', {config});
   if (seq !== requestSeq) return;
   usage = next;
   failed = false;
  } catch {
   if (seq !== requestSeq) return;
   failed = true;
  } finally {
   if (seq === requestSeq) loading = false;
  }
 }

 $effect(() => {
  const _url = config?.url;
  const _refresh = refreshKey;
  if (isAgyCliAddress(_url)) {
   void fetchUsage();
  }
 });

 onMount(() => {
  const timer = window.setInterval(() => {
   if (isAgyCliAddress(config?.url)) void fetchUsage();
  }, 5 * 60 * 1000);
  return () => window.clearInterval(timer);
 });
</script>

{#if isAgyCliAddress(config?.url)}
 <Popover.Root>
  <Popover.Trigger
   type="button"
   class={`agy-quota-badge ${severity}`}
   aria-label={$t('AGY 剩余额度：{value0}', {value0: badgeText})}
   title={$t('点击查看 AGY 实时额度详情')}
  >
   <span class="agy-quota-dot" aria-hidden="true"></span>
   <span>{badgeText}</span>
  </Popover.Trigger>
  <Popover.Portal>
   <Popover.Content side="top" align="end" sideOffset={8} collisionPadding={12} forceMount>
    {#snippet child({props, wrapperProps, open})}
     {#if open}
      <div {...wrapperProps}>
       <div {...props} class="agy-quota-popover" transition:surface|global={{keyboard: keyboard.current}}>
        <div class="agy-quota-popover-head">
         <strong>{$t('AGY 实时额度')}</strong>
         <Button.Root type="button" class="icon-button agy-quota-refresh" disabled={loading} aria-label={$t('刷新额度')} title={$t('刷新额度')} onclick={() => void fetchUsage()}>
          {@html icon('refresh')}
         </Button.Root>
        </div>
        {#if usage?.groups?.length}
         <div class="agy-quota-groups">
          {#each usage.groups as group (group.name)}
           <section class="agy-quota-group">
            <div class="agy-quota-group-name">{group.name}</div>
            {#each group.buckets as bucket (bucket.id || bucket.name)}
             {@const pct = percentOf(bucket.remaining_fraction)}
             {@const bucketSeverity = pct <= 10 ? 'critical' : pct < 20 ? 'low' : ''}
             {@const resetLabel = formatResetTime(bucket.reset_time, $language)}
             <div class={`agy-quota-bucket ${bucketSeverity}`}>
              <div class="agy-quota-bucket-row">
               <span class="agy-quota-bucket-name">{bucket.name || bucket.window || bucket.id}</span>
               <span class="agy-quota-bucket-pct">{pct}%</span>
              </div>
              <div class="agy-quota-bar" aria-hidden="true">
               <span class="agy-quota-bar-fill" style={`width:${pct}%`}></span>
              </div>
              {#if resetLabel}
               <div class="agy-quota-reset">{$t('重置时间：{value0}', {value0: resetLabel})}</div>
              {/if}
             </div>
            {/each}
           </section>
          {/each}
         </div>
        {:else if loading}
         <p class="agy-quota-empty">{$t('正在获取 AGY 实时额度…')}</p>
        {:else}
         <p class="agy-quota-empty">{$t('暂未能获取额度信息，点击右上角刷新重试。')}</p>
        {/if}
       </div>
      </div>
     {/if}
    {/snippet}
   </Popover.Content>
  </Popover.Portal>
 </Popover.Root>
{/if}
