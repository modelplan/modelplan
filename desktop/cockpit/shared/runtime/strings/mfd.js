// Notice wording for official resets, the percent basis caption and the peak label. [class, zh-CN, en]
import {register} from '../i18n.js';

register('mfd', {
  alResetAnn: ['alert', '{s} 官方额度重置 · {at} · 已公告', '{s} official reset · {at} · announced'], // D519: official times say 已公告 / 已确认; 预计 is our own forecast
  alResetSoon: ['alert', '{s} 官方额度重置 · 时间待定', '{s} official reset · time TBA'],
  alResetConf: ['alert', '{s} 官方额度重置 · 已确认', '{s} official reset · confirmed'],
  alBankedAnn: ['alert', '{s} 官方额外重置 · {at} · 已公告', '{s} official banked reset · {at} · announced'],
  alBankedSoon: ['alert', '{s} 官方额外重置 · 时间待定', '{s} official banked reset · time TBA'],
  alBankedConf: ['alert', '{s} 官方额外重置 · 已确认', '{s} official banked reset confirmed'],
  // D516 section 2.4: one percent basis per screen, following the Settings choice. The caption names it on pages that list quota %.
  pctHeadLeft: ['silk', '剩余%', '% left'],
  pctHeadUsed: ['silk', '已用%', '% used'],
  peak: ['silk', '高峰时段', 'Peak hours'],
  peakNow: ['lcd', '进行中', 'now'],
});
