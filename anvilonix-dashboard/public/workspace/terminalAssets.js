let pending;
export function loadTerminalAssets({doc=document,win=window,timeoutMs=15000}={}){
  if(win.Terminal&&win.FitAddon)return Promise.resolve();if(pending)return pending;
  const load=(tag,url)=>new Promise((resolve,reject)=>{
    const el=doc.createElement(tag);if(tag==='script')el.src=url;else{el.rel='stylesheet';el.href=url;}
    const timer=setTimeout(()=>finish(Error('Terminal files timed out. Close and retry.')),timeoutMs);
    function finish(error){clearTimeout(timer);el.onload=null;el.onerror=null;if(error){el.remove();reject(error);}else resolve();}
    el.onload=()=>finish();el.onerror=()=>finish(Error('Terminal files unavailable. Close and retry.'));doc.head.append(el);
  });
  pending=Promise.all([load('link','/vendor/xterm/xterm.css'),(async()=>{await load('script','/vendor/xterm/xterm.js');await load('script','/vendor/xterm/xterm-addon-fit.js');})()]).catch(error=>{pending=null;throw error;});return pending;
}
