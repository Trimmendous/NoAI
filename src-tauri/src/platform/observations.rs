use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Clone, Default, Debug, Serialize, Deserialize)]
pub struct Launch {
    pub pid: u32,
    pub flags: Vec<String>,
    pub processes: BTreeMap<String, String>,
    pub traffic: BTreeMap<String, [u64; 2]>,
    pub connections: BTreeMap<String, [u64; 2]>,
    pub sampled: bool,
}

#[cfg(unix)]
async fn output(path: &str, args: &[&str]) -> Option<String> {
    let result = tokio::process::Command::new(path)
        .args(args)
        .kill_on_drop(true)
        .output()
        .await
        .ok()?;
    result
        .status
        .success()
        .then(|| String::from_utf8_lossy(&result.stdout).into_owned())
}

impl Launch {
    #[cfg(unix)]
    pub async fn sample(&mut self) {
        let Some(rows) = output("/bin/ps", &["-axo", "pid=,pgid=,ppid=,user=,comm="]).await else {
            return;
        };
        let mut active = Vec::new();
        for row in rows.lines() {
            let mut parts = row.split_whitespace();
            let (Some(pid), Some(group), Some(parent), Some(owner)) =
                (parts.next(), parts.next(), parts.next(), parts.next())
            else {
                continue;
            };
            if group.parse().ok() != Some(self.pid)
                || self.processes.len() >= 512 && !self.processes.contains_key(pid)
            {
                continue;
            }
            let path = parts.collect::<Vec<_>>().join(" ");
            let name = path.rsplit('/').next().unwrap_or_default();
            self.processes.insert(
                pid.into(),
                format!("{name} · owner {owner} · parent {parent}"),
            );
            active.push(pid);
        }
        #[cfg(target_os = "macos")]
        if !active.is_empty() {
            if let Some(data) = output(
                "/usr/bin/nettop",
                &["-nx", "-L", "1", "-J", "bytes_in,bytes_out"],
            )
            .await
            {
                self.network(&data, &active);
            }
        }
    }
    #[cfg(not(unix))]
    pub async fn sample(&mut self) {}

    #[cfg(any(test, target_os = "macos"))]
    fn network(&mut self, data: &str, active: &[&str]) {
        self.sampled |= data.contains("bytes_in,bytes_out");
        let mut current = None;
        for row in data.lines() {
            let mut fields = row.split(',');
            let key = fields.next().unwrap_or_default();
            let peer = key.split_once("<->");
            if peer.is_none() {
                current = key
                    .rsplit_once('.')
                    .map(|(_, pid)| pid)
                    .filter(|pid| active.contains(pid));
            }
            let Some(pid) = current else { continue };
            let (Some(rx), Some(tx)) = (
                fields.next().and_then(|x| x.parse().ok()),
                fields.next().and_then(|x| x.parse().ok()),
            ) else {
                continue;
            };
            if let Some((_, remote)) = peer {
                if remote.starts_with('*') || remote.is_empty() {
                    continue;
                }
                let id = format!("{pid} {key}");
                if self.connections.len() < 2048 || self.connections.contains_key(&id) {
                    self.connections.insert(id, [rx, tx]);
                }
            } else {
                self.traffic.insert(pid.into(), [rx, tx]);
            }
        }
    }
}

#[test]
fn network_is_scoped_and_cumulative() {
    let mut launch = Launch::default();
    for bytes in [7, 12] {
        launch.network(
            &format!(
                "agent.42,{bytes},5,\ntcp4 a<->b,{bytes},5,\nother.43,30,10,\ntcp4 a<->c,30,10,"
            ),
            &["42"],
        );
    }
    assert_eq!(launch.connections.len(), 1);
    assert_eq!(launch.traffic.len(), 1);
    assert_eq!(launch.connections["42 tcp4 a<->b"], [12, 5]);
}
