// Entry point: the UI is split into feature modules under ./ui/. Each module owns one area of the
// app; shared mutable state lives in ./ui/state.js (`appState`). The wire* functions register each
// area's event listeners, and run here, in the original page order, once every module has loaded.
import { wireCore } from './ui/core.js';
import { wireActions } from './ui/actions.js';
import { wireNav } from './ui/nav.js';
import { wireCluster } from './ui/cluster.js';
import { wireCenters } from './ui/centers.js';
import { wireCreate } from './ui/create.js';
import { wireExplain } from './ui/explain.js';
import { wireJarvis } from './ui/jarvis.js';
import { wireWiring } from './ui/wiring.js';
import { wireForwards } from './ui/forwards.js';
import { wireLoadBalancers } from './ui/loadBalancers.js';
import { wireCommandPalette, registerDefaultCommands } from './ui/commandPalette.js';
import { wireTopology, registerTopologyCommand } from './ui/topology.js';
import { wireConnectionDoctor } from './ui/connectionDoctor.js';

wireCore();
wireActions();
wireNav();
wireCluster();
wireCenters();
wireCreate();
wireExplain();
wireJarvis();
wireWiring();
wireForwards();
wireLoadBalancers();
wireCommandPalette();
wireTopology();
wireConnectionDoctor();
registerDefaultCommands();
registerTopologyCommand();
