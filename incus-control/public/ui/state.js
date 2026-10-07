import { createDashboardState } from '/dashboardState.js';

export const dashboardState = createDashboardState();
export const selectedInstances = new Set();
export const drawerCpuHistory = new Map();
export const recoveryHealthByInstance = new Map();
export const confidenceByInstance = new Map();
export const recommendationStates = new Map();

// Reassignable UI state shared across modules. ES module imports are read-only live bindings,
// so any module-level `let` that more than one file assigns lives here as a property instead.
export const appState = {
  servers: [],
  currentServer: null,
  currentInstances: [],
  dashboardGeneratedAt: null,
  dashboardSnapshotError: null,
  imageFreshnessCache: {}, // `${serverId}:${instanceName}` -> {currentSerial, latestSerial, outdated}, populated by loadUpdatesCenter
  lastAuditRows: [], // most recently fetched audit rows, indexed for the Explain click handler in refreshAudit
  lastGitopsAuditRows: [], // same idea, scoped to the GitOps Center's per-server audit tab
  lastDaemonEntries: [], // [serverId, {version, outdated, mismatched}] pairs from the latest loadUpdatesCenter fetch
  lastImageRows: [],
  lastGuestUpdateRows: [],
  attentionOnly: false,
  serverOnline: false,
  categoryFilter: 'all',
  imagesCache: { remote: [], local: [] },
  imageCatalogSource: 'remote',
  imageCatalogWorkload: 'container',
  selectedImage: null, // { kind:'remote', alias, server, type } | { kind:'local', fingerprint, type }
  createNameWasEdited: false,
  createTemplates: [], // fetched when the New Instance dialog opens, for #c-template's change handler
  selectedInstance: null,
  selectedDrawerTab: 'overview',
  drawerLogText: '',
  drawerLogSourcesLoadedFor: null,
  drawerLogsWs: null,
  drawerLogsConnecting: false,
  drawerSnapshotsLoadedFor: null,
  confidenceData: { infrastructure: null, workloads: [] },
  assistantEnabled: false,
  alertsByKey: new Map(), // key -> alert object, refreshed by loadAlerts, used by the Explain click handler below
  activeRecommendation: null,
  pendingRestoreSnapshot: null,
  drawerLogTabs: [],
  drawerLogActiveSource: 'console',
  // --- Row actions menu (replaces the old per-tile button row) -------------
  openMenuEl: null,
  openMenuFor: null,
  pendingProtectedAction: null,
  consoleWs: null,
  term: null,
  fitAddon: null,
  consoleOpen: false,
  // --- Live dashboard metrics (CPU derived from instance deltas, mem/storage from /health) --
  dashboardHealth: null, // last /health response
  dashboardResourcesCount: { networks: 0, pools: 0 },
  localImagesCount: 0,
  prevCpuSample: null, // { t, byName: Map(name -> cpu ns) }
  instanceCpuPct: new Map(), // name -> % of one core (last computed)
  cpuHistory: [],
  memHistory: [],
  storageHistory: [],
  alertTimer: null,
  resourcesData: { networks: [], pools: [], profiles: [] },
  rtab: 'networks',
  poolSchemas: null, // { drivers, schemas }
  poolEditState: null, // { mode, name, driver, existing }
  poolClusterMembers: [], // member names when clustered
  netSchemas: null,
  netEditState: null,
  netClusterMembers: [],
  profileSchema: null,
  profEditState: null,
  profResourceOptions: { pools: [], networks: [] }, // installed pools/networks for device dropdowns
  editorState: null, // { type, mode:'new'|'edit', name }
  // --- Port mappings manager (operator) ------------------------------------
  portsInstance: null,
  // --- Logs viewer (operator) ----------------------------------------------
  logsInstance: null,
  logsTabs: [],
  logsActiveSource: 'console',
  logsAccum: '', // Incus drains the console ring buffer on each read, so we accumulate reads for the console source
  logsWs: null,
  followConnecting: false,
  // --- Instance config: profiles + network interfaces (operator) ------------
  configInstance: null,
  globalRecoveryRows: [],
  // --- Alpha 12: full operational workspaces ---------------------------------
  activeCenter: null,
  clusterMembers: [],
  gitopsFileState: null, // { kind, name, isNew }
  createPending: false,
};
