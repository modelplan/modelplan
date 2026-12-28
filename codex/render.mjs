// Text twin of clients/go/internal/render on main.
const recommendation = m => m.configurations.find(c => c.effort === m.recommended);
function timeRatio(e, base) {
  if (!Number.isFinite(e?.time) || !(base?.time > 0) || !e.timeBasis || !base.timeBasis) return null;
  if (!['source', 'cohort', 'boundary', 'referenceSeconds'].every(k => e.timeBasis[k] === base.timeBasis[k])) return null;
  return e.time / base.time;
}
export const words = {
  zh: { which:"选哪台",at:"各模型都在 ★推荐档",base:"成本以 %s 为 ×1",ability:"能力",cost:"成本",time:"耗时",skip:"跳过",why:"又贵又不更强",strongest:"最强",best_value:"最划算",cheapest:"最省",dominated:"不如 %s",equivalent_costlier:"≈ %s 但更贵",recommended:"推荐",estimated:"估算",vs:"相对 ★推荐",pts:"分",step:"↑ 比低一档" },
  en: { which:"Which engine",at:"every model at its ★ recommended effort",base:"cost relative to %s = ×1",ability:"ability",cost:"cost",time:"time",skip:"Skip",why:"costs more, not stronger",strongest:"strongest",best_value:"best value",cheapest:"cheapest",dominated:"not better than %s",equivalent_costlier:"≈ %s, costs more",recommended:"recommended",estimated:"estimate",vs:"vs ★",pts:"pts",step:"↑ vs one below" },
};
export const short = name => name.replace(/^(Claude |Gemini )/, "");
export const ratio = v => typeof v !== "number" || !Number.isFinite(v) ? "—" : "×" + v.toFixed(v < 1 ? 2 : v < 10 ? 1 : 0);
export const pad = (s,n) => s + " ".repeat(Math.max(0,n-[...s].reduce((v,c)=>v+(/[\p{Script=Han}\u3000-\u303f\uff00-\uffef]/u.test(c)?2:1),0)));
function bar(frac,n) {
  const eighths=Math.round(Math.max(0,Math.min(1,frac))*n*8),rest=eighths%8;
  return pad("█".repeat(Math.floor(eighths/8))+(rest?" ▏▎▍▌▋▊▉█"[rest]:""),n);
}
export const tagText = (r,names,lang="zh") => (r.tags ?? []).map(k => (words[lang][k] ?? k).replace("%s",names[r.dominatedBy?.id]??"—")).join(" ");
export function renderLineup(data,lang="zh") {
  const t=words[lang], l=data.lineup; if (!l) return "openai: no published lineup (at least two complete comparable models required)";
  const by=Object.fromEntries(data.models.map(m=>[m.id,m])),names=Object.fromEntries(Object.entries(data.modelNames ?? Object.fromEntries(data.models.map(m=>[m.id,m.name]))).map(([id,name])=>[id,short(name)]));
  // Subset queries display the requested rows but retain the full published baseline.
  const name=id=>names[id]??id, rows=l.members.filter(r=>by[r.id]).slice().sort((a,b)=>(b.ability??0)-(a.ability??0));
  const out=[`WHICH ENGINE ${t.which} · OpenAI · ${t.at} · ${t.base.replace("%s",name(l.baseline))}`];
  for(const s of l.steps) out.push(`  ${pad(name(s.from)+" → "+name(s.to),26)}  ${t.ability} ${s.abilityDelta>=0?"+":""}${s.abilityDelta.toFixed(1)}  ${t.cost} ${ratio(s.costRatio)}`);
  const skip=l.members.filter(r=>r.dominatedBy).map(r=>name(r.id));
  if(skip.length)out.push(`  ${t.skip}${lang==="zh"?"：":": "}${skip.join(lang==="zh"?"、":", ")}${lang==="zh"?"（":" ("}${t.why}${lang==="zh"?"）":")"}`);
  out.push("");const aMax=Math.max(0,...l.members.map(r=>r.ability??0)),xMax=Math.max(1,...l.members.map(r=>r.costRelative??1));
  for(const r of rows){ const m=by[r.id],rec=recommendation(m),eff=rec?"★"+rec.label:"—";
    if(r.status==="incomplete"){out.push(`  ${pad(name(r.id),18)} ${pad(eff,8)}  —`);continue;}
    const cells=Math.max(1,Math.round((Math.log2(r.costRelative)+1)/(Math.log2(xMax)+1)*5));
    out.push(`  ${pad(name(r.id),18)} ${pad(eff,8)} ${t.ability} ${r.ability.toFixed(1).padStart(5)} ${bar(aMax?r.ability/aMax:0,12)}  ${t.cost} ${pad(ratio(r.costRelative),6)} ${"▰".repeat(cells)+"▱".repeat(5-cells)}  ${tagText(r,names,lang)}`);
  }
  return out.join("\n")+"\n";
}
// Speed tiers for one model, as in `modelplan effort`: "⚡ Codex Fast  plan quota ×2.5 · credits ×2 · about ×1.5 faster · generation time about ×0.67".
const g2=v=>String(Math.round(v*100)/100),PLANS={"chatgpt-pro-200":"Pro $200","chatgpt-pro-500":"Pro $500","enterprise-eligible":"Enterprise","edu-eligible":"Edu"};
export function renderSpeed(m,tiers=[],lang="zh") {
  const zh=lang==="zh",out=[];
  for(const t of tiers){const x=t.models.find(v=>v.modelId===m.id);if(!x)continue;
    const parts=t.billing.map(b=>b.billsTo==="plan-quota"?(zh?"套餐额度 ×":"plan quota ×")+g2(b.ratio):b.billsTo==="credits"?(zh?"积分 ×":"credits ×")+g2(b.ratio):null).filter(Boolean);
    const s=x.speed.ratio,upTo=x.speed.qualifier==="up-to";
    parts.push(s==null?(zh?"提速未公布":"speed-up not stated"):upTo?(zh?`提速最多 ×${g2(s)} · 生成耗时最低 ×${g2(1/s)}`:`up to ×${g2(s)} faster · generation time ≥ ×${g2(1/s)}`):(zh?`提速约 ×${g2(s)} · 生成耗时约 ×${g2(1/s)}`:`about ×${g2(s)} faster · generation time about ×${g2(1/s)}`));
    if(t.caveats?.includes("restricted-plans")){const ps=(t.eligibility?.plans??[]).map(p=>PLANS[p]).filter(Boolean);if(ps.length)parts.push((zh?"仅 ":"only ")+ps.join(" / "));}
    out.push(`  ${t.tier==="ultrafast"?"⚡⚡":"⚡"} Codex ${t.label}  ${parts.join(" · ")}`);}
  return out.length?out.join("\n")+"\n":"";
}
export function renderEffort(m,lang="zh",tiers=[],measured=[]) {
  const t=words[lang],rec=recommendation(m),ri=m.configurations.indexOf(rec);
  const out=[`${m.name}  ${m.configurations.length} · ★ ${rec?.label??"—"} ${t.recommended} · ${t.vs} · ${t.step}`];
  for(let i=m.configurations.length-1;i>=0;i--){const c=m.configurations[i];
    const g=gain(rec,c),a=c.ability===null?"—":rec?.ability==null||g===null?c.ability.toFixed(1):`${c.ability.toFixed(1)} (${g>=0?"+":""}${g.toFixed(1)}${t.pts})`;
    const cost=c.cost===null||!rec?.cost?"—":ratio(c.cost/rec.cost);
    const value=timeRatio(c,rec);
    const time=value===null?"—":ratio(value)+((c.timeEstimated||rec.timeEstimated)?" "+t.estimated:"");
    out.push(`  ${i===ri?"◆":ri>=0&&i>ri?"┆":"│"} ${pad(i===ri?"★ "+c.label:c.label,8)}  ${t.ability} ${pad(a,14)}  ${t.cost} ${pad(cost,7)}  ${t.time} ${pad(time,6)}  ${stepUp(m.configurations,i,t.pts)}`.trimEnd());
  }
  return out.join("\n")+"\n"+renderSpeed(m,tiers,lang)+renderMeasured(m,measured,lang,tiers);
}

// The user's own measured speed for this model, as `modelplan effort`: each effort against ★ in
// standard mode (with the published time multiple), a speed mode's output rate against the same
// effort in standard mode (with the published speed-up). Rows come from `modelplan history --json`.
export const measuredWords={
  zh:{title:"你的实测（只在这台电脑上，近 28 天；只读时间戳和 token 数）",turn:"每轮 %s",tokens:"%s token",rate:"输出 %s tok/s",ttft:"首字 %s",turns:"%s 轮",few:"样本不足（%t 轮，%r 次请求）",dflt:"默认档",pub:"（公布 %s）",about:"（公布约 %s）",upTo:"（公布最多 %s）",s:"秒",m:"分"},
  en:{title:"Measured here (this machine only, last 28 days; timestamps and token counts only)",turn:"turn %s",tokens:"%s tokens",rate:"%s tok/s out",ttft:"first token %s",turns:"%s turns",few:"too few samples (%t turns, %r requests)",dflt:"default",pub:" (published %s)",about:" (published about %s)",upTo:" (published up to %s)",s:"s",m:"m"},
};
export const measuredOf=(m,rows)=>(rows??[]).filter(r=>r.model===m.id||m.harnessIds?.codex?.includes(r.model));
export const seconds=(v,w)=>v<10?v.toFixed(1)+w.s:v<60?Math.round(v)+w.s:Math.floor(Math.round(v)/60)+w.m+String(Math.round(v)%60).padStart(2,"0")+w.s;
export const kTokens=v=>v<1000?String(Math.round(v)):(v/1000).toFixed(1)+"k";
export function renderMeasured(m,rows,lang="zh",tiers=[]) {
  const w=measuredWords[lang],xs=measuredOf(m,rows);if(!xs.length)return "";
  const rec=recommendation(m),idx=x=>m.configurations.findIndex(c=>c.effort===x.effort);
  xs.sort((a,b)=>idx(b)-idx(a)||(a.speed<b.speed?-1:a.speed>b.speed?1:0));
  const star=xs.find(x=>!x.speed&&rec&&x.effort===rec.effort),x2=v=>"×"+v.toFixed(2);
  const label=x=>{const c=x.effort?m.configurations.find(c=>c.effort===x.effort):null;let l=c?(c===rec?"★":"")+c.label:(x.effort||w.dflt);return x.speed?l+" ⚡"+(x.speed==="fast"?"":x.speed):l;};
  const out=["",w.title,`▲ Codex · ${m.name}`];
  for(const x of xs){
    if(x.turnSeconds==null&&x.outputTokensPerSecond==null){out.push(`  ${pad(label(x),14)}  ${w.few.replace("%t",x.turns).replace("%r",x.requests)}`);continue;}
    const vs=star&&!x.speed&&x.effort!==star.effort,parts=[];
    if(x.turnSeconds!=null){let p=w.turn.replace("%s",seconds(x.turnSeconds,w));if(vs&&star.turnSeconds>0){p+=" "+x2(x.turnSeconds/star.turnSeconds);const c=m.configurations.find(c=>c.effort===x.effort);if(c?.time>0&&rec?.time>0)p+=w.pub.replace("%s",x2(c.time/rec.time));}parts.push(p);}
    if(x.turnOutputTokens!=null)parts.push(w.tokens.replace("%s",kTokens(x.turnOutputTokens))+(vs&&star.turnOutputTokens>0?" "+x2(x.turnOutputTokens/star.turnOutputTokens):""));
    if(x.outputTokensPerSecond!=null){let p=w.rate.replace("%s",Math.round(x.outputTokensPerSecond));const std=x.speed?xs.find(y=>!y.speed&&y.effort===x.effort&&y.outputTokensPerSecond>0):null;
      if(std){p+=" "+x2(x.outputTokensPerSecond/std.outputTokensPerSecond);const t=tiers.find(t=>t.tier===x.speed),s=t?.models?.find(v=>v.modelId===m.id)?.speed;if(s?.ratio!=null)p+=(s.qualifier==="up-to"?w.upTo:w.about).replace("%s","×"+g2(s.ratio));}parts.push(p);}
    if(x.ttftSeconds!=null)parts.push(w.ttft.replace("%s",seconds(x.ttftSeconds,w)));
    parts.push(w.turns.replace("%s",x.turns));
    out.push(`  ${pad(label(x),14)}  ${parts.join(" · ")}`);
  }
  return out.join("\n")+"\n";
}

// What moving between two efforts of one model buys, as the CLI's digest.Gain: from client-v1.7 the difference of
// the published within-model chain (null without a bridge); before, ability was that chain.
export function gain(from,to) {
  if(!from||!to)return null;const key=("abilityWithinModel" in from||"abilityWithinModel" in to)?"abilityWithinModel":"ability";
  const a=from[key],b=to[key];return typeof a==="number"&&typeof b==="number"?b-a:null;
}
// One effort against the next lower one, as in the CLI: "↑ +3.7分 ×1.45".
export function stepUp(es,i,pts) {
  if(i===0)return "";const lo=es[i-1],hi=es[i],d=gain(lo,hi);
  if(![lo.ability,hi.ability,lo.cost,hi.cost,d].every(v=>typeof v==="number"&&Number.isFinite(v))||lo.cost<=0)return "↑ —";
  return `↑ ${d>=0?"+":""}${d.toFixed(1)}${pts} ×${(hi.cost/lo.cost).toFixed(2)}`;
}

export const quotaWords = {
  zh:{resetOpportunity:"可用的重置机会 %n 次",resetOpportunities:"可用的重置机会 %n 次",
    title:"你的 Codex 额度（本机读取）",none:"本机没有可读的 Codex 额度",used:"已用",resets:"重置还有",kinds:{five_hour:"5小时",weekly:"每周",monthly:"每月",unknown:"窗口"},pace:{surplus:"有余量",on_track:"正常",tight:"偏紧",exhausted:"用完",reset_passed:"已过重置",unknown:"—"},
    headroom:{spend:"额度有余量：按现在的速度重置前用不完，可以升档、换更强的模型或开 Fast，直到用量追上时间",normal:"额度正常：按 ★ 推荐档用，不必节省",conserve:"额度偏紧：保持 ★ 或降一档",exhausted:"额度已用完：等重置或换用其他套餐",unknown:"额度未知"},stale:"读数较旧",d:"天",h:"时",m:"分",
    others:"其他套餐（本机读取）",reader:{cli:"modelplan CLI 读取",python:"Python 回退读取",account:"Codex 账号读数"},setup:{hintsDisabled:"自动提示已关闭；命令和面板仍可使用",codexbar:"设置：%n 没有通过 CodexBar 读到（%s%r）；需要 %x",codexbarCli:"设置：已开启 CodexBar（%l），CodexBar CLI 还不可用%f",fetching:"设置：正在下载插件配套的 modelplan CLI %m，完成后下一条消息起提醒生效",fetchFailed:"设置：插件配套的 modelplan CLI %m 下载失败（%f）；可在看板点“重试”",fetchOff:"设置：已关闭自动下载（MODELPLAN_PLUGIN_CLI=off），本机也没有 modelplan CLI，提醒未启用",unsupported:"设置：此平台不受支持；公开客户端支持 macOS 和 Linux",outdated:"设置：正在使用你安装的 CLI %v（旧于插件配套的 %m）",outdatedFetching:"，配套版本下载好后自动切换",outdatedFailed:"；配套版本下载失败（%f），可在看板点“重试”",failed:"设置：modelplan CLI 运行失败（%e）",hookNever:"设置：钩子在本机还没运行过，提醒尚未验证。插件看不到授权状态；如果还没允许：桌面端点输入框旁带黄点的钩子图标，找到来源 modelplan-codex 并允许，CLI 里输入 /hooks。允许后发一条消息即可验证",hookStale:"设置：钩子定义已更新，新定义还没运行过；Codex 会跳过它，直到你重新审核（桌面端输入框旁的钩子图标，或 CLI 的 /hooks）",hookFailed:"设置：提醒计算失败（%r），最近一次成功：%s；不影响发消息，下一条消息会重试",adviceFailed:"设置：读取提醒失败（%x）",panelOld:"插件已更新到 %n，正在运行的还是 %o：重启 Codex（或新开任务）后再看",never:"从未",ok:"设置完整：CLI %v · 钩子 %a前在本机运行（任一对话）· 提醒计算正常",quiet:"，当前没有需要提醒的事"},credits:"%n 次完整重置可用%e · 需在 Codex 中自己兑换",creditsExpire:"，最早 %s 到期",usage:"点数 %b",usageUnlimited:"不限量",usageAge:" · %s前读取",onCredits:"额度已用完：继续用会扣点数",thread:{"current-thread":"当前会话","recent-thread":"最近本机会话"},threadUnknown:"不一定是这次对话",defaultEffort:"默认档",observed:"%s前观测",unseen:"本机未观测到",runsOut:"按最近的用量约 %s后用完",hintsOff:"主动提醒未启用",hintReason:{cli_missing:"插件配套的 modelplan CLI 尚未就绪",cli_without_advise:"本机 modelplan CLI 太旧，不支持 advise，请升级",advice_invalid:"CLI 返回的提醒无法解析",cli_failed:"modelplan CLI 运行失败"}},
  en:{resetOpportunity:"%n reset opportunity available",resetOpportunities:"%n reset opportunities available",
    title:"Your Codex quota (read on this machine)",none:"No Codex quota readable on this machine",used:"used",resets:"resets in",kinds:{five_hour:"5h",weekly:"week",monthly:"month",unknown:"window"},pace:{surplus:"surplus",on_track:"on track",tight:"tight",exhausted:"exhausted",reset_passed:"reset since",unknown:"—"},
    headroom:{spend:"Room to spare: at this pace it resets unused; step up the effort, use the stronger model or use Fast until usage catches up",normal:"On pace: use the ★ effort, no need to save",conserve:"Tight: stay at ★ or step down",exhausted:"Exhausted: wait for the reset or use another plan",unknown:"Quota unknown"},stale:"old reading",d:"d",h:"h",m:"m",
    others:"Other plans (read on this machine)",reader:{cli:"read by the modelplan CLI",python:"read by the Python fallback",account:"Codex account reading"},setup:{hintsDisabled:"Automatic hints are off; commands and the panel still work",codexbar:"Setup: %n was not read through CodexBar (%s%r); needs %x",codexbarCli:"Setup: CodexBar is on (%l) but its CLI is not available yet%f",fetching:"Setup: fetching the plugin's modelplan CLI %m; hints start with the next message after it lands",fetchFailed:"Setup: fetching the plugin's modelplan CLI %m failed (%f); click Retry on the dashboard",fetchOff:"Setup: fetching is off (MODELPLAN_PLUGIN_CLI=off) and no modelplan CLI is installed, so hints are off",unsupported:"Setup: this platform is not supported; public clients support macOS and Linux",outdated:"Setup: using the CLI you installed, %v (older than the plugin's %m)",outdatedFetching:"; it switches once the plugin's copy lands",outdatedFailed:"; fetching the plugin's copy failed (%f), click Retry on the dashboard",failed:"Setup: modelplan CLI failed (%e)",hookNever:"Setup: the hook has not run on this machine yet, so hints are not verified. Plugins cannot see whether it is allowed; if not yet: in the desktop app click the hook icon with a yellow dot next to the input, find source modelplan-codex and allow it; in the CLI type /hooks. Send a message afterwards to verify",hookStale:"Setup: the hook definition changed and the new one has not run; Codex skips it until you review it again (the hook icon next to the input in the desktop app, or /hooks in the CLI)",hookFailed:"Setup: hints failed (%r), last success: %s; messages are not blocked, the next one retries",adviceFailed:"Setup: reading hints failed (%x)",panelOld:"The plugin was updated to %n but %o is still running: restart Codex (or open a new task) and look again",never:"never",ok:"Setup complete: CLI %v · hook ran %a ago on this machine (any chat) · hints computed",quiet:"; nothing to flag right now"},credits:"%n full reset credit(s) available%e · redeem them in Codex yourself",creditsExpire:", first expires %s",usage:"credits %b",usageUnlimited:"unlimited",usageAge:" · read %s ago",onCredits:"Exhausted: further use draws on credits",thread:{"current-thread":"this thread","recent-thread":"latest local thread"},threadUnknown:"may not be this conversation",defaultEffort:"default effort",observed:"seen %s ago",unseen:"not seen on this machine",runsOut:"at the recent rate, used up in %s",hintsOff:"Proactive hints off",hintReason:{cli_missing:"the plugin's modelplan CLI is not ready yet",cli_without_advise:"the installed modelplan CLI is too old for advise; upgrade it",advice_invalid:"the CLI's hints could not be parsed",cli_failed:"the modelplan CLI failed"}},
};
// Codex keeps GPT Reserve as its own allowance (limit "reserve"); other limit ids show as they are.
export const limitName=l=>l==="reserve"?"Reserve":l;
export function duration(min,q) {
  if(min<60)return `${min}${q.m}`;
  if(min<48*60)return min%60?`${Math.floor(min/60)}${q.h}${min%60}${q.m}`:`${min/60}${q.h}`;
  const d=Math.floor(min/1440),h=Math.floor((min%1440)/60);return h?`${d}${q.d}${h}${q.h}`:`${d}${q.d}`;
}
function renderAgentWindow(account, window, lang, q, evaluatedAt) {
  const verdict = account.quotaDisplay?.[0]?.windows?.find(entry => entry.id === window.id);
  const remaining = typeof window.remainingPercent === 'number'
    ? `${window.remainingPercent}% ${lang === 'zh' ? '剩余' : 'remaining'}` : '—';
  const age = (Date.parse(evaluatedAt) - Date.parse(window.observedAt)) / 60000;
  const observed = Number.isFinite(age)
    ? q.observed.replace('%s', duration(Math.max(0, Math.round(age)), q))
    : window.observedAt ?? null;
  const reset = window.resetsAt ? `${q.resets} ${window.resetsAt}` : null;
  return '    ' + [`${window.label?.[lang] ?? window.role} ${remaining}`, verdict?.state, observed, reset]
    .filter(Boolean).join(' · ');
}

function resetLine(rowId, count, q) {
  if (rowId === 'codex') return q.credits.replace('%n', count).replace('%e', '');
  return (count === 1 ? q.resetOpportunity : q.resetOpportunities).replace('%n', count);
}

export function renderQuota(quota,lang="zh",advice=null,setup=null) {
  const q=quotaWords[lang],a=quota?.account,status=s=>setup?setupStatusLines(setup,q):hintStatus(advice,q);
  if(quota?.summary){
    const summary=quota.summary;
    const lines=summary.rows.flatMap(row=>[
      `${row.name?.[lang]??row.id} · ${row.state}${row.reason?.text?.[lang]?` · ${row.reason.text[lang]}`:""}`,
      ...row.accounts.flatMap(account=>[
        `  ${account.plan?.name?.[lang]??account.plan?.id??""} · ${account.route} · ${account.valueState}${account.quotaDisplay?.[0]?.state?` · ${account.quotaDisplay[0].state}`:""}`,
        ...account.windows.map(window => renderAgentWindow(account, window, lang, q, summary.evaluatedAt)),
        ...(account.credits?.balance != null
          ? ['    ' + [account.credits.unit, account.credits.currency, account.credits.balance].filter(v => v != null).join(' ')]
          : []),
        ...(account.resetCards?.count != null
          ? [`    ${resetLine(row.id, account.resetCards.count, q)}`]
          : []),
      ]),
    ]);
    return [summary.status==="unavailable"?`${q.none} (${summary.reason})`:q.title,...lines,...(advice?.events??[]).map(e=>e.text[lang]??e.text.en),...status()].join("\n")+"\n";
  }
  if(!a)return `${q.none}${quota?.reason?" ("+quota.reason+")":""}.\n`+[...otherLines(quota,q),...status()].map(l=>l+"\n").join("");
  const age=w=>typeof w?.ageMinutes==="number"&&w.ageMinutes>60?` · ${q.observed.replace("%s",duration(w.ageMinutes,q))}`:"";
  const head=[q.title,a.plan].filter(Boolean).join(" · ")+(a.stale?` · ${q.stale}`:"");
  const lines=[...threadLine(a.harness,q,quota.evaluatedAt),...a.windows.map(w=>{const kind=q.kinds[w.kind]??w.kind,used=typeof w.usedPercent==="number"?`${Math.round(w.usedPercent)}% ${q.used}`:"—";
    const reset=typeof w.resetsInMinutes==="number"?` · ${q.resets} ${duration(w.resetsInMinutes,q)}`:"";
    const out=typeof w.runsOutInMinutes==="number"?` · ${q.runsOut.replace("%s",duration(w.runsOutInMinutes,q))}`:"";
    return `  ${kind}${w.limit?" "+limitName(w.limit):""} ${used}${reset} · ${q.pace[w.pace]??w.pace}${out}${age(w)}`;}),
    ...["five_hour","weekly"].filter(k=>!a.windows.some(w=>w.kind===k&&!w.limit)).map(k=>`  ${q.kinds[k]} ${q.unseen}`)];
  const hints=(advice?.events??[]).map(e=>`  ${e.severity==="warn"?"!":"↑"} ${e.text[lang]??e.text.en}`);
  const cs=(a.cards??[]).filter(c=>c.kind==="full"&&c.count>0),first=cs.map(c=>c.expiresAt).filter(Boolean).sort()[0];
  const credits=cs.length?[`  ◆ ${q.credits.replace("%n",cs.reduce((s,c)=>s+c.count,0)).replace("%e",first?q.creditsExpire.replace("%s",first.slice(0,16).replace("T"," ")+"Z"):"")}`]:[];
  // Usage credits (bought or granted): Codex draws on them once a plan window is used up.
  const u=a.credits,bal=typeof u?.balance==="number"?Math.floor(u.balance).toLocaleString("en-US"):u?.unlimited?q.usageUnlimited:null;
  const usage=u&&bal?[`  ◇ ${q.usage.replace("%b",bal)}${typeof u.ageMinutes==="number"&&u.ageMinutes>=15?q.usageAge.replace("%s",duration(u.ageMinutes,q)):""}`]:[];
  const verdict=a.headroom==="exhausted"&&usage.length?q.onCredits:q.headroom[a.headroom]??a.headroom;
  const reader=a.via==="codex-account"?q.reader.account:quota.reader?q.reader[quota.reader]:null;
  return [head,...lines,...credits,...usage,`  → ${a.pool?limitName(a.pool)+" · ":""}${verdict}`,...hints,...otherLines(quota,q),...status(),...(reader?[`  · ${reader}`]:[])].join("\n")+"\n";
}
// Other plans, read natively or through CodexBar (so marked): one line each, its windows as read.
function otherLines(quota,q){
  const os=quota?.others??[];if(!os.length)return [];
  return [q.others,...os.map(o=>`  ${o.name}${o.plan?" "+o.plan:""}${o.via==="codexbar"?" · CodexBar":""}: `+(o.windows.map(w=>`${q.kinds[w.kind]??w.kind}${w.limit?" "+w.limit:""} ${typeof w.usedPercent==="number"?Math.round(w.usedPercent)+"% "+q.used:"—"}`+
    (typeof w.resetsInMinutes==="number"?` ↻ ${duration(w.resetsInMinutes,q)}`:"")).join(" · ")||"—")+(o.stale?` · ${q.stale}`:""))];
}
// Each setup part on its own line, only what is not ready; one line when everything is.
function setupStatusLines(s,q){
  const c=s.cli??{},h=s.hook??{},out=s.pluginUpdate?[q.setup.panelOld.replace("%n",s.pluginUpdate.installed).replace("%o",s.pluginUpdate.running)]:[],zh=q===quotaWords.zh,ago=v=>v?Math.max(0,Math.round((Date.now()-Date.parse(v))/60000)):null;
  const mins=m=>m===null?"":zh?(m<60?`${m}分`:`${Math.round(m/60)}时`):(m<60?`${m}m`:`${Math.round(m/60)}h`);
  const fill=t=>t.replace("%v",c.version??"").replace("%m",c.min??"").replace("%f",c.fetchError??c.error??"").replace("%e",c.error??s.advice?.error??"").replace("%a",mins(ago(h.lastRun)))
    .replace("%r",(h.result??"").replace(/^failed: /,"")).replace("%s",h.lastSuccess?mins(ago(h.lastSuccess))+(zh?"前":" ago"):q.setup.never);
  if(c.status==="fetching")out.push(fill(q.setup.fetching));
  else if(c.status==="failed"&&!c.path)out.push(fill(q.setup.fetchFailed));
  else if(c.status==="missing")out.push(q.setup.fetchOff);
  else if(c.status==="unsupported")out.push(q.setup.unsupported);
  else if(c.status==="outdated")out.push(fill(q.setup.outdated)+(c.fetchError?fill(q.setup.outdatedFailed):c.fetchOff?"":q.setup.outdatedFetching));
  else if(c.status==="failed")out.push(fill(q.setup.failed));
  if(s.automaticHints===false)out.push(q.setup.hintsDisabled);
  else if(!h.lastRun)out.push(q.setup.hookNever);
  else if(h.current===false)out.push(q.setup.hookStale);
  else if(h.result?.startsWith("failed"))out.push(fill(q.setup.hookFailed));
  const cb=s.codexbar;
  if(cb?.enabled?.length&&!cb.binary)out.push(q.setup.codexbarCli.replace("%l",cb.enabled.join(", ")).replace("%f",cb.fetch?(zh?"：":": ")+cb.fetch:""));
  else for(const p of cb?.providers??[])if(p.status!=="ok")out.push(q.setup.codexbar.replace("%n",p.name).replace("%s",p.status).replace("%r",p.reason?(zh?"：":": ")+p.reason:"").replace("%x",p.needs??"—"));
  if((c.status==="ok"||c.status==="outdated")&&s.advice?.status==="unavailable"&&s.advice.reason!=="cli_missing")out.push(fill(q.setup.adviceFailed).replace("%x",(q.hintReason[s.advice.reason]??s.advice.reason)+(s.advice.error?": "+s.advice.error:"")));
  if(!out.length&&s.advice?.status==="ok")out.push(fill(q.setup.ok)+(s.adviceEvents===0?q.setup.quiet:""));
  return out.map(l=>"  · "+l);
}
// Hints are an optional add-on; say when and why they are off instead of showing nothing.
function hintStatus(advice,q){
  if(advice?.status!=="unavailable")return [];
  return [`  · ${q.hintsOff}${advice.reason?(q===quotaWords.zh?"：":": ")+(q.hintReason[advice.reason]??advice.reason):""}`];
}
// Which thread the model and effort came from. Only current-thread is this conversation.
function threadLine(h,q,evaluatedAt){
  if(!h?.model&&!h?.effort)return [];
  const ago=h.observedAt&&evaluatedAt?Math.max(0,Math.round((Date.parse(evaluatedAt)-Date.parse(h.observedAt))/60000)):null;
  const parts=[h.model,h.effort||q.defaultEffort,h.serviceTier==="fast"?"⚡ Fast":h.serviceTier||null].filter(Boolean).join(" · ");
  const note=[ago!==null?q.observed.replace("%s",duration(ago,q)):null,h.attribution==="current-thread"?null:q.threadUnknown].filter(Boolean).join(", ");
  const zh=q===quotaWords.zh;
  return [`  ${q.thread[h.attribution]??q.thread["recent-thread"]}${zh?"：":": "}${parts}${note?(zh?`（${note.replace(", ","，")}）`:` (${note})`):""}`];
}
