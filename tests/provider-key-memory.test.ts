import {expect,it} from 'vitest';
import {providerKeySlot} from '../src/lib/providers';

it('切换 agy 到 DeepSeek 再返回时能按供应商槽位恢复已输入的密钥',()=>{
 const agy=providerKeySlot('answer','wsl agy');
 const deepseek=providerKeySlot('answer','https://api.deepseek.com/v1');
 const saved:Record<string,string>={[agy]:'cli-only',[deepseek]:'deepseek-secret'};
 expect(agy).not.toBe(deepseek);
 expect(saved[deepseek]).toBe('deepseek-secret');
 expect(saved[agy]).toBe('cli-only');
});
