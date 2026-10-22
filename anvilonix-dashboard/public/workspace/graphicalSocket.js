// spice-html5 opens each channel synchronously. Tickets are fetched separately,
// then events are relayed with this facade as their target and listener context.
export function ticketSocket({api,id,uri,sockets}) {
  class Channel extends EventTarget {
    constructor(){super();this.url=uri;this.binaryType='arraybuffer';this.readyState=0;this.closed=false;sockets.add(this);this.start();}
    async start(){try{const {ticket}=await api(`/api/workspace/graphical/${id}/tickets`,{method:'POST',body:'{}'});if(this.closed)return;const u=new URL(uri);u.searchParams.set('ticket',ticket);this.socket=new WebSocket(u,'binary');this.socket.binaryType=this.binaryType;for(const type of ['open','message','close','error'])this.socket.addEventListener(type,e=>{if(this.closed&&type!=='close')return;this.readyState=this.socket.readyState;this.dispatchEvent(type==='message'?new MessageEvent(type,{data:e.data}):new Event(type));if(type==='close')sockets.delete(this);});}catch{if(!this.closed){this.readyState=3;this.dispatchEvent(new Event('error'));this.dispatchEvent(new Event('close'));sockets.delete(this);}}}
    send(data){if(this.socket?.readyState===1)this.socket.send(data);}
    close(){this.closed=true;this.readyState=3;this.socket?.close();sockets.delete(this);}
  }
  return new Channel();
}
