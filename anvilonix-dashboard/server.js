import { createApp } from './app.js';
const e=process.env;
// Incus Control is the Dashboard's backend, not a linked app: its own UI is retired.
const apps={deploy:{name:'Deploy',publicUrl:e.DEPLOY_PUBLIC_URL||'http://localhost:8082',secret:e.SSO_DEPLOY_SECRET},monitoring:{name:'Monitoring',publicUrl:e.MONITORING_PUBLIC_URL||'http://localhost:8090',secret:e.SSO_MONITORING_SECRET},backups:{name:'Backups',publicUrl:e.BACKUPS_PUBLIC_URL||'http://localhost:8081',secret:e.SSO_BACKUPS_SECRET}};
for(const a of Object.values(apps)){const u=new URL(a.publicUrl);if(!['http:','https:'].includes(u.protocol)||u.username||u.password||u.pathname!=='/'||u.search||u.hash)throw new Error('App public URLs must be HTTP(S) origins');if(a.secret&&a.secret.length<32)throw new Error('SSO secrets must contain at least 32 characters');}
const app=createApp({siteUrl:e.SITE_URL,gatewayAdminUrl:e.GATEWAY_ADMIN_URL,gatewayHttpUrl:e.GATEWAY_HTTP_URL,gatewayHttpsUrl:e.GATEWAY_HTTPS_URL,gatewayCAFile:e.GATEWAY_CA_FILE,gatewayLanAddress:e.GATEWAY_LAN_ADDRESS,gatewayDNSZone:e.GATEWAY_DNS_ZONE,gatewayAccessProfilesFile:process.env.GATEWAY_ACCESS_FILE, gatewayBackendTrustFile:e.GATEWAY_BACKEND_TRUST_FILE,dataDir:e.DATA_DIR||'/data',sessionSecret:e.SESSION_SECRET,cookieSecure:e.COOKIE_SECURE==='true',trustProxy:e.TRUST_PROXY==='true'?1:false,controlUrl:e.INCUS_CONTROL_URL||e.CONTROL_PUBLIC_URL||'http://localhost:8080',deployUrl:e.DEPLOY_URL,deployUsername:e.DEPLOY_USERNAME,deployPassword:e.DEPLOY_PASSWORD,displayToken:e.DISPLAY_TOKEN,displayUsername:e.DISPLAY_USERNAME,displayPassword:e.DISPLAY_PASSWORD,monitoringUrl:e.MONITORING_URL,monitorUsername:e.MONITOR_USERNAME,monitorPassword:e.MONITOR_PASSWORD,backupsUrl:e.BACKUPS_URL,backupsToken:e.BACKUPS_STATUS_TOKEN,hostsUrl:e.HOSTS_URL,hostsToken:e.HOSTS_TOKEN,apps});
// await app.locals.native.ready; // skipped for preview
// await app.locals.gateway?.ready; // skipped for preview
const checks=setInterval(()=>app.locals.native.tick().catch(()=>{}),30000);checks.unref();
app.locals.updateScheduler?.start();
app.locals.weeklyReport?.start();
const server=app.listen(Number(e.PORT||8083),e.HOST||'0.0.0.0',()=>console.log('Anvilonix Dashboard listening'));

app.locals.attachConsoles?.(server);
