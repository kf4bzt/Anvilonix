export const routeKey = route => JSON.stringify(route);
export function routeHealth(route, appliedRoutes, check, now = Date.now()) {
  const applied = appliedRoutes.find(a => a.id === route.id);
  if (!route.enabled) return {label:'Disabled',tone:'',eligible:false};
  if (routeKey(applied) !== routeKey(route)) return {label:'Apply draft first',tone:'warn',eligible:false};
  if (!check) return {label:'Not checked',tone:'',eligible:true};
  const checkedAt = Date.parse(check.checkedAt);
  const stale = !Number.isFinite(checkedAt) || now - checkedAt > 5 * 60 * 1000;
  let label = 'Connection failed', tone = 'warn';
  if (check.status === 'responding') {label='Responding';tone='good';}
  else if ([401,403].includes(check.httpStatus)) {label=check.httpStatus===401?'Authentication required':'Access restricted';tone='';}
  else if (check.httpStatus) label='HTTP '+check.httpStatus;
  const expiry = Date.parse(check.certificate?.expiresAt);
  const days = Number.isFinite(expiry) ? Math.ceil((expiry - now) / 86400000) : null;
  const certificate = route.tls === 'http' ? 'HTTP · no certificate' :
    check.certificate?.verified && days !== null ? (days <= 0 ? 'Certificate expired' : `Certificate expires in ${days} days`) : 'Certificate not verified';
  const certificateWarning = route.tls !== 'http' && days !== null && days <= 30;
  return {label:stale?'Stale · '+label:label,tone:stale||certificateWarning?'warn':tone,eligible:true,stale,certificate,certificateVerified:!!check.certificate?.verified&&days!==null,certificateWarning,days,checkedAt:check.checkedAt,httpStatus:check.httpStatus,message:check.message};
}
