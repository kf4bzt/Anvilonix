// Deliberately synthetic data. Enabled only by --demo and labeled throughout the UI.
export function demoSnapshot() {
  const gb = 1024**3, now = Date.now();
  const nodes = ['atlas','orion','nova'].map((name,i)=>({id:`demo-${name}`,name,serverId:'demo',serverName:'Lab cluster',status:'Online',cpuTotal:[16,24,16][i],memoryTotal:[64,128,64][i]*gb,memoryUsed:[28,73,19][i]*gb,cpuPercent:[32,58,21][i],hostCollector:'connected'}));
  const names=['home-assistant','postgres','grafana','ubuntu-dev','media-server','nginx','paperless','backup-worker','dns','build-runner','registry','test-vm'];
  const workloads=names.map((name,i)=>({id:`demo-${i}`,name,node:nodes[i%3].name,nodeId:nodes[i%3].id,project:i%4===0?'services':'default',kind:['container','vm','oci'][i%3],status:i===11?'Stopped':'Running',cpuAllocated:i%4+1,cpuLimit:String(i%4+1),cpuAllowance:null,cpuSeconds:now/1000*(0.08+i*0.025),memoryLimit:'4GiB',memoryAllocated:4*gb,memoryUsed:i===11?null:(0.4+i*0.17)*gb,diskAllocated:32*gb,diskUsed:(2+i*1.8)*gb,pool:'local-zfs',sampledAt:new Date(now).toISOString()}));
  return {schemaVersion:1,generatedAt:new Date(now).toISOString(),servers:[{id:'demo',name:'Lab cluster',errors:[]}],nodes,workloads,storage:[...nodes.map((n,i)=>({id:n.id,name:'local-zfs',driver:'zfs',node:n.name,nodeId:n.id,serverName:'Lab cluster',shared:false,total:1024*gb,used:[340,780,215][i]*gb})),{id:'shared',name:'ceph-data',driver:'ceph',node:'Shared across cluster',nodeId:null,serverName:'Lab cluster',shared:true,total:4096*gb,used:1600*gb}]};
}
