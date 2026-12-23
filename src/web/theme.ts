/** Habillage de l'écran barber : CSS (thème clair / sombre) et petit JavaScript sans librairie. */

/** Exécuté dans le <head>, avant l'affichage : évite le flash blanc. */
export const THEME_BOOT = String.raw`(function(){var t;try{t=localStorage.getItem('peuks_theme')}catch(e){}
if(t!=='dark'&&t!=='light')t=window.matchMedia&&matchMedia('(prefers-color-scheme: light)').matches?'light':'dark';
document.documentElement.dataset.theme=t})()`;

export const CSS = String.raw`
:root,[data-theme=dark]{color-scheme:dark;--bg-page:#0B0F14;--bg-surface:#141A22;--bg-elevated:#1C2430;--bg-header:#0B0F14;--border:#26303D;--text-primary:#F8FAFC;--text-secondary:#94A3B8;--brand-primary:#1E5B35;--brand-accent:#22C55E;--warning:#F59E0B;--danger:#EF4444}
[data-theme=light]{color-scheme:light;--bg-page:#F8FAFC;--bg-surface:#FFFFFF;--bg-elevated:#F1F5F9;--bg-header:#0F172A;--border:#CBD5E1;--text-primary:#0F172A;--text-secondary:#475569;--brand-primary:#1E5B35;--brand-accent:#15803D;--warning:#D97706;--danger:#DC2626}
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
html{-webkit-text-size-adjust:100%}
body{margin:0;font:16px/1.4 system-ui,-apple-system,sans-serif;background:var(--bg-page);color:var(--text-primary)}
[hidden]{display:none!important}
h1,h2,.ub{font-family:Unbounded,system-ui,sans-serif}
h2{font-size:14px;margin:0 0 12px}p{margin:0 0 12px}
header.top{position:fixed;top:0;left:0;right:0;z-index:20;height:calc(56px + env(safe-area-inset-top));padding:env(safe-area-inset-top) 8px 0;display:flex;align-items:center;gap:8px;background:var(--bg-header);color:#F8FAFC;border-bottom:1px solid #26303D}
header.top h1{display:flex;justify-content:center;flex:1;min-width:0;margin:0;font-size:12px;white-space:pre}
header.top h1 .who{min-width:0;overflow:hidden;text-overflow:ellipsis}header.top h1 .role{flex:none}
nav.tabbar{position:fixed;left:0;right:0;bottom:0;z-index:20;display:flex;justify-content:center;padding:0 4px env(safe-area-inset-bottom);background:var(--bg-header);border-top:1px solid #26303D}
nav.tabbar a{display:flex;flex:1;max-width:140px;min-width:0;min-height:56px;flex-direction:column;align-items:center;justify-content:center;gap:2px;color:#94A3B8;text-decoration:none;font-size:11px;font-weight:600;text-align:center;white-space:nowrap}
nav.tabbar a i{font-style:normal;font-size:18px;line-height:1.2;filter:grayscale(1)}
nav.tabbar a.on{color:#22C55E}nav.tabbar a.on i{filter:none}
body.tabs main{padding-bottom:calc(80px + env(safe-area-inset-bottom))}
body.tabs .toast{bottom:calc(72px + env(safe-area-inset-bottom))}
.hbtn{display:inline-flex;flex:none;align-items:center;justify-content:center;gap:4px;min-width:48px;min-height:48px;padding:0 10px;border-radius:14px;border:1px solid #334155;background:#1C2430;color:#F8FAFC;font:600 13px system-ui,-apple-system,sans-serif;text-decoration:none;cursor:pointer}
main{max-width:560px;margin:0 auto;padding:calc(68px + env(safe-area-inset-top)) 12px calc(24px + env(safe-area-inset-bottom))}
.card{background:var(--bg-surface);border:1px solid var(--border);border-radius:16px;padding:14px;margin:12px 0}
.row{display:flex;gap:12px;align-items:center;flex-wrap:wrap}.grow{flex:1;min-width:0}
.muted{color:var(--text-secondary);font-size:14px}
button,.btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:48px;padding:10px 16px;font:600 16px system-ui,-apple-system,sans-serif;border-radius:14px;border:1px solid var(--brand-primary);background:var(--brand-primary);color:#fff;text-decoration:none;text-align:center;cursor:pointer;touch-action:manipulation}
button.light,.btn.light{background:var(--bg-elevated);border-color:var(--border);color:var(--text-primary)}
button.accent{background:var(--bg-elevated);border-color:var(--brand-accent);color:var(--brand-accent)}
button.green,.btn.green{background:var(--brand-primary);border-color:var(--brand-accent);color:#fff}
button.red{background:var(--danger);border-color:var(--danger);color:#fff}
button.outline-red{background:transparent;border-color:var(--danger);color:var(--danger)}
button.amber{background:var(--warning);border-color:var(--warning);color:#111827}
button:disabled{opacity:.5}
.full,.full button{width:100%}form.inline{display:inline-flex}
.stack{display:flex;flex-direction:column;gap:12px}
input{font:16px system-ui,-apple-system,sans-serif;min-height:52px;width:100%;max-width:100%;padding:10px 12px;border:1px solid var(--border);border-radius:12px;background:var(--bg-elevated);color:var(--text-primary)}
input:disabled{opacity:.6}
input[type=time]{-webkit-appearance:none;appearance:none;display:block;min-width:0}
input::-webkit-date-and-time-value{text-align:left;min-height:1.4em}
label{display:block;font-size:14px;color:var(--text-secondary)}label>input{margin-top:6px}
.tf{position:relative;flex:1;min-width:0}.tfw{display:block;position:relative}
.tf.empty .tfw::after{content:'--:--';position:absolute;left:13px;bottom:15px;color:var(--text-secondary);pointer-events:none}
.sw{display:flex;align-items:center;gap:12px;min-height:48px;cursor:pointer;color:var(--text-primary);font-size:15px}
.sw input{-webkit-appearance:none;appearance:none;flex:none;width:52px;height:32px;min-height:0;margin:0;padding:0;border-radius:16px;background:var(--border);border:0;position:relative;cursor:pointer}
.sw input::after{content:'';position:absolute;top:3px;left:3px;width:26px;height:26px;border-radius:50%;background:#fff;transition:left .15s}
.sw input:checked{background:var(--brand-accent)}.sw input:checked::after{left:23px}
.seg{position:sticky;top:calc(56px + env(safe-area-inset-top));z-index:15;display:flex;gap:4px;padding:4px;background:var(--bg-elevated);border:1px solid var(--border);border-radius:16px}
.seg button{flex:1;background:transparent;border-color:transparent;color:var(--text-secondary);padding:8px 4px;font-size:15px}
.seg button.on{background:var(--brand-primary);color:#fff}
.chips{display:flex;flex-wrap:wrap;gap:12px;margin:8px 0 12px}
.chip{min-width:56px;border-radius:24px;background:var(--bg-elevated);border-color:var(--border);color:var(--text-primary);font-size:15px}
.chip.on{background:var(--brand-primary);border-color:var(--brand-accent);color:#fff}
.chips label{position:relative}.chips input{position:absolute;opacity:0;inset:0;margin:0}
.chips label span{display:flex;align-items:center;justify-content:center;min-width:64px;min-height:48px;padding:8px 14px;border-radius:24px;border:1px solid var(--border);background:var(--bg-elevated);color:var(--text-primary);font-size:15px;font-weight:600}
.chips input:checked+span{background:var(--brand-primary);border-color:var(--brand-accent);color:#fff}
.badge{display:inline-block;font-size:12px;font-weight:600;padding:3px 8px;border-radius:999px;background:var(--bg-elevated);border:1px solid var(--border);color:var(--text-secondary);white-space:nowrap}
.badge.ok{border-color:var(--brand-accent);color:var(--brand-accent)}.badge.warn{border-color:var(--warning);color:var(--warning)}.badge.bad{border-color:var(--danger);color:var(--danger)}
.banner{border-radius:14px;padding:12px;margin:12px 0;border:1px solid var(--border);background:var(--bg-surface)}
.banner.err{border-color:var(--danger);box-shadow:inset 4px 0 var(--danger)}
.banner.warn,.card.warn{border-color:var(--warning);box-shadow:inset 4px 0 var(--warning)}
.toast{position:fixed;left:50%;bottom:calc(20px + env(safe-area-inset-bottom));transform:translateX(-50%);z-index:40;background:var(--brand-primary);color:#fff;padding:10px 18px;border-radius:999px;font-weight:600;box-shadow:0 6px 20px #0006;animation:bye .3s 2s forwards;white-space:nowrap}
@keyframes bye{to{opacity:0;visibility:hidden}}
.datebar{display:flex;align-items:center;gap:12px;margin:12px 0}.datebar .btn{min-width:48px;padding:0}
.datebar .mid{flex:1;text-align:center;min-width:0}.datebar .mid b{display:block;font-size:13px}
.delay{display:inline-block;font-size:22px;font-weight:700;padding:10px 18px;border-radius:14px;border:2px solid var(--brand-accent);color:var(--brand-accent)}
.delay.late{font-size:30px;border-color:var(--warning);background:var(--warning);color:#111827}
.delaybtns{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin-top:12px}.delaybtns form,.delaybtns button{width:100%}
.delaybtns button{min-height:60px;padding:4px;font:700 15px Unbounded,system-ui,sans-serif}
.delaybtns button.text{font-size:10px}
.item{border-top:1px solid var(--border);padding:12px 0}.item:first-of-type{border-top:0}
.rdv{display:flex;gap:14px}.rdv .when{flex:none;min-width:80px;font:700 17px Unbounded,system-ui,sans-serif}
.rdv .when small{display:block;font-size:17px;color:var(--warning)}.rdv .when s{display:block;color:var(--text-secondary);font-size:13px}
.gap{border:1px dashed var(--border);border-radius:14px;padding:8px 14px;margin:12px 0;color:var(--text-secondary);font-size:13px;text-align:center}
.late{color:var(--warning);font-weight:700}
.actions{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin:12px 0}.actions button{min-height:60px;font-size:14px;padding:8px}
.times{display:flex;gap:12px;margin-bottom:12px}
details>summary{list-style:none;cursor:pointer;min-height:48px;display:flex;align-items:center;gap:8px}
details>summary::-webkit-details-marker{display:none}
details>summary::after{content:'▾';margin-left:auto;color:var(--text-secondary)}details[open]>summary::after{content:'▴'}
.svc{position:relative}.svc summary{padding-right:64px;font-weight:600}.svc>.sw{position:absolute;right:14px;top:14px}
.svc.off summary{color:var(--text-secondary)}
.count{float:right;font-size:13px}.count.warn{color:var(--warning)}.count.bad{color:var(--danger);font-weight:700}
.euro{display:flex;align-items:center;gap:8px;margin-top:6px}
.name{font:700 18px Unbounded,system-ui,sans-serif}
h3{font:700 13px Unbounded,system-ui,sans-serif;margin:20px 0 0;color:var(--text-secondary)}
.pct{font:700 18px Unbounded,system-ui,sans-serif}
.figures{display:grid;grid-template-columns:1fr auto;gap:8px 12px;margin:0}.figures dt{color:var(--text-secondary);font-size:15px}.figures dd{margin:0;font-weight:700;text-align:right}
.what{margin:4px 0 8px}
.meter{height:8px;border-radius:4px;background:var(--bg-elevated);overflow:hidden;margin:6px 0 10px}.meter i{display:block;height:100%;background:var(--brand-accent)}
.week{position:relative;overflow:auto;max-height:calc(100dvh - 270px - env(safe-area-inset-top) - env(safe-area-inset-bottom));min-height:320px;border:1px solid var(--border);border-radius:14px;background:var(--bg-surface);scroll-snap-type:x proximity;scroll-padding-left:46px;-webkit-overflow-scrolling:touch;margin-bottom:12px}
.wgrid{display:grid;grid-template-columns:46px repeat(7,minmax(105px,1fr));width:max-content;min-width:100%}
.wh{position:sticky;top:0;z-index:4;background:var(--bg-surface);border-bottom:1px solid var(--border);border-left:1px solid var(--border);min-height:52px;display:flex;flex-direction:column;align-items:center;justify-content:center;color:var(--text-primary);text-decoration:none;font-size:13px;font-weight:600;scroll-snap-align:start}
.wh.today{background:var(--brand-primary);color:#fff}
.wc{left:0;z-index:5;border-left:0}
.wt{position:sticky;left:0;z-index:3;background:var(--bg-surface)}
.wt span{position:absolute;right:4px;font:600 9px Unbounded,system-ui,sans-serif;color:var(--text-secondary)}
.wd{position:relative;border-left:1px solid var(--border);background:repeating-linear-gradient(45deg,var(--bg-page),var(--bg-page) 6px,var(--bg-elevated) 6px,var(--bg-elevated) 8px)}
.wd .open{position:absolute;left:0;right:0;background:repeating-linear-gradient(var(--border) 0 1px,transparent 1px 48px) var(--bg-surface)}
.wd.today .open{background-color:var(--bg-elevated)}
.ev{position:absolute;left:2px;right:2px;z-index:1;overflow:hidden;border-radius:8px;padding:2px 5px;font-size:11px;line-height:1.25;text-decoration:none;color:var(--text-primary);border-left:4px solid var(--brand-accent);background:color-mix(in srgb,var(--brand-accent) 22%,var(--bg-surface))}
.ev span{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ev.warn{border-color:var(--warning);background:color-mix(in srgb,var(--warning) 25%,var(--bg-surface))}
.ev.block{border-color:var(--danger);background:repeating-linear-gradient(45deg,color-mix(in srgb,var(--danger) 25%,var(--bg-surface)),color-mix(in srgb,var(--danger) 25%,var(--bg-surface)) 6px,var(--bg-surface) 6px,var(--bg-surface) 9px)}
.now{position:absolute;left:0;right:0;height:2px;background:var(--danger);z-index:2;pointer-events:none}
`;

export const CLIENT_JS = String.raw`
(function(){
var $=function(s,r){return (r||document).querySelector(s)},$$=function(s,r){return Array.prototype.slice.call((r||document).querySelectorAll(s))};
var store={get:function(k){try{return localStorage.getItem(k)}catch(e){return null}},set:function(k,v){try{localStorage.setItem(k,v)}catch(e){}}};

var tb=$('#theme');
function themeIcon(){tb.textContent=document.documentElement.dataset.theme==='dark'?'☀️':'🌙'}
themeIcon();
tb.addEventListener('click',function(){var t=document.documentElement.dataset.theme==='dark'?'light':'dark';document.documentElement.dataset.theme=t;store.set('peuks_theme',t);themeIcon()});

function centerWeek(){
  var w=$('.week');if(!w)return;var h=$('.wh.today',w);
  if(h)w.scrollLeft=h.offsetLeft-46-(w.clientWidth-46-h.offsetWidth)/2;
  var n=$('.now',w);if(n)w.scrollTop=Math.max(0,n.offsetTop-w.clientHeight/2);
}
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

document.addEventListener('submit',function(e){var m=e.target.dataset.confirm;if(m&&!window.confirm(m))e.preventDefault()});

if(/[?&]ok=/.test(location.search)&&history.replaceState){var u=new URL(location.href);u.searchParams.delete('ok');history.replaceState(null,'',u)}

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
    if(i&&!ro){var x=document.createElement('button');x.type='button';x.className='light';x.textContent='✕';x.setAttribute('aria-label','Retirer la pause');x.style.alignSelf='flex-end';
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
  cp.addEventListener('click',function(){days.slice(i+1,6).forEach(function(d){d.input.value=first.input.value;d.load()});cp.textContent='Copié ✓ (pense à enregistrer)'});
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
})();
`;
