export function pairedFixture(){
 const guest={name:'web',type:'container',location:'node1',config:{'volatile.uuid':'guest-1'},expanded_devices:{root:{type:'disk',path:'/',pool:'pool',size:'4GiB'},data:{type:'disk',path:'/data',pool:'pool',source:'data'}}};
 const volume={name:'data',type:'custom',content_type:'filesystem',location:'node1',created_at:'2026-01-01T00:00:00Z',config:{size:'8GiB'},used_by:['/1.0/instances/web']};
 const client={getInstance:async()=>guest,listInstances:async()=>[guest],getStoragePool:async()=>({status:'Created',driver:'btrfs'}),getStorageVolume:async(_p,type)=>type==='custom'?volume:{config:{size:'4GiB'}},getServerInfo:async()=>({environment:{server_version:'7.5.1'},api_extensions:['direct_backup','custom_volume_backup','dependent']}),listStorageVolumeSnapshots:async()=>[],listSnapshots:async()=>[]};
 const source={id:'new',type:'incus',apiUrl:'https://lab:8443',fingerprint:'AA'};
 const schedule={destinationMode:'s3',pairIndependentData:true,dataArchiveLimitGiB:16,portable:true,includeSnapshots:true};
 return {client,source,schedule,guest,volume};
}
