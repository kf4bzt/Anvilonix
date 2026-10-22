let started=false;
const ready=()=>{started=true;clearTimeout(timer);document.querySelector('#startup-error')?.remove();};
const show=()=>{
  if(started||document.querySelector('#startup-error'))return;
  const panel=document.createElement('section');panel.id='startup-error';panel.className='panel';panel.setAttribute('role','alert');
  const heading=document.createElement('h2');heading.textContent='Workspace could not finish loading';
  const detail=document.createElement('p');detail.textContent='A required browser file was delayed or unavailable. Reload to try again; no operations were submitted by this loading check.';
  const reload=document.createElement('button');reload.className='primary';reload.textContent='Reload workspace';reload.onclick=()=>location.reload();panel.append(heading,detail,reload);document.querySelector('#content')?.replaceChildren(panel);
};
const timer=setTimeout(show,20000);
window.addEventListener('anvilonix-workspace-started',ready,{once:true});
import('./workspace.js').catch(()=>{clearTimeout(timer);show();});
