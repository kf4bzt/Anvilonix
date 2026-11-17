export function topologyFixture(){return {
 schemaVersion:1,generatedAt:new Date().toISOString(),clusterEnabled:false,standaloneName:'host-a',
 sources:Object.fromEntries(['connection','instances','networks','pools','server','cluster','services','loadbalancers','forwards'].map(k=>[k,{status:k==='pools'?'unavailable':'available',checkedAt:new Date().toISOString()}])),
 instances:[{name:'web',type:'container',status:'Running',nics:[{name:'eth0',network:'incusbr0'}],storage:[{device:'root',pool:'default',root:true}],addresses:['10.0.0.2'],config:{password:'do-not-copy'}}],
 networks:[{name:'incusbr0',type:'bridge',managed:true,config:{secret:'do-not-copy'}}],pools:[],members:[],
 services:[{id:'app',label:'Frontend',dependsOn:['inst:web'],url:'https://user:do-not-copy@example.test/?token=do-not-copy'}],
 loadbalancers:[{name:'proxy',network:'incusbr0',backends:[{targets:['10.0.0.2']}]}],forwards:[]
};}
