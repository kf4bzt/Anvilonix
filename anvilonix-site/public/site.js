// Anvilonix site — behaviour for the overview page.
// Loaded from <head>: adding the `js` class before first paint keeps revealed
// sections from flashing; everything else waits for the DOM.
document.documentElement.classList.add('js');

(function () {
  'use strict';

  function init() {
    /* ─── mobile nav ─── */
    var burger=document.getElementById('burger');
    var navlinks=document.getElementById('navlinks');
    function closeNav(returnFocus){
      navlinks.classList.remove('open');
      burger.setAttribute('aria-expanded','false');
      if(returnFocus)burger.focus();
    }
    burger.addEventListener('click',function(){
      var open=navlinks.classList.toggle('open');
      burger.setAttribute('aria-expanded',String(open));
      if(open){var first=navlinks.querySelector('a');if(first)first.focus();}
    });
    navlinks.addEventListener('click',function(e){if(e.target.closest('a'))closeNav(false);});
    window.addEventListener('keydown',function(e){
      if(e.key==='Escape'&&navlinks.classList.contains('open'))closeNav(true);
    });

    /* ─── scroll-spy for active link ─── */
    var sections=['what','suite','homelab','why','compare','faq'].map(function(id){return document.getElementById(id);}).filter(Boolean);
    var linkFor={};
    Array.prototype.forEach.call(navlinks.querySelectorAll('a[href^="#"]'),function(a){linkFor[a.getAttribute('href').slice(1)]=a;});
    if('IntersectionObserver' in window){
      var spy=new IntersectionObserver(function(entries){
        entries.forEach(function(en){
          if(en.isIntersecting){
            Object.keys(linkFor).forEach(function(k){
              linkFor[k].classList.remove('active');
              linkFor[k].removeAttribute('aria-current');
            });
            if(linkFor[en.target.id]){
              linkFor[en.target.id].classList.add('active');
              linkFor[en.target.id].setAttribute('aria-current','true');
            }
          }
        });
      },{rootMargin:'-45% 0px -50% 0px',threshold:0});
      sections.forEach(function(s){spy.observe(s);});

      /* ─── reveal on scroll ─── */
      var rev=new IntersectionObserver(function(entries){
        entries.forEach(function(en){
          if(en.isIntersecting){en.target.classList.add('in');rev.unobserve(en.target);}
        });
      },{rootMargin:'0px 0px -8% 0px',threshold:0.08});
      document.querySelectorAll('.reveal').forEach(function(el){rev.observe(el);});
    }else{
      document.querySelectorAll('.reveal').forEach(function(el){el.classList.add('in');});
    }

    /* ─── animated stat counters ─── */
    var reduceMotion=window.matchMedia&&window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    var statsBox=document.getElementById('stats');
    var countersStarted=false;
    function runCounters(){
      if(countersStarted)return;
      countersStarted=true;
      statsBox.querySelectorAll('[data-count]').forEach(function(el){
        var target=parseInt(el.getAttribute('data-count'),10)||0;
        var suffix=el.getAttribute('data-suffix')||'';
        if(target===0||reduceMotion){el.textContent=target+suffix;return;}
        var start=null,dur=1100;
        function step(ts){
          if(!start)start=ts;
          var p=Math.min((ts-start)/dur,1);
          var eased=1-Math.pow(1-p,3);
          el.textContent=Math.round(eased*target)+suffix;
          if(p<1)requestAnimationFrame(step);
        }
        requestAnimationFrame(step);
      });
    }
    if('IntersectionObserver' in window){
      var so=new IntersectionObserver(function(entries){
        entries.forEach(function(en){if(en.isIntersecting){runCounters();so.disconnect();}});
      },{threshold:0.3});
      so.observe(statsBox);
    }else{runCounters();}

    /* ─── safety net ───
       If IntersectionObserver is unavailable or misbehaves, make sure anything
       actually on screen becomes visible and the counters still run. This never
       over-reveals: it only touches elements currently inside the viewport. */
    function revealVisible(){
      var vh=window.innerHeight||document.documentElement.clientHeight;
      document.querySelectorAll('.reveal:not(.in)').forEach(function(el){
        var r=el.getBoundingClientRect();
        if(r.bottom>0&&r.top<vh*0.92)el.classList.add('in');
      });
    }
    window.addEventListener('load',function(){
      setTimeout(function(){runCounters();revealVisible();},250);
    });
    window.addEventListener('scroll',revealVisible,{passive:true});
    window.addEventListener('resize',revealVisible,{passive:true});

    /* ─── interactive architecture ─── */
    var detail=document.getElementById('arch-detail');
    var nodes=document.querySelectorAll('.node');
    function activate(node){
      nodes.forEach(function(n){
        var on=n===node;
        n.classList.toggle('active',on);
        n.setAttribute('aria-pressed',String(on));
      });
      var title=node.getAttribute('data-title');
      var body=node.getAttribute('data-body');
      var chips=(node.getAttribute('data-chips')||'').split('|').filter(Boolean);
      var chipHtml=chips.map(function(c){return '<span class="chip">'+c+'</span>';}).join('');
      detail.innerHTML='<h4>'+title+'</h4><p>'+body+'</p>'+(chipHtml?'<div class="chips">'+chipHtml+'</div>':'');
    }
    nodes.forEach(function(n){
      n.addEventListener('click',function(){activate(n);});
    });
    if(nodes[0])activate(nodes[0]);

    /* ─── suite tabs ─── */
    var tabs=Array.prototype.slice.call(document.querySelectorAll('.tab'));
    var panels=Array.prototype.slice.call(document.querySelectorAll('.panel'));
    function selectTab(tab){
      tabs.forEach(function(t){
        var on=t===tab;
        t.setAttribute('aria-selected',String(on));
        t.tabIndex=on?0:-1;
      });
      panels.forEach(function(p){
        var on=p.id===tab.getAttribute('aria-controls');
        p.classList.toggle('active',on);
        if(on){p.removeAttribute('hidden');}else{p.setAttribute('hidden','');}
      });
    }
    tabs.forEach(function(tab){
      tab.addEventListener('click',function(){selectTab(tab);});
      tab.addEventListener('keydown',function(e){
        var i=tabs.indexOf(tab),n=null;
        if(e.key==='ArrowRight')n=tabs[(i+1)%tabs.length];
        else if(e.key==='ArrowLeft')n=tabs[(i-1+tabs.length)%tabs.length];
        else if(e.key==='Home')n=tabs[0];
        else if(e.key==='End')n=tabs[tabs.length-1];
        if(n){e.preventDefault();selectTab(n);n.focus();}
      });
    });

    /* ─── goal recommender ─── */
    var recoData={
      control:{h:'Start with Control and the Dashboard',d:'Control holds the Incus connection, confidence scoring, and GitOps. It has no pages of its own, so the Dashboard is how you use it. Every other module builds on that pair.',mods:['Incus Control','Dashboard']},
      deploy:{h:'Start with Anvilonix Deploy',d:'Pick from the curated templates, review exactly what will run, and deploy to any server registered in Incus Control. Readiness checks confirm the service actually came up.',mods:['Deploy','Incus Control','Dashboard']},
      monitoring:{h:'Start with Anvilonix Monitoring',d:'A dependency-light, read-only live view of every node, container, and VM — with whole-node CPU via an optional agent and honest “unavailable” reporting instead of fake zeros.',mods:['Monitoring','Dashboard']},
      backups:{h:'Start with Anvilonix Backups',d:'Scheduled snapshots, local exports, and S3 off-site copies with retention — plus a recovery inventory so “can I recover?” has an evidence-based answer.',mods:['Backups','Incus Control','Dashboard']},
      dashboard:{h:'Start with the Anvilonix Dashboard',d:'The Dashboard is the interface. It signs in with your Incus Control administrator account and gives you fleet health, terminals, and native views of monitoring and protection. Deploy and Backups still have their own accounts if you open them directly.',mods:['Dashboard','Incus Control']}
    };
    var goals=document.querySelectorAll('.goal');
    var recoOut=document.getElementById('reco-out');
    goals.forEach(function(g){
      g.addEventListener('click',function(){
        goals.forEach(function(x){x.classList.remove('active');x.setAttribute('aria-pressed','false');});
        g.classList.add('active');
        g.setAttribute('aria-pressed','true');
        var d=recoData[g.getAttribute('data-goal')];
        if(!d)return;
        recoOut.innerHTML='<h4>'+d.h+'</h4><p>'+d.d+'</p><div class="mods">'+d.mods.map(function(m){return '<span class="chip">'+m+'</span>';}).join('')+'</div>';
      });
    });
    /* ─── suite facts ───
       Counts come from public/suite-facts.json; the markup carries the same
       numbers as a no-JS fallback, and CI checks both. */
    fetch('/suite-facts.json',{cache:'no-cache'}).then(function(r){return r.ok?r.json():null;}).then(function(f){
      if(!f)return;
      var values={apps:Array.isArray(f.apps)?f.apps.length:null,templates:f.templates};
      document.querySelectorAll('[data-fact]').forEach(function(el){
        var value=values[el.getAttribute('data-fact')];
        if(typeof value!=='number')return;
        el.setAttribute('data-count',String(value));
        if(countersStarted)el.textContent=value+(el.getAttribute('data-suffix')||'');
      });
    }).catch(function(){});

    /* ─── release identity ───
       build-info.json is written at image build (CI passes the commit). A plain
       checkout has no such file, so a 404 simply leaves this line hidden. */
    var buildEl=document.getElementById('build');
    fetch('/build-info.json',{cache:'no-store'}).then(function(r){return r.ok?r.json():null;}).then(function(b){
      if(!buildEl||!b||!b.version)return;
      var bits=['site v'+b.version];
      if(typeof b.revision==='string'&&b.revision)bits.push(b.revision.slice(0,7));
      var built=new Date(b.builtAt);
      if(!isNaN(built.getTime()))bits.push('built '+built.toISOString().slice(0,10));
      buildEl.textContent=bits.join(' · ');
      buildEl.hidden=false;
    }).catch(function(){});
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
