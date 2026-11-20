export async function requestJSON(path,{timeoutMs=90000,...options}={},fetchFn=fetch){
  const controller=new AbortController(),abort=()=>controller.abort();
  const timer=setTimeout(abort,timeoutMs);options.signal?.addEventListener('abort',abort,{once:true});if(options.signal?.aborted)abort();
  try{
    const response=await fetchFn(path,{...options,signal:controller.signal,headers:{'Content-Type':'application/json',...options.headers}});
    let result;try{result=await response.json();}catch(error){if(controller.signal.aborted)throw error;throw new Error('Dashboard returned an unreadable response. Please refresh or try again.');}
    if(!response.ok)throw Object.assign(new Error(typeof result?.error==='string'?result.error.slice(0,512):'Dashboard request failed'),{status:response.status,...(result?.twoFactorRequired===true?{twoFactorRequired:true}:{})});return result;
  }catch(error){if(controller.signal.aborted)throw Object.assign(new Error(options.method&&options.method!=='GET'?'Request timed out. Completion is unconfirmed; check Recent operations before retrying.':'Dashboard request timed out. Please retry.'),{timeout:true});throw error;}
  finally{clearTimeout(timer);options.signal?.removeEventListener('abort',abort);}
}
export function withDeadline(promise,timeoutMs,message){
  let timer;return Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error(message)),timeoutMs);})]).finally(()=>clearTimeout(timer));
}
