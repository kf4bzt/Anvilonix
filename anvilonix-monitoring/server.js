import {fetchCollector,deriveHostMetrics} from './hostCollector.js';
import { createSsoClient } from './sso-client.js';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { equalSecret, fetchJson, createSampler, createHostSampler, validateSnapshot, validateUrl } from './lib.js';
import { demoSnapshot } from './demo.js';
import { parseServiceChecks, createServiceMonitor } from './serviceChecks.js';
import { createNotifier, createControlNotifier, createControlResourceNotifier } from './notifier.js';
import { DEFAULT_RULES, capacityForecasts, rightsizing, createSustainedTracker, createForecastAlerts } from './insights.js';
import { createHistory, seriesValues, RANGES } from './history.js';
import { createIncidents } from './incidents.js';
import { parseCertificateChecks, certificateTargets, createCertificateMonitor, CHECK_EVERY_MS } from './certificates.js';
import { dirname, join } from 'node:path';

const packageVersion = JSON.parse(await readFile(new URL('./package.json',import.meta.url),'utf8')).version;

export function createHandler({ getState, history = null, getInsights = null, getServiceStatus = null, getCertificates = null, username, password, demo = false, sso = null, getBuildInfo = async () => JSON.parse(await readFile(new URL('./public/build-info.json',import.meta.url),'utf8')) }) {
  const assets = new Map([['/',['index.html','text/html']],['/app.js',['app.js','text/javascript']],['/style.css',['style.css','text/css']],['/anvilonix-palette.css',['anvilonix-palette.css','text/css']]]);
  return async (req,res) => {
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
    const path = new URL(req.url,'http://localhost').pathname;
    const json = (status,data) => { res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(data)); };
    if (sso && await sso.handle(req,res)) return;
    if (req.method !== 'GET') { res.setHeader('Allow','GET'); return json(405,{error:'Method not allowed'}); }
    if (path === '/build-info.json') {
      try { return json(200,await getBuildInfo()); }
      catch { return json(404,{error:'Build metadata unavailable'}); }
    }
    if (path === '/healthz') return json(200,{ok:true,version:packageVersion});
    if (!demo) {
      const auth = req.headers.authorization || '';
      const decoded = auth.startsWith('Basic ') ? Buffer.from(auth.slice(6),'base64').toString() : '';
      if (!sso?.identity(req) && !equalSecret(decoded,`${username}:${password}`)) {
        res.setHeader('WWW-Authenticate','Basic realm="Anvilonix Monitoring", charset="UTF-8"');
        return json(401,{error:'Authentication required'});
      }
    }
    if (path === '/api/snapshot') return json(200,getState());
    if (path === '/api/services/status') {
      if (!getServiceStatus) return json(404,{error:'Service status is not available'});
      return json(200,getServiceStatus());
    }
    if (path === '/api/certificates') {
      if (!getCertificates) return json(404,{error:'Certificate checks are not available'});
      return json(200,getCertificates());
    }
    if (path === '/api/insights') {
      if (!getInsights) return json(404,{error:'Insights are not available'});
      return json(200,getInsights());
    }
    // GET /api/history?series=<key>&series=<key>&range=1h|24h|7d|30d (at most 8 series).
    if (path === '/api/history') {
      if (!history) return json(404,{error:'History is not recorded'});
      const q = new URL(req.url,'http://localhost').searchParams, keys = q.getAll('series'), range = q.get('range') || '24h';
      if (!keys.length || keys.length > 8 || keys.some(k => k.length > 600)) return json(400,{error:'Ask for 1 to 8 series'});
      if (!RANGES[range]) return json(400,{error:'range must be 1h, 24h, 7d or 30d'});
      return json(200,{range,generatedAt:new Date().toISOString(),series:Object.fromEntries(keys.map(k => [k,history.query(k,range)]))});
    }
    const asset = assets.get(path);
    if (!asset) return json(404,{error:'Not found'});
    try { res.writeHead(200,{'content-type':`${asset[1]}; charset=utf-8`}); res.end(await readFile(new URL(`public/${asset[0]}`,import.meta.url))); }
    catch { res.end(); }
  };
}

export async function start(env = process.env) {
  const demo = process.argv.includes('--demo');
  const username = env.MONITOR_USERNAME || 'admin';
  const password = env.MONITOR_PASSWORD || '';
  const token = env.MONITORING_TOKEN || '';
  const interval = Number(env.POLL_SECONDS || 15) * 1000;
  if (!Number.isFinite(interval) || interval < 10000 || interval > 300000) throw new Error('POLL_SECONDS must be between 10 and 300');
  if (!demo && (password.length < 16 || token.length < 32 || !env.INCUS_CONTROL_URL)) throw new Error('Set INCUS_CONTROL_URL, MONITORING_TOKEN (32+ characters), and MONITOR_PASSWORD (16+ characters)');
  const panel = demo ? null : validateUrl(env.INCUS_CONTROL_URL);
  if (panel && panel.pathname !== '/') throw new Error('INCUS_CONTROL_URL must be the panel origin, without a path');
  let agents = [];
  if (!demo && (env.HOST_AGENTS_JSON || env.HOST_AGENTS_FILE)) {
    agents = env.HOST_AGENTS_JSON ? JSON.parse(env.HOST_AGENTS_JSON) : JSON.parse(await readFile(env.HOST_AGENTS_FILE,'utf8'));
    if (!Array.isArray(agents) || agents.length > 100) throw new Error('Host agents must be an array of at most 100 entries');
    for (const agent of agents) {
      const url=validateUrl(agent.url);
      if(agent.fingerprint&&(url.protocol!=='https:'||!/^[a-f0-9]{64}$/i.test(agent.fingerprint)))throw Error('Invalid collector certificate pin');
      if (!agent.nodeId || !agent.tokenEnv || (env[agent.tokenEnv] || '').length < 32) throw new Error('Each host agent requires nodeId, URL, and tokenEnv naming a 32+ character secret');
    }
  }
  const checks = demo ? [] : parseServiceChecks(env.SERVICE_CHECKS_JSON || (env.SERVICE_CHECKS_FILE ? await readFile(env.SERVICE_CHECKS_FILE,'utf8') : ''));
  // Certificates: every HTTPS service check, plus CERTIFICATE_CHECKS (hosts such as gateway routes).
  const certExtra = demo ? [] : parseCertificateChecks(env.CERTIFICATE_CHECKS_JSON || (env.CERTIFICATE_CHECKS_FILE ? await readFile(env.CERTIFICATE_CHECKS_FILE,'utf8') : ''));
  const certTargets = certificateTargets(checks, certExtra);
  // NOTIFY_URL sends straight to that destination; otherwise Control delivers through the
  // webhook configured in the Dashboard.
  const direct = demo ? null : createNotifier(env);
  const notifier = demo ? null : direct || createControlNotifier(panel, token);
  // HISTORY_FILE= (empty) keeps history and incidents in memory only. Demo data is never saved.
  const historyFile = demo ? null : env.HISTORY_FILE ?? fileURLToPath(new URL('./data/history.json',import.meta.url));
  const incidents = createIncidents({file: historyFile ? join(dirname(historyFile),'incidents.json') : null});
  const certificates = createCertificateMonitor({targets: certTargets, file: historyFile ? join(dirname(historyFile),'certificates.json') : null});
  await incidents.load();
  // Maintenance windows from Control (read every minute). While a service is under
  // maintenance its checks do not count toward uptime, and an outage is marked as planned.
  const maint = {windows: [], readAt: 0};
  async function refreshMaintenance() {
    if (demo || Date.now() - maint.readAt < 60000) return;
    maint.readAt = Date.now();
    try { const r = await fetchJson(new URL('/api/integrations/monitoring/v1/maintenance',panel),token); if (r?.schemaVersion === 1 && Array.isArray(r.windows)) maint.windows = r.windows.slice(0,200); }
    catch { /* an older Control has no maintenance; keep the last list */ }
  }
  const activeWindow = (w, now) => Date.parse(w.startsAt) <= now && now < Date.parse(w.endsAt);
  const serviceMaintenance = (name, now = Date.now()) => maint.windows.find((w) => activeWindow(w, now) && (w.scope?.kind === 'all' || (w.scope?.kind === 'service' && w.scope.name === name))) || null;
  // Every down/recovered event is recorded as an incident, then sent to the alert destination
  // (Control holds alerts a maintenance window covers).
  const services = createServiceMonitor({checks, notify: async (alert) => { await incidents.observe({...alert, maintenance: !!serviceMaintenance(alert.name)}); if (notifier) await notifier(alert); }});
  const sample = createSampler(), hostSample = createHostSampler(), previousHost=new Map();
  const history = createHistory({file: historyFile || null});
  await history.load();
  const historySaver = setInterval(() => { void history.save(); }, 5 * 60000);
  historySaver.unref?.();
  // Insights. Rules come from Control's alert rules (read every 5 minutes); with an older
  // Control, or in demo mode, the defaults apply and no alerts are sent.
  const rulesState = {rules: DEFAULT_RULES, source: 'defaults', readAt: 0, fromControl: []};
  const sendResource = demo ? null : createControlResourceNotifier(panel, token);
  const sustained = createSustainedTracker(), forecastAlerts = createForecastAlerts();
  let insightsCache = null, forecastAt = 0;
  async function refreshRules() {
    if (demo || Date.now() - rulesState.readAt < 5 * 60000) return;
    rulesState.readAt = Date.now();
    try { const r = await fetchJson(new URL('/api/integrations/monitoring/v1/rules',panel),token); if (r?.schemaVersion === 1 && r.rules) { rulesState.rules = {...DEFAULT_RULES, ...r.rules}; rulesState.source = 'control'; rulesState.fromControl = Object.keys(r.rules); } }
    catch { rulesState.source = rulesState.source === 'control' ? 'control' : 'unavailable'; }
  }
  const deliver = (events) => {
    if (!sendResource || rulesState.source !== 'control') return;
    for (const e of events) void sendResource(e).catch((error) => console.warn(JSON.stringify({ warning: 'resource-alert-failed', rule: e.rule, state: e.state, error: error.message })));
  };
  function serviceStatus() {
    const uptime = (name) => Object.fromEntries(['24h','7d','30d'].map((r) => { const s = history.summary(`service:${name}:up`, r); return [r, s ? Math.round(s.mean * 100000) / 1000 : null]; }));
    const now = Date.now();
    return {generatedAt: new Date(now).toISOString(), maintenance: maint.windows.filter((w) => Date.parse(w.endsAt) > now && ['all','service'].includes(w.scope?.kind)).map(({scope, reason, startsAt, endsAt}) => ({scope: {kind: scope.kind, ...(scope.name ? {name: scope.name} : {})}, reason, startsAt, endsAt})), services: state.services.map((s) => {
      const m = serviceMaintenance(s.name, now);
      const latency = history.summary(`service:${s.name}:latency`, '24h');
      return {name: s.name, url: s.url, state: s.state, checkedAt: s.checkedAt, latencyMs: s.latencyMs, error: s.error, downSince: s.downSince, uptime: uptime(s.name), avgLatencyMs24h: latency ? Math.round(latency.mean) : null, maintenance: m ? {until: m.endsAt, reason: m.reason} : null};
    }), incidents: incidents.recent(30).slice(0, 50), certificates: certificates.list()};
  }
  let certCheckedAt = null, certTimer;
  const certificateView = () => ({generatedAt: new Date().toISOString(), checkedAt: certCheckedAt, nextCheckAt: certCheckedAt ? new Date(Date.parse(certCheckedAt) + CHECK_EVERY_MS).toISOString() : null, rule: rulesState.rules.certificateExpiry, certificates: certificates.list()});
  // Every 6 hours; the first a minute after start, once Control's rules have been read.
  async function checkCertificates() {
    try {
      await refreshRules();
      const canAlert = !!sendResource && rulesState.source === 'control' && rulesState.fromControl.includes('certificateExpiry');
      const events = await certificates.check(rulesState.rules.certificateExpiry, {alerting: canAlert});
      for (const e of events) {
        try { await sendResource(e); }
        catch (error) { console.warn(JSON.stringify({ warning: 'certificate-alert-failed', key: e.key, state: e.state, error: error.message })); if (e.state === 'firing') await certificates.forget(e.key); }
      }
      certCheckedAt = new Date().toISOString(); insightsCache = null; }
    catch (e) { console.warn(JSON.stringify({ warning: 'certificate-check-failed', error: e.message })); }
    finally { if (!stopped) { certTimer = setTimeout(checkCertificates, CHECK_EVERY_MS); certTimer.unref?.(); } }
  }
  function insights() {
    if (!insightsCache || Date.now() - insightsCache.at > 60000) {
      const snapshot = state.snapshot;
      insightsCache = {at: Date.now(), body: {generatedAt: new Date().toISOString(), rules: rulesState.rules, rulesSource: rulesState.source,
        forecasts: snapshot ? capacityForecasts(history, snapshot) : [], rightsizing: snapshot ? rightsizing(history, snapshot) : [],
        active: [...sustained.active(), ...forecastAlerts.active(), ...certificates.active()].map(({key, rule, severity, title, message, since, ref}) => ({key, rule, severity, title, message, since: since || null, ref}))}};
    }
    return insightsCache.body;
  }
  const state = {demo, snapshot:null, lastSuccess:null, error:null, collecting:false, pollSeconds:interval/1000, services:services.list(), alerts:demo ? false : direct ? 'direct' : 'control'};
  let stopped = false, timer, serviceTimer;
  // Independent of the panel poll, so a service is still checked while Incus Control is unreachable.
  async function checkServices() {
    try {
      await refreshMaintenance();
      await services.tick(); state.services = services.list();
      // Each check: 1 or 0 for uptime, and the response time of a passing check.
      const values = {};
      for (const s of state.services) if (s.checkedAt && !serviceMaintenance(s.name)) { values[`service:${s.name}:up`] = s.error === null ? 1 : 0; if (s.error === null && Number.isFinite(s.latencyMs)) values[`service:${s.name}:latency`] = s.latencyMs; }
      history.record(values);
    }
    finally { if (!stopped) serviceTimer = setTimeout(checkServices,interval); }
  }
  async function poll() {
    state.collecting = true;
    try {
      const data = validateSnapshot(demo ? demoSnapshot() : await fetchJson(new URL('/api/integrations/monitoring/v1/snapshot',panel),token));
      const fresh = sample(data);
      if (fresh) {
        // A bounded worker pool avoids overwhelming larger installations.
        let cursor = 0;
        await Promise.all(Array.from({length:Math.min(4,agents.length)},async () => {
          while (cursor < agents.length) {
            const agent = agents[cursor++];
            const node = fresh.nodes.find(n => n.id === agent.nodeId);
            if (!node) continue;
            try {
              const host = agent.fingerprint?await fetchCollector({url:agent.url,token:env[agent.tokenEnv],fingerprint:agent.fingerprint}):await fetchJson(agent.url,env[agent.tokenEnv]);
              if(agent.hostname&&host.hostname!==agent.hostname)throw Error('Collector identity mismatch');
              if (host.schemaVersion !== 1 || !Number.isFinite(host.cpuTotal) || !Number.isFinite(host.cpuIdle) || host.cpuTotal < 0 || host.cpuIdle < 0 || host.cpuIdle > host.cpuTotal || typeof host.bootId !== 'string') throw new Error('Invalid host sample');
              node.hostMetrics=deriveHostMetrics(previousHost.get(node.id),host);previousHost.set(node.id,host);
              node.cpuPercent = Number.isFinite(host.uptimeSeconds)?node.hostMetrics.cpuPercent:hostSample(node.id,host);
              node.hostCollector = 'connected';
              node.filesystems = Array.isArray(host.filesystems) ? host.filesystems : [];
            } catch { previousHost.delete(node.id);node.hostCollector = 'unavailable'; node.cpuPercent = null;node.hostMetrics=null; }
          }
        }));
        state.snapshot = fresh;
        history.record(seriesValues(fresh));
        await refreshRules();
        deliver(sustained.observe(fresh, rulesState.rules));
        if (Date.now() - forecastAt >= 15 * 60000) { forecastAt = Date.now(); deliver(forecastAlerts.evaluate(capacityForecasts(history, fresh), rulesState.rules.capacityForecast)); }
        insightsCache = null;
      }
      state.lastSuccess = new Date().toISOString(); state.error = null;
    } catch (error) { state.error = error.message.startsWith('Upstream returned HTTP') ? error.message : 'Cannot collect monitoring data. Check the panel connection and configuration.'; }
    finally { state.collecting = false; if (!stopped) timer = setTimeout(poll,interval); }
  }
  const server = http.createServer(createHandler({getState:()=>state,history,getInsights:insights,getServiceStatus:serviceStatus,getCertificates:certificateView,username,password,demo,sso:createSsoClient({env})}));
  const port = Number(env.PORT || 8090);
  // Demo never listens on the LAN, regardless of HOST.
  await new Promise((resolve,reject) => { server.once('error',reject); server.listen(port,demo ? '127.0.0.1' : env.HOST || '127.0.0.1',resolve); });
  console.log(`Anvilonix Monitoring listening on port ${server.address().port}${demo ? ' (DEMO DATA, loopback only)' : ''}`);
  void poll();
  if (checks.length) void checkServices();
  if (certTargets.length) { certTimer = setTimeout(checkCertificates, Number(env.CERTIFICATE_FIRST_CHECK_MS ?? 60000)); certTimer.unref?.(); }
  const stop = () => { stopped = true; clearTimeout(timer); clearTimeout(serviceTimer); clearTimeout(certTimer); clearInterval(historySaver); server.close(); return history.save(); };
  process.once('SIGTERM',stop); process.once('SIGINT',stop);
  return {server,state,history,stop};
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) start().catch(error => { console.error(error.message);process.exitCode=1; });
