// Runs inside a framed page: videos that lie beside its file play there, and each gets a button that asks for the TV.
import { BRIDGE } from "./bridge.ts";

const MEDIA_URL = "/api/v1/plugins/reply-forms/http/media";

export type MediaScriptOptions = {
  /** The report whose files this plugin serves. Null for a page that finds the files beside it by itself. */
  report: string | null;
  /** The button's label, or null for a page nobody listens to. */
  cast: string | null;
  /** The corner of the video the button takes. */
  side?: "left" | "right";
  /** Comes back with every message of the page, to tell it from the one before it in the same frame. */
  id?: number;
};

export const mediaUrl = (report: string, src: string) =>
  `${MEDIA_URL}?file=${encodeURIComponent(report)}&src=${encodeURIComponent(src)}`;

const ICON =
  '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 8V6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-6M3 12a8 8 0 0 1 8 8M3 16a4 4 0 0 1 4 4M3 20h.01"/></svg>';

const STYLE = `
[data-bb-cast]{all:initial;visibility:inherit;pointer-events:inherit;position:absolute;z-index:3;box-sizing:border-box;display:grid;place-items:center;width:36px;height:36px;border-radius:50%;background:rgb(0 0 0/.55);-webkit-backdrop-filter:blur(14px);backdrop-filter:blur(14px);color:#fff;cursor:pointer;transform:translateX(-100%);opacity:0;transition:opacity 200ms ease,background 200ms ease;touch-action:manipulation}
[data-bb-cast][hidden]{display:none}
video:hover+[data-bb-cast],[data-bb-cast]:is(:hover,:focus-visible,[data-on]){opacity:1}
[data-bb-cast]:hover{background:rgb(0 0 0/.72)}
[data-bb-cast]:focus-visible{outline:2px solid #fff;outline-offset:-4px}
[data-bb-cast][data-on]{background:#0a84ff}
@media (hover:none){[data-bb-cast]{opacity:1;width:42px;height:42px}}
@media (prefers-reduced-motion:reduce){[data-bb-cast]{transition:none}}`;

// `ask` is the way around a refusal: bb behind a sign-in gives nothing to a sandboxed page, but its own page may read the file and hand it over.
const SCRIPT = `(function(o){
var all=[],waiting={},ready=false;
function local(v){return !!v&&!/^([a-z][a-z0-9+.-]*:|[\\/\\\\#])/i.test(v.trim());}
function url(s){return o.url===null?s:o.url+encodeURIComponent(s);}
function ask(s,use){if(!o.host)return;(waiting[s]=waiting[s]||[]).push(use);if(waiting[s].length===1)tell({type:"media",src:s});}
function poster(v){var p=v.getAttribute("poster");if(!local(p))return;if(o.url!==null)v.poster=url(p);var i=new Image();i.onerror=function(){ask(p,function(u){v.poster=u;});};i.src=url(p);}
function choose(v){var own=v.getAttribute("src");if(own!==null)return local(own)?own:null;
var s=[].map.call(v.querySelectorAll("source[src]"),function(e){return e.getAttribute("src");}).filter(local);
return s.filter(function(e){return /\\.(mp4|m4v)([?#]|$)/i.test(e);})[0]||s[0]||null;}
function place(e){var v=e.video,b=e.button;if(!b)return;b.hidden=!ready||!v.offsetWidth;if(b.hidden)return;b.style.left=b.style.top="0";
var r=v.getBoundingClientRect(),z=b.getBoundingClientRect(),k=r.width/v.offsetWidth||1;
b.style.left=(o.left?(r.left-z.left)/k+10:(r.right-z.right)/k-10)+"px";b.style.top=(r.top-z.top)/k+10+"px";}
function tell(m){m.source=o.source;m.page=o.id;parent.postMessage(m,"*");}
function want(e){var r=(e.button.hidden?e.video:e.button).getBoundingClientRect();
tell({type:"cast",src:e.src,time:e.video.currentTime||0,rect:{left:r.left,top:r.top,right:r.right,bottom:r.bottom}});}
function current(){var l=all.filter(function(e){return e.video.offsetWidth;});
return l.filter(function(e){return !e.video.paused;})[0]||l.filter(function(e){return e.video.currentTime>0;})[0]||l[0]||all[0];}
function add(v){poster(v);var src=choose(v);if(src===null)return;
var e={video:v,src:src,button:null},play=false,copied=false;all.push(e);
v.addEventListener("play",function(){play=true;});v.addEventListener("pause",function(){if(!v.error)play=false;});
function failed(){if(!v.error||copied)return;copied=true;var at=v.currentTime,go=play||v.autoplay;
ask(src,function(u){v.src=u;if(at)v.currentTime=at;if(go){var p=v.play();if(p)p.catch(function(){});}});}
v.addEventListener("error",failed);
if(o.url!==null||!v.hasAttribute("src"))v.src=url(src);else setTimeout(failed);
if(o.label===null)return;
var b=e.button=document.createElement("button");b.type="button";b.setAttribute("data-bb-cast","");b.setAttribute("aria-label",o.label);b.title=o.label;b.innerHTML=o.icon;
b.addEventListener("click",function(x){x.preventDefault();x.stopPropagation();want(e);});
v.insertAdjacentElement("afterend",b);
["pointerenter","touchstart","loadedmetadata"].forEach(function(n){v.addEventListener(n,function(){place(e);},{passive:true});});
if(window.ResizeObserver){var w=new ResizeObserver(function(){place(e);});w.observe(v);if(v.parentElement)w.observe(v.parentElement);}
place(e);}
window.addEventListener("message",function(m){if(m.source!==parent||!m.data||m.data.source!==o.source)return;var d=m.data;
if(d.type==="media"){var l=waiting[d.src]||[];delete waiting[d.src];if(d.blob){var u=URL.createObjectURL(d.blob);l.forEach(function(f){f(u);});}}
if(d.type==="hello"&&all.length)tell({type:"videos"});
if(d.type==="host"){ready=true;all.forEach(place);}
if(d.type==="pick"&&all.length)want(current());
if(d.type==="cast")all.forEach(function(e){var on=e.src===d.src,b=e.button;if(!b||on===b.hasAttribute("data-on"))return;
b.toggleAttribute("data-on",on);if(on)e.video.pause();else if(typeof d.time==="number")e.video.currentTime=d.time;});});
[].forEach.call(document.querySelectorAll("video"),add);
if(o.host)tell({type:all.length?"videos":"none"});
})`;

const MARK = "data-bb-videos";

export const hasVideo = (html: string) => /<video[\s>]/i.test(html);
export const hasMediaScript = (html: string) => html.includes(`<script ${MARK}>`);

/** The page with the script before `</body>`. A page without a video stays as it is. */
export function withMediaScript(html: string, { report, cast, side = "right", id }: MediaScriptOptions): string {
  if (!hasVideo(html) || hasMediaScript(html)) return html;
  const options = { url: report === null ? null : mediaUrl(report, ""), label: cast, icon: ICON, source: BRIDGE, host: cast !== null, left: side === "left", id };
  const added = `<style ${MARK}>${STYLE}</style><script ${MARK}>${SCRIPT}(${JSON.stringify(options).replace(/</g, "\\u003c")});</script>`;
  const at = html.toLowerCase().lastIndexOf("</body>");
  return at === -1 ? html + added : html.slice(0, at) + added + html.slice(at);
}

// With a base address a link to a place on the page would leave the page.
const ANCHORS = `document.addEventListener("click",function(e){var a=e.target.closest&&e.target.closest('a[href^="#"]');if(!a||e.defaultPrevented)return;e.preventDefault();location.hash=a.getAttribute("href");});`;

const OWN_BASE = /<base\s[^<>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+))/i;

/** Where the doctype ends, after the spaces and comments that may precede it. Without a doctype, the start. */
function doctypeEnd(html: string): number {
  let at = 0;
  for (;;) {
    while (at < html.length && /[\s\uFEFF]/.test(html[at]!)) at += 1;
    if (!html.startsWith("<!--", at)) break;
    const end = html.indexOf("-->", at + 4);
    if (end === -1) return 0;
    at = end + 3;
  }
  const end = /^<!doctype/i.test(html.slice(at, at + 9)) ? html.indexOf(">", at) : -1;
  return end + 1;
}

/** A sandboxed page has `navigator.serviceWorker`, but reading it throws and stops the page's script. Without it a page's own check works. */
export function withoutWorkers(html: string): string {
  const at = doctypeEnd(html);
  return `${html.slice(0, at)}<script>delete Navigator.prototype.serviceWorker</script>${html.slice(at)}`;
}

/** A page taken from its address into a frame without one: what it names by relative addresses is still found. */
export function withBase(html: string, address: string): string {
  const own = OWN_BASE.exec(html);
  let base = address;
  try {
    base = new URL(own?.[1] ?? own?.[2] ?? own?.[3] ?? "", address).href;
  } catch {
    // The page's own base is no address.
  }
  const at = doctypeEnd(html);
  return `${html.slice(0, at)}<base href="${base.replace(/&/g, "&amp;").replace(/"/g, "&quot;")}"><script>${ANCHORS}</script>${html.slice(at)}`;
}
