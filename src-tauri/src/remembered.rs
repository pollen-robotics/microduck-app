//! The robots this phone knows, across launches.
//!
//! `app-path-design.md` §8.2 is prescriptive about this and the rules are not
//! interchangeable:
//!
//! **Store the serial as the key.** It is the only handle that survives both a
//! rename and a change of Bluetooth address — and the address moving is not
//! hypothetical (§8.6 watched it move fifteen times on one board with no
//! reflash). A robot remembered by anything else eventually points at nothing,
//! or worse, at somebody else's robot.
//!
//! **Store the address too, as the fast path.** It is how a sighting is matched
//! to a known robot before anything connects. But it is a *cache*: it dies with
//! the adapter's address, and the serial is what re-establishes which robot it
//! meant.
//!
//! So the address (or, when it has moved, the name) is how we try, and the
//! serial is how we check — in `commands::system_info`, the first moment the
//! robot says who it is. Getting that backwards would silently adopt whichever
//! robot answers at a remembered address, which on a shelf of three is a real
//! thing to do to somebody.

use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::link::Advertised;

/// A robot this phone has connected to.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Remembered {
    /// The SoC serial. `None` from a robot that has none to report, which
    /// leaves the address as the only handle and is worth knowing about — it
    /// means a moved address loses the robot.
    pub serial: Option<String>,
    /// Where its radio was last heard. A cache, not the identity.
    pub address: String,
    /// What it was called, so the app can name it before it has connected.
    pub name: String,
    /// The IPv4 its last advertisement carried, `None` when it had no network.
    /// A cache like the address: whatever answers there is checked by serial
    /// before it is trusted.
    #[serde(default)]
    pub ipv4: Option<String>,
    /// Unix seconds of the last time it said who it was. Orders the list, most
    /// recent first, which is the robot somebody most likely wants.
    #[serde(default)]
    pub last_used: u64,
    /// The PIN it last accepted, so opening it again is one tap. `None` for a
    /// robot remembered before PINs were asked for, which is asked once more.
    ///
    /// Kept in the app's own data directory in the clear, like a saved wifi
    /// password in a config file: what it protects is a robot in the same
    /// room, and anyone who can read this file can already reach this phone.
    #[serde(default)]
    pub pin: Option<String>,
}

impl Remembered {
    fn same_robot(&self, other: &Remembered) -> bool {
        match (&self.serial, &other.serial) {
            (Some(a), Some(b)) => a == b,
            // Without a serial on both sides the address is all there is.
            _ => self.address == other.address,
        }
    }
}

/// A known robot, and whether this sweep heard it.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Sighting {
    pub robot: Remembered,
    pub seen: Option<Advertised>,
    /// Here, and connected to something else: `seen` is `None`, since there is
    /// nothing to connect to.
    pub in_use: bool,
}

/// One sweep, sorted: the robots this phone knows, and the ones it does not.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Nearby {
    pub known: Vec<Sighting>,
    /// Robots heard that match no known one — the ones to set up.
    pub new: Vec<Advertised>,
}

pub fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn dir(app: &AppHandle) -> Option<PathBuf> {
    let dir = app.path().app_data_dir().ok()?;
    std::fs::create_dir_all(&dir).ok()?;
    Some(dir)
}

/// Every known robot, most recently used first.
///
/// An unreadable file is treated as no file rather than as an error to report:
/// the recovery is setting the robot up again, which finds it already set up
/// and skips straight through.
pub fn load(app: &AppHandle) -> Vec<Remembered> {
    let Some(dir) = dir(app) else {
        return Vec::new();
    };
    let mut robots: Vec<Remembered> = std::fs::read_to_string(dir.join("robots.json"))
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default();
    // The single robot an earlier version remembered, carried over once.
    let legacy = dir.join("robot.json");
    if let Some(old) = std::fs::read_to_string(&legacy)
        .ok()
        .and_then(|text| serde_json::from_str::<Remembered>(&text).ok())
    {
        robots = upserted(robots, old);
        write(app, &robots);
        let _ = std::fs::remove_file(legacy);
    }
    robots.sort_by_key(|r| std::cmp::Reverse(r.last_used));
    robots
}

fn write(app: &AppHandle, robots: &[Remembered]) {
    let Some(dir) = dir(app) else { return };
    if let Ok(text) = serde_json::to_string_pretty(robots) {
        let _ = std::fs::write(dir.join("robots.json"), text);
    }
}

/// Add a robot, or bring the one it is up to date.
pub fn upsert(app: &AppHandle, robot: Remembered) {
    let robots = upserted(load(app), robot);
    write(app, &robots);
}

/// Note what a sweep heard about known robots: where their radio is now and
/// which IPv4 they carry. Both are caches, so writing them from a sighting is
/// safe — the serial is checked before either is relied on.
pub fn note(app: &AppHandle, nearby: &Nearby) {
    let mut robots = load(app);
    let mut changed = false;
    for sighting in &nearby.known {
        let Some(seen) = &sighting.seen else { continue };
        if let Some(r) = robots.iter_mut().find(|r| r.same_robot(&sighting.robot)) {
            // A connected robot is not advertising at this address, so its
            // missing IPv4 says nothing — keep the one already known.
            let ipv4 = if seen.connected && seen.ipv4.is_none() {
                r.ipv4.clone()
            } else {
                seen.ipv4.clone()
            };
            if r.ipv4 != ipv4 || r.address != seen.address {
                r.ipv4 = ipv4;
                r.address = seen.address.clone();
                changed = true;
            }
        }
    }
    if changed {
        write(app, &robots);
    }
}

/// The PIN a known robot last accepted.
pub fn pin_of(app: &AppHandle, serial: Option<&str>, address: &str) -> Option<String> {
    let wanted = Remembered {
        serial: serial.map(str::to_owned),
        address: address.to_owned(),
        name: String::new(),
        ipv4: None,
        last_used: 0,
        pin: None,
    };
    load(app)
        .into_iter()
        .find(|r| r.same_robot(&wanted))
        .and_then(|r| r.pin)
}

/// Stop knowing a robot. Does not touch the robot itself.
pub fn forget(app: &AppHandle, serial: Option<&str>, address: &str) {
    let gone = Remembered {
        serial: serial.map(str::to_owned),
        address: address.to_owned(),
        name: String::new(),
        ipv4: None,
        last_used: 0,
        pin: None,
    };
    let robots: Vec<Remembered> = load(app)
        .into_iter()
        .filter(|r| !r.same_robot(&gone))
        .collect();
    write(app, &robots);
}

fn upserted(mut robots: Vec<Remembered>, robot: Remembered) -> Vec<Remembered> {
    match robots.iter_mut().find(|r| r.same_robot(&robot)) {
        Some(existing) => {
            let ipv4 = robot.ipv4.clone().or(existing.ipv4.take());
            let pin = robot.pin.clone().or(existing.pin.take());
            *existing = Remembered { ipv4, pin, ..robot };
        }
        None => robots.push(robot),
    }
    robots
}

/// Is this advertisement one of ours? The advertised service is the evidence;
/// the name prefix catches a robot whose advertisement was truncated.
pub fn is_a_robot(seen: &Advertised) -> bool {
    seen.serves_us || seen.name.starts_with("duck-")
}

/// Sort a sweep into the known robots and the new ones.
///
/// **A known robot is matched by its address first, then by its name**, because
/// the address moves (§8.6) and the name only moves when somebody renames it.
/// Neither is proof — both are how to try, and the serial is how to check, when
/// the robot is opened. Each sighting is claimed at most once.
///
/// A robot named in `in_use` is reported so instead of seen: whatever the sweep
/// lists for it is from before something else connected to it.
pub fn sort(known: Vec<Remembered>, seen: Vec<Advertised>, in_use: &[String]) -> Nearby {
    let mut left: Vec<Advertised> = seen.into_iter().filter(is_a_robot).collect();
    let mut found: Vec<Option<Advertised>> = known
        .iter()
        .map(|robot| {
            let at = left.iter().position(|s| s.address == robot.address)?;
            Some(left.remove(at))
        })
        .collect();
    for (robot, seen) in known.iter().zip(found.iter_mut()) {
        if seen.is_none() && !robot.name.is_empty() {
            if let Some(at) = left.iter().position(|s| s.name == robot.name) {
                *seen = Some(left.remove(at));
            }
        }
    }
    // **One robot can be heard twice in one sweep.** While this app holds a
    // connection, the peripheral it is connected to is listed under its usual
    // address, and the robot keeps advertising from a second one — so the same
    // robot comes back as two devices, and the second, unclaimed, would read
    // as a new robot. A leftover with a known robot's name, or with the IPv4
    // its sighting carries, is that robot again: drop it, keeping what it adds
    // (the connected listing has no advertisement, so no IPv4).
    for (robot, seen) in known.iter().zip(found.iter_mut()) {
        let Some(seen) = seen else { continue };
        left.retain(|other| {
            let same = (!robot.name.is_empty() && other.name == robot.name)
                || (other.ipv4.is_some() && other.ipv4 == seen.ipv4);
            if same && seen.ipv4.is_none() {
                seen.ipv4 = other.ipv4.clone();
            }
            !same
        });
    }
    // The same echo among the robots nobody knows yet: two sightings with one
    // name are one robot, and the one this computer is connected to is the one
    // that can be opened — the other is the advertisement `btd` makes while
    // busy, which refuses connections and would leave a tap connecting for
    // minutes. Robots are named `duck-` plus their serial until renamed, so
    // two robots sharing a name is the unlikely reading.
    left.sort_by_key(|s| !s.connected);
    let mut kept: Vec<Advertised> = Vec::new();
    for s in left {
        match kept
            .iter_mut()
            .find(|k| !k.name.is_empty() && k.name == s.name)
        {
            Some(k) => {
                if k.ipv4.is_none() {
                    k.ipv4 = s.ipv4;
                }
            }
            None => kept.push(s),
        }
    }
    let mut left = kept;
    // Robots with no network first — those are the ones waiting to be set up —
    // then the strongest signal, which is most likely the one in front of you.
    left.sort_by_key(|s| {
        (
            s.ipv4.is_some(),
            std::cmp::Reverse(s.rssi.unwrap_or(i16::MIN)),
        )
    });
    // Connected and still without one: the robot is not advertising at this
    // address while it is connected, so its last known IPv4 is the better
    // guess than "no wifi". Only then — unconnected, the advertisement is
    // the robot speaking now, and no IPv4 in it means no network.
    for (robot, seen) in known.iter().zip(found.iter_mut()) {
        if let Some(seen) = seen {
            if seen.connected && seen.ipv4.is_none() {
                seen.ipv4 = robot.ipv4.clone();
            }
        }
    }
    Nearby {
        known: known
            .into_iter()
            .zip(found)
            .map(|(robot, seen)| {
                let in_use = in_use.contains(&robot.name);
                Sighting {
                    robot,
                    seen: seen.filter(|_| !in_use),
                    in_use,
                }
            })
            .collect(),
        new: left,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn robot(serial: &str, address: &str, name: &str) -> Remembered {
        Remembered {
            serial: Some(serial.into()),
            address: address.into(),
            name: name.into(),
            ipv4: None,
            last_used: 0,
            pin: None,
        }
    }

    fn heard(address: &str, name: &str, ipv4: Option<&str>, rssi: i16) -> Advertised {
        Advertised {
            busy: false,
            extended: false,
            address: address.into(),
            name: name.into(),
            rssi: Some(rssi),
            serves_us: true,
            bonded: false,
            ipv4: ipv4.map(str::to_owned),
            connected: false,
        }
    }

    #[test]
    fn a_known_robot_is_found_at_its_address() {
        let nearby = sort(
            vec![robot("s1", "AA", "kitchen")],
            vec![heard("AA", "kitchen", Some("10.0.0.5"), -50)],
            &[],
        );
        assert_eq!(nearby.known[0].seen.as_ref().unwrap().address, "AA");
        assert!(nearby.new.is_empty());
    }

    /// The address moving is the case §8.6 measured. The name is how it is
    /// found again; the serial check on opening is what makes that safe.
    #[test]
    fn a_known_robot_whose_address_moved_is_found_by_name() {
        let nearby = sort(
            vec![robot("s1", "AA", "kitchen")],
            vec![heard("BB", "kitchen", None, -50)],
            &[],
        );
        assert_eq!(nearby.known[0].seen.as_ref().unwrap().address, "BB");
        assert!(nearby.new.is_empty());
    }

    #[test]
    fn a_robot_nobody_knows_is_new() {
        let nearby = sort(
            vec![robot("s1", "AA", "kitchen")],
            vec![heard("CC", "duck-c51b", None, -60)],
            &[],
        );
        assert!(nearby.known[0].seen.is_none());
        assert_eq!(nearby.new.len(), 1);
    }

    #[test]
    fn a_robot_in_use_is_not_offered_at_its_old_listing() {
        let nearby = sort(
            vec![robot("s1", "AA", "kitchen"), robot("s2", "BB", "pantry")],
            vec![
                heard("AA", "kitchen", None, -50),
                heard("BB", "pantry", None, -50),
            ],
            &["kitchen".to_owned()],
        );
        assert!(nearby.known[0].in_use && nearby.known[0].seen.is_none());
        assert!(!nearby.known[1].in_use && nearby.known[1].seen.is_some());
        assert!(nearby.new.is_empty());
    }

    /// One sighting cannot be two robots: an address match claims it before a
    /// name match can.
    #[test]
    fn a_sighting_is_claimed_once() {
        let nearby = sort(
            vec![robot("s1", "AA", "duck"), robot("s2", "ZZ", "duck")],
            vec![heard("AA", "duck", None, -50)],
            &[],
        );
        assert!(nearby.known[0].seen.is_some());
        assert!(nearby.known[1].seen.is_none());
    }

    /// Connected and still advertising: the robot is listed at its address
    /// with no advertisement, and again at another with its IPv4. One robot.
    #[test]
    fn a_connected_robot_heard_twice_is_one_known_robot() {
        let nearby = sort(
            vec![robot("s1", "AA", "lavandepierre")],
            vec![
                heard("AA", "lavandepierre", None, -40),
                heard("BB", "lavandepierre", Some("192.168.0.35"), -45),
            ],
            &[],
        );
        let seen = nearby.known[0].seen.as_ref().unwrap();
        assert_eq!(seen.address, "AA");
        assert_eq!(seen.ipv4.as_deref(), Some("192.168.0.35"));
        assert!(nearby.new.is_empty());
    }

    /// Connected to a robot nobody knows yet — forgotten, or mid-setup — and
    /// hearing its busy advertisement too: offer the one that can be opened.
    #[test]
    fn a_new_robot_heard_twice_is_offered_once_at_the_connected_address() {
        let mut connected = heard("AA", "lavandepierre", None, -50);
        connected.connected = true;
        let nearby = sort(
            vec![],
            vec![
                heard("BB", "lavandepierre", Some("192.168.0.35"), -40),
                connected,
            ],
            &[],
        );
        assert_eq!(nearby.new.len(), 1);
        assert_eq!(nearby.new[0].address, "AA");
        assert_eq!(nearby.new[0].ipv4.as_deref(), Some("192.168.0.35"));
    }

    #[test]
    fn a_connected_robot_without_an_advertisement_keeps_its_last_address() {
        let mut known = robot("s1", "AA", "kitchen");
        known.ipv4 = Some("10.0.0.5".into());
        let mut here = heard("AA", "kitchen", None, -50);
        here.connected = true;
        let nearby = sort(vec![known], vec![here], &[]);
        assert_eq!(
            nearby.known[0].seen.as_ref().unwrap().ipv4.as_deref(),
            Some("10.0.0.5")
        );
    }

    /// Not connected, the advertisement is the robot now: no address in it
    /// is no network, whatever was known before.
    #[test]
    fn an_unconnected_robot_without_an_address_has_no_network() {
        let mut known = robot("s1", "AA", "kitchen");
        known.ipv4 = Some("10.0.0.5".into());
        let nearby = sort(vec![known], vec![heard("AA", "kitchen", None, -50)], &[]);
        assert!(nearby.known[0].seen.as_ref().unwrap().ipv4.is_none());
    }

    #[test]
    fn new_robots_without_a_network_come_first_then_the_closest() {
        let nearby = sort(
            vec![],
            vec![
                heard("A", "duck-a", Some("10.0.0.2"), -40),
                heard("B", "duck-b", None, -80),
                heard("C", "duck-c", None, -45),
            ],
            &[],
        );
        let order: Vec<&str> = nearby.new.iter().map(|s| s.address.as_str()).collect();
        assert_eq!(order, ["C", "B", "A"]);
    }

    #[test]
    fn earbuds_are_not_robots() {
        let mut buds = heard("E", "AirPods", None, -30);
        buds.serves_us = false;
        assert!(sort(vec![], vec![buds], &[]).new.is_empty());
    }

    #[test]
    fn an_upsert_keeps_the_last_ipv4_it_knew() {
        let mut first = robot("s1", "AA", "kitchen");
        first.ipv4 = Some("10.0.0.5".into());
        let renamed = robot("s1", "AA", "pantry");
        let robots = upserted(vec![first], renamed);
        assert_eq!(robots.len(), 1);
        assert_eq!(robots[0].name, "pantry");
        assert_eq!(robots[0].ipv4.as_deref(), Some("10.0.0.5"));
    }
}
