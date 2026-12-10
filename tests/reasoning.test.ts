import {expect,it} from 'vitest';
import {reasoningLevels} from '../src/lib/reasoning';

it.each([
 ['gemini-4-hydrogen-low','固定 · 低'],
 ['claude-sonnet-5-5-high','固定 · 高'],
 ['gemini-4-neon-max','固定 · 极高'],
])('agy 对 %s 展示模型后缀固定档位且不开放独立滑块', (model,label)=>{
 expect(reasoningLevels(model,'wsl agy')).toEqual([{value:null,label}]);
});

it('agy 的未标档模型明确保持默认档位',()=>{
 expect(reasoningLevels('gemini-4-hydrogen','wsl agy')).toEqual([{value:null,label:'默认'}]);
});
