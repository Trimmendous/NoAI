import { element } from './dom.js';
import { group, row } from './ui.js';

const missing = 'Not reported';
const bytes = n => n.toLocaleString() + ' B';
const detail = (title, subtitle) => row({ className: 'run-insight-row', title, subtitle: subtitle || missing });

export function networkSummary(launches) {
  const peers = new Map();
  let received = 0, sent = 0;
  for (const launch of launches) {
    for (const [rx, tx] of Object.values(launch.traffic)) {
      received += rx;
      sent += tx;
    }
    for (const [key, [rx, tx]] of Object.entries(launch.connections)) {
      const address = key.split('<->').at(-1);
      const peer = peers.get(address) || { address, count: 0, total: 0 };
      peer.count++;
      peer.total += rx + tx;
      peers.set(address, peer);
    }
  }
  return { received, sent, peers: [...peers.values()].sort((a, b) => b.total - a.total) };
}

export function renderRunInsights(content, run) {
  const launches = run.launches || [];
  const { received, sent, peers } = networkSummary(launches);
  const measured = launches.some(l => Object.keys(l.traffic).length);
  const stats = element('dl', 'session-stats-grid job-overview');
  for (const [name, value] of [['Observed traffic', received + sent], ['Received', received], ['Sent', sent]]) {
    const cell = element('div');
    cell.append(element('dt', '', name), element('dd', '', measured ? bytes(value) : missing));
    stats.append(cell);
  }
  content.replaceChildren(stats, group('Configuration and approvals', [
    detail('Agent and model', [run.harness, run.model].filter(Boolean).join(' · ')),
    detail('Working directory', run.worktree?.workdir || run.projectPath),
    detail('Permission mode', run.permissions),
    detail('Permission bypass', run.dangerouslyBypassPermissions ? 'Enabled' : 'Disabled'),
    detail('Automatic approval', run.allowAutomaticApproval ? 'Allowed' : 'Disabled'),
    detail('Individual grants', 'Scheduled runs do not record individual approval decisions.'),
  ]));
  if (!launches.length) content.append(group('Launch', [detail('Flags, process owner and PIDs', missing)]));
  launches.forEach((launch, index) => {
    content.append(group('Launch ' + (index + 1), [
      detail('CLI flags', launch.flags.join(' ') || 'None'),
      detail('Main PID ' + launch.pid, launch.processes[launch.pid]),
      ...Object.entries(launch.processes).filter(([pid]) => Number(pid) !== launch.pid)
        .map(([pid, description]) => detail('PID ' + pid, description)),
      detail('Process coverage', 'Sampled process group members include tools. Subagent identities and pod IDs are not reported.'),
    ]));
  });
  content.append(group('Network peers', peers.length ? peers.map(peer => row({
    className: 'run-insight-row', title: peer.address, subtitle: peer.count + (peer.count === 1 ? ' connection' : ' connections'),
    trailing: [bytes(peer.total)],
  })) : [detail('Endpoints', launches.some(l => l.sampled) ? 'No connected peers observed' : missing)]),
  element('p', 'scheduled-card-subtitle', 'macOS samples count distinct sockets, including incoming connections. Short activity may be missed. Process totals can include traffic without a listed peer. Up to 512 processes and 2,048 sockets per launch.'));
}
