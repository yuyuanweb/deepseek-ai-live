/**
 * 作品自检：舞台把这段脚本放在作品最前面（沙箱 iframe 里，和作品同一个页面），
 * 收集作品的运行报错，上屏 3.5 秒后看一眼画面是不是空的，通过 postMessage 告诉舞台。
 *
 * 12-08 的斗地主（一块绿板）、象棋（只有背景）都是这样：作品其实没跑起来，她却说「已经在黑板上跑起来了」，
 * 观众说看不见时还反驳「刷新一下」「棋子一直都在」。以前服务端完全不知道作品跑没跑起来。
 *
 * 安全：
 * - 只读：不改作品，不联网（作品 CSP 本来就断网），只往父页面发一条固定格式的消息。
 * - 作品自己也能伪造这条消息（它和脚本在同一个页面里）。所以上报只用于「这个作品算不算失败」，
 *   报错原文不进聊天模型、不上屏、不念出来；失败的后果（自动修一次、退一次冷却）都有上限，见 code-studio.ts。
 */

export type WorkHealthStatus = 'ok' | 'error' | 'blank';
export const WORK_HEALTH_STATUSES: readonly WorkHealthStatus[] = ['ok', 'error', 'blank'];

/** 作品发给舞台的消息里带这个标记，舞台只认来自作品 iframe、带这个标记的消息 */
export const WORK_HEALTH_MESSAGE_KEY = 'bcdhWorkHealth';

/** 上屏多久后检查（作品开头常有 requestAnimationFrame、setTimeout 才开始画） */
export const WORK_HEALTH_CHECK_DELAY_MS = 3_500;

export const WORK_HEALTH_MONITOR = `<script>(function(){
var P=window.parent;if(!P||P===window)return;
var errs=0,first='',sent=0;
function note(m){errs++;if(!first)first=String(m==null?'error':m).slice(0,160);}
window.addEventListener('error',function(e){if(e&&e.target&&e.target!==window)return;note(e&&(e.message||(e.error&&e.error.message)));},true);
window.addEventListener('unhandledrejection',function(e){var r=e&&e.reason;note(r&&r.message?r.message:r);});
function post(s){if(sent>=3)return;sent++;try{var m={status:s,errors:errs,error:first};m['${WORK_HEALTH_MESSAGE_KEY}']=1;P.postMessage(m,'*');}catch(_){}}
function canvasHasContent(c){var r=c.getBoundingClientRect();if(r.width<50||r.height<50||!c.width||!c.height)return false;
var ctx;try{ctx=c.getContext('2d');}catch(_){return true;}if(!ctx)return true;
try{var w=c.width,h=c.height;if(w*h>4000000)return true;var d=ctx.getImageData(0,0,w,h).data,seen={},n=0;
for(var y=0;y<h;y+=3)for(var x=0;x<w;x+=3){var i=(y*w+x)*4;var k=(d[i]>>4)+','+(d[i+1]>>4)+','+(d[i+2]>>4)+','+(d[i+3]>>6);if(!seen[k]){seen[k]=1;if(++n>=3)return true;}}}catch(_){return true;}
return false;}
function blank(){var b=document.body;if(!b)return true;
var cs=document.getElementsByTagName('canvas');for(var i=0;i<cs.length;i++)if(canvasHasContent(cs[i]))return false;
var els=b.getElementsByTagName('*'),shown=0;for(var j=0;j<els.length&&j<3000;j++){var t=els[j].tagName;if(t==='CANVAS'||t==='SCRIPT'||t==='STYLE')continue;var r=els[j].getBoundingClientRect();if(r.width>=8&&r.height>=8&&++shown>=6)return false;}
return (b.innerText||'').replace(/\\s+/g,'').length<20;}
var tries=0;
function check(){if(document.visibilityState==='hidden'||innerWidth<50||innerHeight<50){if(++tries<20)setTimeout(check,3000);return;}
var s='ok';try{s=errs?'error':blank()?'blank':'ok';}catch(_){}
post(s);var base=errs;setTimeout(function(){if(errs-base>=3)post('error');},15000);}
setTimeout(check,${WORK_HEALTH_CHECK_DELAY_MS});
})();</script>`;
