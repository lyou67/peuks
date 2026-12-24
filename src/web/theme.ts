/** Habillage de l'écran barber : CSS (clair / nuit) et petit JavaScript sans librairie. */
import { ICONS } from './icons.js';

/** Couleur du fond : reprise par la barre d'état de l'iPhone et par le manifest. */
export const BG = { light: '#F6F6F4', dark: '#0F0F0F' };

/**
 * Exécuté dans le <head>, avant l'affichage : évite le flash blanc. Choix mémorisé : « system » (suit
 * le téléphone, par défaut), « light » ou « dark ».
 */
export const THEME_BOOT = String.raw`(function(){
window.peuksTheme=function(m){
  var d=document.documentElement;if(m!=='light'&&m!=='dark')m='system';d.dataset.mode=m;
  d.dataset.theme=m!=='system'?m:window.matchMedia&&matchMedia('(prefers-color-scheme: light)').matches?'light':'dark';
  var c=document.querySelector('meta[name=theme-color]');if(c)c.content=d.dataset.theme==='light'?'${BG.light}':'${BG.dark}';
};
var m;try{m=localStorage.getItem('peuks_theme')}catch(e){}
window.peuksTheme(m)})()`;

export const CSS = String.raw`
:root,[data-theme=dark]{color-scheme:dark;--bg:${BG.dark};--surface:#181818;--elevated:#232323;--thumb:#383838;--off:#3A3A3A;--border:#2A2A2A;--text:#EDEDEC;--muted:#9B9B96;--primary:#EDEDEC;--on-primary:#111110;--accent:#4CC38A;--on-accent:#06210F;--accent-soft:#14281E;--warn:#EBB15C;--warn-soft:#2B2214;--danger:#F2786E;--on-danger:#2A0B08;--danger-soft:#2D1917;--bar:rgba(15,15,15,.85);--shadow:0 1px 3px rgba(0,0,0,.45)}
[data-theme=light]{color-scheme:light;--bg:${BG.light};--surface:#FFFFFF;--elevated:#ECECE8;--thumb:#FFFFFF;--off:#D6D6D1;--border:#E4E4E0;--text:#171716;--muted:#686863;--primary:#171716;--on-primary:#FFFFFF;--accent:#1B774A;--on-accent:#FFFFFF;--accent-soft:#E4F2EA;--warn:#8F5506;--warn-soft:#FBEFD9;--danger:#BC332A;--on-danger:#FFFFFF;--danger-soft:#FBE9E7;--bar:rgba(246,246,244,.85);--shadow:0 1px 3px rgba(0,0,0,.1)}
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
html{-webkit-text-size-adjust:100%;background:var(--bg)}
/* Écran connecté : on fait défiler, on ne zoome pas. « manipulation » pour les navigateurs qui ne lisent pas la 2e valeur. */
html[data-nozoom]{touch-action:manipulation;touch-action:pan-x pan-y}
/* iPhone, app installée avec l'ancienne barre d'état transparente : sans ça la barre du bas flotte sur les pages courtes. */
@media (display-mode:standalone){html{min-height:calc(100% + env(safe-area-inset-top))}}
body{margin:0;font:400 16px/1.45 Geist,-apple-system,BlinkMacSystemFont,system-ui,sans-serif;background:var(--bg);color:var(--text);-webkit-font-smoothing:antialiased}
button,input{font-family:inherit}
[hidden]{display:none!important}
.ic{width:20px;height:20px;flex:none;fill:none;stroke:currentColor;stroke-width:1.75;stroke-linecap:round;stroke-linejoin:round}
h1,h2,h3{letter-spacing:-.015em}
h2{font-size:16px;font-weight:600;margin:0 0 12px}p{margin:0 0 12px}
header.top{position:fixed;top:0;left:0;right:0;z-index:20;height:calc(60px + env(safe-area-inset-top));padding:env(safe-area-inset-top) 16px 0;display:flex;align-items:center;gap:10px;background:var(--bar);-webkit-backdrop-filter:saturate(180%) blur(20px);backdrop-filter:saturate(180%) blur(20px);border-bottom:1px solid var(--border)}
header.top h1{flex:1;min-width:0;margin:0;line-height:1.25}
header.top h1 .who{display:block;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-size:17px;font-weight:600}
header.top h1 .role{display:block;font-size:13px;font-weight:400;letter-spacing:0;color:var(--muted)}
header.top h1 .role::first-letter{text-transform:uppercase}header.top h1 .sep{display:none}
.themes{display:flex;flex:none;gap:2px;padding:3px;border-radius:11px;background:var(--elevated)}
.themes button{width:32px;height:30px;min-height:0;padding:0;border:0;border-radius:8px;background:transparent;color:var(--muted)}
.themes button[aria-pressed=true]{background:var(--thumb);color:var(--text);box-shadow:var(--shadow)}
.themes .ic{width:17px;height:17px}
nav.tabbar{position:fixed;left:0;right:0;bottom:0;z-index:20;display:flex;justify-content:center;padding:6px 18px max(6px,calc(env(safe-area-inset-bottom) - 18px));background:var(--bar);-webkit-backdrop-filter:saturate(180%) blur(20px);backdrop-filter:saturate(180%) blur(20px);border-top:1px solid var(--border)}
nav.tabbar a{display:flex;flex:1 1 auto;max-width:120px;min-width:0;min-height:44px;flex-direction:column;align-items:center;justify-content:center;gap:3px;color:var(--muted);text-decoration:none;font-size:13px;font-weight:500;text-align:center;white-space:nowrap}
nav.tabbar a i{display:flex}nav.tabbar a .ic{width:23px;height:23px}
nav.tabbar a.on{color:var(--text);font-weight:600}nav.tabbar a.on .ic{stroke-width:2.25}
body.tabs main{padding-bottom:calc(76px + env(safe-area-inset-bottom))}
body.tabs .toast{bottom:calc(56px + env(safe-area-inset-bottom))}
.hbtn{display:inline-flex;flex:none;align-items:center;justify-content:center;gap:2px;min-width:36px;height:36px;margin-left:-4px;padding:0 10px 0 6px;border-radius:11px;background:var(--elevated);color:var(--text);font-size:13.5px;font-weight:500;text-decoration:none}
.hbtn .ic{width:17px;height:17px}
main{max-width:560px;margin:0 auto;padding:calc(72px + env(safe-area-inset-top)) 16px calc(24px + env(safe-area-inset-bottom))}
.card{background:var(--surface);border:1px solid var(--border);border-radius:18px;padding:16px;margin:12px 0}
.row{display:flex;gap:12px;align-items:center;flex-wrap:wrap}.grow{flex:1;min-width:0}
.muted{color:var(--muted);font-size:14px}
button,.btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:46px;padding:10px 16px;font-size:15px;font-weight:550;border-radius:12px;border:1px solid transparent;background:var(--primary);color:var(--on-primary);text-decoration:none;text-align:center;cursor:pointer;touch-action:manipulation;transition:transform .08s,opacity .15s}
button:active,.btn:active{transform:scale(.98)}
button.light,.btn.light{background:var(--elevated);color:var(--text)}
button.accent{background:var(--accent-soft);color:var(--accent)}
button.green,.btn.green{background:var(--accent);color:var(--on-accent)}
button.red{background:var(--danger);color:var(--on-danger)}
button.outline-red{background:var(--danger-soft);color:var(--danger)}
button.amber{background:var(--warn-soft);color:var(--warn)}
button:disabled{opacity:.45}
.full,.full button{width:100%}form.inline{display:inline-flex}
.stack{display:flex;flex-direction:column;gap:12px}
input{font-size:16px;min-height:48px;width:100%;max-width:100%;padding:10px 14px;border:1px solid var(--border);border-radius:12px;background:var(--bg);color:var(--text);outline:none}
input:focus-visible{border-color:var(--text)}
button:focus-visible,a:focus-visible,summary:focus-visible,.sw input:focus-visible,.chips input:focus-visible+span{outline:2px solid var(--accent);outline-offset:2px}
input:disabled{opacity:.55}
input[type=time],input[type=date]{-webkit-appearance:none;appearance:none;display:block;min-width:0}
input::-webkit-date-and-time-value{text-align:left;min-height:1.4em}
label{display:block;font-size:13.5px;font-weight:500;color:var(--muted)}label>input{margin-top:6px;font-weight:400}
.tf{position:relative;flex:1;min-width:0}.tfw{display:block;position:relative}
.tf.empty .tfw::after{content:'--:--';position:absolute;left:15px;bottom:13px;color:var(--muted);font-size:16px;font-weight:400;pointer-events:none}
.sw{display:flex;align-items:center;gap:12px;min-height:44px;cursor:pointer;color:var(--text);font-size:15px;font-weight:400}
.sw input{-webkit-appearance:none;appearance:none;flex:none;width:48px;height:28px;min-height:0;margin:0;padding:0;border-radius:14px;background:var(--off);border:0;position:relative;cursor:pointer;transition:background .15s}
.sw input::after{content:'';position:absolute;top:3px;left:3px;width:22px;height:22px;border-radius:50%;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.25);transition:left .15s}
.sw input:checked{background:var(--accent)}.sw input:checked::after{left:23px}
.seg{position:sticky;top:calc(68px + env(safe-area-inset-top));z-index:15;display:flex;gap:2px;padding:3px;background:var(--elevated);border-radius:13px}
.seg button{flex:1 1 auto;min-width:0;min-height:36px;background:transparent;color:var(--muted);padding:6px 6px;font-size:13px;border-radius:10px}
.seg button.on{background:var(--thumb);color:var(--text);box-shadow:var(--shadow)}
.chips{display:flex;flex-wrap:wrap;gap:8px;margin:8px 0 14px}
.chip{min-width:56px;min-height:40px;padding:8px 14px;border-radius:999px;background:transparent;border-color:var(--border);color:var(--text);font-size:14px}
.chip.on{background:var(--primary);border-color:var(--primary);color:var(--on-primary)}
.chips label{position:relative}.chips input{position:absolute;opacity:0;inset:0;margin:0}
.chips label span{display:flex;align-items:center;justify-content:center;min-width:58px;min-height:40px;padding:8px 14px;border-radius:999px;border:1px solid var(--border);color:var(--text);font-size:14px;font-weight:550}
.chips input:checked+span{background:var(--primary);border-color:var(--primary);color:var(--on-primary)}
.badge{display:inline-flex;align-items:center;gap:6px;margin-top:6px;font-size:13px;font-weight:500;padding:3px 10px;border-radius:999px;background:var(--elevated);color:var(--muted);white-space:nowrap}
.badge.ok,.badge.warn,.badge.bad{padding-left:9px}
.badge.ok::before,.badge.warn::before,.badge.bad::before{content:'';width:6px;height:6px;border-radius:50%;background:currentColor}
.badge.ok{background:var(--accent-soft);color:var(--accent)}.badge.warn{background:var(--warn-soft);color:var(--warn)}.badge.bad{background:var(--danger-soft);color:var(--danger)}
.banner{border-radius:14px;padding:12px 14px;margin:12px 0;border:1px solid var(--border);background:var(--surface)}
.banner.err{border-color:transparent;background:var(--danger-soft);color:var(--danger)}
.banner.warn,.card.warn{border-color:color-mix(in srgb,var(--warn) 55%,transparent)}
.toast{position:fixed;left:50%;bottom:calc(20px + env(safe-area-inset-bottom));transform:translateX(-50%);z-index:40;display:flex;align-items:center;gap:6px;background:var(--primary);color:var(--on-primary);padding:10px 18px;border-radius:999px;font-weight:550;box-shadow:0 8px 24px rgba(0,0,0,.2);animation:bye .3s 2s forwards;white-space:nowrap}
.toast .ic{width:17px;height:17px}
@keyframes bye{to{opacity:0;visibility:hidden}}
.datebar{display:flex;align-items:center;gap:12px;margin:14px 0}.datebar .btn{width:40px;min-width:40px;min-height:40px;padding:0;border-radius:50%;background:var(--surface);border-color:var(--border)}
.datebar .mid{flex:1;text-align:center;min-width:0}.datebar .mid b{display:block;font-size:17px;font-weight:600;letter-spacing:-.015em}
.datebar .mid .badge{margin-top:2px;background:transparent;padding:0;font-weight:400}
.delay{display:flex;align-items:center;gap:10px;font-size:28px;font-weight:600;letter-spacing:-.025em}
.delay::before{content:'';width:10px;height:10px;border-radius:50%;background:var(--accent)}
.delay.late{color:var(--warn);font-size:34px}.delay.late::before{background:var(--warn)}
.delaybtns{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-top:14px}.delaybtns form,.delaybtns button{width:100%}
.delaybtns button{min-height:52px;padding:4px;font-size:16px;font-weight:600}
.delaybtns button.text{font-size:13px}
.item{border-top:1px solid var(--border);padding:12px 0}.item:first-of-type{border-top:0}
.rdv{display:flex;gap:14px}.rdv .when{flex:none;min-width:56px;font-size:17px;font-weight:600;font-variant-numeric:tabular-nums}
.rdv .when small{display:block;font-size:17px;color:var(--warn)}.rdv .when s{display:block;color:var(--muted);font-size:13px;font-weight:400}
.gap{display:flex;align-items:center;gap:12px;margin:14px 4px;color:var(--muted);font-size:13px}
.gap::before,.gap::after{content:'';flex:1;height:1px;background:var(--border)}
a.gap{min-height:32px;text-decoration:none}a.gap b{color:var(--text);font-size:17px;font-weight:500}
.late{color:var(--warn);font-weight:600}
.actions{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin:12px 0}.actions button,.actions .btn{min-height:48px;font-size:14px;padding:8px}
.times{display:flex;gap:12px;margin-bottom:12px}
details>summary{list-style:none;cursor:pointer;min-height:46px;display:flex;align-items:center;gap:8px}
details>summary::-webkit-details-marker{display:none}
details>summary::after{content:'';flex:none;width:7px;height:7px;margin:-3px 3px 0 auto;border-right:1.5px solid var(--muted);border-bottom:1.5px solid var(--muted);transform:rotate(45deg)}
details[open]>summary::after{margin-top:3px;transform:rotate(225deg)}
.svc{position:relative}.svc summary{padding-right:64px;font-weight:550}.svc>.sw{position:absolute;right:16px;top:17px}
.svc.off summary{color:var(--muted)}
.count{float:right;font-size:13px;font-weight:400}.count.warn{color:var(--warn)}.count.bad{color:var(--danger);font-weight:600}
.euro{display:flex;align-items:center;gap:8px;margin-top:6px}
.name{font-size:18px;font-weight:600;letter-spacing:-.015em}
h3{font-size:13px;font-weight:600;letter-spacing:0;margin:24px 4px 0;color:var(--muted)}
.pct{font-size:18px;font-weight:600;font-variant-numeric:tabular-nums}
.figures{display:grid;grid-template-columns:1fr auto;gap:10px 12px;margin:0}.figures dt{color:var(--muted);font-size:14.5px}.figures dd{margin:0;font-weight:600;text-align:right;font-variant-numeric:tabular-nums}
.what{margin:4px 0 8px}
.meter{height:6px;border-radius:3px;background:var(--elevated);overflow:hidden;margin:8px 0 12px}.meter i{display:block;height:100%;border-radius:3px;background:var(--accent)}
.week{position:relative;overflow:auto;max-height:calc(100dvh - 270px - env(safe-area-inset-top) - env(safe-area-inset-bottom));min-height:320px;border:1px solid var(--border);border-radius:16px;background:var(--surface);scroll-snap-type:x proximity;scroll-padding-left:46px;-webkit-overflow-scrolling:touch;margin-bottom:12px}
.wgrid{display:grid;grid-template-columns:46px repeat(7,minmax(105px,1fr));width:max-content;min-width:100%}
.wh{position:sticky;top:0;z-index:4;background:var(--surface);border-bottom:1px solid var(--border);border-left:1px solid var(--border);min-height:52px;display:flex;flex-direction:column;align-items:center;justify-content:center;color:var(--text);text-decoration:none;font-size:13px;font-weight:550;scroll-snap-align:start}
.wh.today{background:var(--primary);color:var(--on-primary)}
.wc{left:0;z-index:5;border-left:0}
.wt{position:sticky;left:0;z-index:3;background:var(--surface)}
.wt span{position:absolute;right:3px;font-size:13px;font-weight:500;color:var(--muted);font-variant-numeric:tabular-nums}
.wd{position:relative;border-left:1px solid var(--border);background:repeating-linear-gradient(45deg,var(--bg),var(--bg) 7px,var(--elevated) 7px,var(--elevated) 8px)}
.wd .open{position:absolute;left:0;right:0;background:repeating-linear-gradient(var(--border) 0 1px,transparent 1px 48px) var(--surface)}
.wd.today .open{background-color:color-mix(in srgb,var(--elevated) 55%,var(--surface))}
.ev{position:absolute;left:2px;right:2px;z-index:1;overflow:hidden;border-radius:7px;padding:1px 4px;font-size:13px;line-height:1.2;text-decoration:none;color:var(--text);border-left:3px solid var(--accent);background:color-mix(in srgb,var(--accent) 18%,var(--surface))}
.ev span{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ev.warn{border-color:var(--warn);background:color-mix(in srgb,var(--warn) 20%,var(--surface))}
.ev.block{border-color:var(--danger);background:repeating-linear-gradient(45deg,color-mix(in srgb,var(--danger) 22%,var(--surface)),color-mix(in srgb,var(--danger) 22%,var(--surface)) 6px,var(--surface) 6px,var(--surface) 9px)}
.now{position:absolute;left:0;right:0;height:2px;background:var(--danger);z-index:2;pointer-events:none}
`;

export const CLIENT_JS = String.raw`
(function(){
var $=function(s,r){return (r||document).querySelector(s)},$$=function(s,r){return Array.prototype.slice.call((r||document).querySelectorAll(s))};
var store={get:function(k){try{return localStorage.getItem(k)}catch(e){return null}},set:function(k,v){try{localStorage.setItem(k,v)}catch(e){}}};

function markTheme(){var modes=$$('#theme button');var m=document.documentElement.dataset.mode;modes.forEach(function(b){b.setAttribute('aria-pressed',b.dataset.mode===m)})}
function init(){
var modes=$$('#theme button');
markTheme();
modes.forEach(function(b){b.addEventListener('click',function(){store.set('peuks_theme',b.dataset.mode);window.peuksTheme(b.dataset.mode);markTheme()})});
function centerWeek(){
  var w=$('.week');if(!w)return;var h=$('.wh.today',w);
  if(h)w.scrollLeft=h.offsetLeft-46-(w.clientWidth-46-h.offsetWidth)/2;
  var n=$('.now',w);if(n)w.scrollTop=Math.max(0,n.offsetTop-w.clientHeight/2);
}
/* Semaine : toucher une place libre ouvre « Nouveau RDV » à cette heure (arrondie au quart d'heure) */
$$('.wd[data-add]').forEach(function(col){col.addEventListener('click',function(e){
  if(e.target.closest('.ev'))return;
  var m=Number(col.dataset.min)+(e.clientY-col.getBoundingClientRect().top)/Number(col.dataset.px);
  m=Math.max(0,Math.min(1425,Math.floor(m/15)*15));
  location.href=col.dataset.add+'&heure='+('0'+Math.floor(m/60)).slice(-2)+':'+('0'+m%60).slice(-2);
})});
/* Onglets mémorisés */
$$('[data-tabs]').forEach(function(bar){
  var key='peuks_tab_'+bar.dataset.tabs,btns=$$('[data-tab]',bar);
  function show(name){
    if(!btns.some(function(b){return b.dataset.tab===name}))name=btns[0].dataset.tab;
    btns.forEach(function(b){var on=b.dataset.tab===name;b.classList.toggle('on',on);b.setAttribute('aria-selected',on)});
    $$('[data-panel]').forEach(function(p){p.hidden=p.dataset.panel!==name});
    store.set(key,name);
    if(name==='semaine')centerWeek();
  }
  btns.forEach(function(b){b.addEventListener('click',function(){show(b.dataset.tab);window.scrollTo(0,0)})});
  show(bar.dataset.force||store.get(key));
});
$$('[data-goto]').forEach(function(a){a.addEventListener('click',function(){store.set('peuks_tab_planning',a.dataset.goto)})});

/* Aide d'installation : iPhone ou iPad, pas encore sur l'écran d'accueil, pas déjà fermée */
var hint=$('#installer');
if(hint){
  var ios=/iPhone|iPad|iPod/.test(navigator.userAgent)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
  var installed=navigator.standalone===true||!!(window.matchMedia&&matchMedia('(display-mode: standalone)').matches);
  if(ios&&!installed&&!store.get('peuks_install_vu'))hint.hidden=false;
  $('button',hint).addEventListener('click',function(){store.set('peuks_install_vu','1');hint.hidden=true});
}

/* Accordéons Bloquer / Imprévu */
$$('[data-open]').forEach(function(b){b.addEventListener('click',function(){
  var p=document.getElementById(b.dataset.open),open=p.hidden;
  $$('[data-open]').forEach(function(o){document.getElementById(o.dataset.open).hidden=true;o.setAttribute('aria-expanded','false')});
  p.hidden=!open;b.setAttribute('aria-expanded',open);
  if(open)p.scrollIntoView({behavior:'smooth',block:'nearest'});
})});
$$('.tf input').forEach(function(i){function f(){i.closest('.tf').classList.toggle('empty',!i.value)}i.addEventListener('input',f);i.addEventListener('change',f);f()});
$$('[name=journee]').forEach(function(c){c.addEventListener('change',function(){var t=$('.times',c.form);if(t)t.hidden=c.checked})});

/* Horaires : sélecteurs qui réécrivent le champ texte attendu par le serveur ("10h-13h, 14h-19h", vide = fermé) */
function toTime(s){var m=/^(\d{1,2})h(\d{2})?$/.exec(s)||/^(\d{1,2}):(\d{2})$/.exec(s);if(!m||+m[1]>23||+(m[2]||0)>59)return null;return ('0'+m[1]).slice(-2)+':'+(m[2]||'00')}
function toText(v){if(!v)return '';var p=v.split(':');return Number(p[0])+'h'+(p[1]==='00'?'':p[1])}
function parse(v){v=v.trim();if(!v)return [];var out=v.split(/\s*,\s*/).map(function(x){var p=x.split('-');if(p.length!==2)return null;var a=toTime(p[0].trim()),b=toTime(p[1].trim());return a&&b?[a,b]:null});return out.indexOf(null)<0?out:null}
var mins=function(t){return Number(t.slice(0,2))*60+Number(t.slice(3))},clock=function(m){return ('0'+Math.floor(m/60)).slice(-2)+':'+('0'+m%60).slice(-2)};
var days=$$('.day').map(function(card){
  var input=$('input[type=text]',card),ui=$('.ui',card),sw=$('.open-sw',card),state=$('.state',card),box=$('.ranges',card),pause=$('.pause',card),ro=input.disabled,kept='';
  function read(){return $$('.times',box).map(function(l){var t=$$('input',l);return toText(t[0].value)+'-'+toText(t[1].value)}).join(', ')}
  function write(){input.value=read()}
  function load(){
    var r=parse(input.value);if(r===null)return;
    input.hidden=true;ui.hidden=false;sw.checked=r.length>0;state.textContent=r.length?'Ouvert':'Fermé';
    box.textContent='';r.forEach(function(x,i){box.appendChild(line(x[0],x[1],i))});
    box.hidden=!r.length;pause.hidden=ro||!r.length||r.length>=6;
  }
  function line(a,b,i){
    var el=document.createElement('div');el.className='times';
    [[i?'Reprise':'Ouverture',a],[i?'Fin':'Fermeture',b]].forEach(function(f){
      var l=document.createElement('label');l.className='grow';l.textContent=f[0];
      var t=document.createElement('input');t.type='time';t.step=300;t.value=f[1];t.disabled=ro;
      t.addEventListener('change',write);l.appendChild(t);el.appendChild(l);
    });
    if(i&&!ro){var x=document.createElement('button');x.type='button';x.className='light';x.innerHTML='${ICONS.close}';x.setAttribute('aria-label','Retirer la pause');x.style.alignSelf='flex-end';
      x.addEventListener('click',function(){var prev=$$('input',$$('.times',box)[i-1]),cur=$$('input',el);prev[1].value=cur[1].value;el.remove();write();load()});el.appendChild(x)}
    return el;
  }
  sw.addEventListener('change',function(){if(sw.checked){input.value=kept||'10h-19h'}else{kept=read();input.value=''}load()});
  pause.addEventListener('click',function(){
    var lines=$$('.times',box),last=$$('input',lines[lines.length-1]),end=last[1].value||'19:00';
    var a=mins(last[0].value||'10:00'),b=mins(end),cut=a<780&&b>840?780:Math.floor((a+b)/120)*60;
    last[1].value=clock(cut);write();input.value+=', '+toText(clock(cut+60))+'-'+toText(end);load();
  });
  load();return {card:card,input:input,load:load};
});
var first=days.filter(function(d){return d.input.value.trim()})[0];
if(first&&!first.input.disabled){var i=days.indexOf(first);if(i<5){
  var cp=document.createElement('button');cp.type='button';cp.className='light full';
  var names=['Lun','Mar','Mer','Jeu','Ven','Sam'];cp.textContent='Copier sur '+names[i+1]+(i<4?'–Sam':'');
  cp.addEventListener('click',function(){days.slice(i+1,6).forEach(function(d){d.input.value=first.input.value;d.load()});cp.textContent='Copié (pense à enregistrer)'});
  first.card.appendChild(cp)}}

/* Prestations */
$$('.svcform').forEach(function(f){
  var n=f.elements.nom,c=$('.count',f),dur=f.elements.duree,chips=$$('[data-min]',f);
  function count(){var l=Array.from(n.value).length;c.textContent=l+'/24';c.className='count'+(l>=24?' bad':l>=20?' warn':'')}
  function mark(){chips.forEach(function(b){b.classList.toggle('on',b.dataset.min===dur.value)})}
  n.addEventListener('input',count);dur.addEventListener('input',mark);count();mark();
  chips.forEach(function(b){b.addEventListener('click',function(){dur.value=b.dataset.min;mark()})});
});
$$('.svc>.sw input').forEach(function(c){c.addEventListener('change',function(){var f=c.form;if(f.checkValidity())f.requestSubmit();else{c.checked=!c.checked;c.closest('.svc').querySelector('details').open=true;f.reportValidity()}})});

/* Aperçu du premier créneau */
var bf=$('#booking');
if(bf){var preview=function(){
  var data=new FormData(bf),s=Number(data.get('ecart')),d=Number(data.get('delai'));if(!s)return;
  var m=Math.ceil((840+d)/s)*s,n=Math.floor(m/1440);m%=1440;
  var when=n===0?'à ':n===1?'demain à ':'dans '+n+' jours à ';
  $('#preview').textContent='Un client qui écrit à 14h00 verra le premier créneau '+when+Math.floor(m/60)+'h'+('0'+m%60).slice(-2)+'.';
};bf.addEventListener('change',preview);preview()}

/* Moyens de paiement */
var pay=$('#paiement');
if(pay){var payBtns=$$('[data-pay]');
  var list=function(){return pay.value.split(',').map(function(x){return x.trim()}).filter(Boolean)};
  var same=function(v){return function(x){return x.toLowerCase()===v.toLowerCase()}};
  var markPay=function(){payBtns.forEach(function(b){b.classList.toggle('on',list().some(same(b.dataset.pay)))})};
  payBtns.forEach(function(b){b.addEventListener('click',function(){var v=b.dataset.pay;
    var next=list().some(same(v))?list().filter(function(x){return !same(v)(x)}):list().concat(v);
    pay.value=next.join(', ').slice(0,120);markPay()})});
  pay.addEventListener('input',markPay);markPay()}
}
init();
/* iPhone : Safari ignore « user-scalable=no » pour le pincement, on refuse le geste lui-même. */
if(document.documentElement.hasAttribute('data-nozoom'))['gesturestart','gesturechange'].forEach(function(n){
  document.addEventListener(n,function(e){e.preventDefault()},{passive:false});
});

var scheme=window.matchMedia&&matchMedia('(prefers-color-scheme: light)');
if(scheme&&scheme.addEventListener)scheme.addEventListener('change',function(){if(document.documentElement.dataset.mode==='system')window.peuksTheme('system')});
document.addEventListener('submit',function(e){var m=e.target.dataset.confirm;if(m&&!window.confirm(m))e.preventDefault()});
if(/[?&]ok=/.test(location.search)&&history.replaceState){var u=new URL(location.href);u.searchParams.delete('ok');history.replaceState(null,'',u)}

/* Onglets du bas : préchargés, affichés au toucher, puis rafraîchis. Gardés en mémoire seulement,
   jamais écrits sur le téléphone. */
if(window.fetch&&window.DOMParser&&history.pushState&&$('nav.tabbar')){
  var pages={},turn=0,used=0;
  var load=function(url){
    var e={at:Date.now()};
    e.html=fetch(url,{credentials:'same-origin'}).then(function(r){if(!r.ok||r.redirected)throw new Error();return r.text()});
    e.html.then(function(t){e.text=t},function(){if(pages[url]===e)delete pages[url]});
    return pages[url]=e;
  };
  var preload=function(){
    var urls=$$('nav.tabbar a').map(function(a){return a.pathname});
    var next=function(){var u=urls.shift();if(u&&!document.hidden)load(u).html.then(next,next)};
    next();
  };
  var swap=function(text){
    var d=new DOMParser().parseFromString(text,'text/html');
    ['header.top','main','nav.tabbar'].forEach(function(s){var a=$(s),b=d.querySelector(s);if(a&&b)a.replaceWith(b)});
    document.title=d.title;document.body.className=d.body.className;init();
  };
  var goTo=function(url){
    var n=++turn,path=url.split('?')[0],old=pages[url],shown=null;
    $$('nav.tabbar a').forEach(function(a){a.classList.toggle('on',a.pathname===path)});
    if(old&&old.text&&Date.now()-old.at<120000){swap(shown=old.text);window.scrollTo(0,0)}
    var seen=used;
    (old&&!old.text?old:load(url)).html.then(function(t){
      // Déjà passé à autre chose, ou en train de toucher la page : on ne la change pas sous ses doigts.
      if(n!==turn||t===shown||(shown!==null&&used!==seen))return;
      swap(t);if(shown===null)window.scrollTo(0,0);
    },function(){if(n===turn)location.href=url});
  };
  document.addEventListener('click',function(e){
    var a=e.target.closest&&e.target.closest('nav.tabbar a');
    if(!a){if(e.target.closest&&e.target.closest('main'))used++;return}
    if(e.metaKey||e.ctrlKey||e.shiftKey||e.button)return;
    e.preventDefault();history.pushState(null,'',a.pathname);goTo(a.pathname);
  });
  document.addEventListener('input',function(){used++});
  window.addEventListener('popstate',function(){goTo(location.pathname+location.search)});
  // Au retour dans l'app après une pause, on repart de pages fraîches.
  document.addEventListener('visibilitychange',function(){if(!document.hidden){pages={};preload()}});
  setTimeout(preload,200);
}
})();
`;
