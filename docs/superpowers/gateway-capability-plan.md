# Gateway Capability Implementation Plan

## Navigation Structure (index.html)
- Add "Gateways" nav-expandable under Infrastructure with sub-items:
  - Network Forwards
  - Load Balancers

## Backend Routes

### Network Forwards (Native Incus API)
- `GET /api/servers/:serverId/networks/:name/forwards` - List forwards
- `POST /api/servers/:serverId/networks/:name/forwards` - Create forward
- `DELETE /api/servers/:serverId/networks/:name/forwards/:listenPort/:protocol` - Delete forward
- `GET /api/servers/:serverId/networks/:name/forward-schema` - Form schema

### Load Balancers (Custom)
- `GET /api/servers/:serverId/loadbalancers` - List LBs
- `POST /api/servers/:serverId/loadbalancers` - Create LB (deploys instance)
- `GET /api/servers/:serverId/loadbalancers/:name` - Get LB detail
- `PUT /api/servers/:serverId/loadbalancers/:name` - Update LB
- `DELETE /api/servers/:serverId/loadbalancers/:name` - Delete LB (removes instance)
- `POST /api/servers/:serverId/loadbalancers/:name/backends` - Add backend
- `DELETE /api/servers/:serverId/loadbalancers/:name/backends/:instanceName` - Remove backend
- `GET /api/loadbalancer-templates` - LB type templates (nginx, traefik, haproxy)

## Frontend

### Navigation (nav.js)
- Add centerMeta for 'forwards' and 'loadbalancers'

### Centers (centers.js)
- `loadForwardsCenter()` - Shows forwards per network
- `loadLoadBalancersCenter()` - LB list with status, actions

### Resources/Dialogs (resources.js or new modules)
- Network Forwards: Add to Resources dialog as new tab
- Load Balancers: New dialog with wizard for creation

### New Modules
- `forwards.js` - Forward management UI
- `loadBalancers.js` - LB management UI (wizard, detail, metrics)

## Data Storage
- Load balancers stored in `data/loadbalancers.json`
- LB templates in `lib/loadBalancerTemplates.js`

## Integration
- Instance drawer: "Add to Load Balancer" action
- Operations Center: LB health alerts
- GitOps: Declare LBs in repo
