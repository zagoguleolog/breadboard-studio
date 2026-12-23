import type { JsonValue, PinMeta } from '@breadboard-studio/schema';
import { holeAddress, parseAddress } from './address.js';
import { buildConnectivity, pinKey, resolveAddressKey, voltageName, type Connectivity, type Net } from './connectivity.js';
import { rectsOverlap, segmentIntersectsRect } from './geometry.js';
import { groupHoles, type DesignModel, type PlacedComponent, type PlacedPin } from './model.js';
import type { RuleResult } from './results.js';

type R = RuleResult;

function res(severity: R['severity'], code: string, category: R['category'], message: string, objects: string[], extra: Partial<R> = {}): R {
  return { severity, code, category, message, objects, blocking: false, ...extra };
}

function numOrNull(v: JsonValue | undefined): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

interface PinRef {
  pc: PlacedComponent;
  pin: PlacedPin;
  key: string;
}

function pinsOfNet(model: DesignModel, net: Net): PinRef[] {
  const out: PinRef[] = [];
  for (const key of net.pins) {
    const parsed = parseAddress(key)!;
    const pc = model.components.get(parsed.owner)!;
    const pin = pc.pins.find((p) => p.name === parsed.name)!;
    out.push({ pc, pin, key });
  }
  return out;
}

/**
 * A supply and a ground that reach each other only through passives. That is a
 * load, not a short, and the useful thing to report is how much current it draws:
 * a 220 Ω across 3V3 is 15 mA and fine, 10 Ω is 330 mA and is going to cook
 * something. Anything the marking cannot tell us stays `needs_review` rather than
 * being given an invented number.
 */
function loadThroughPassives(model: DesignModel, conn: Connectivity, net: Net, powers: PinRef[], grounds: PinRef[]): R[] {
  const onNet = conn.conducted.filter((path) => model.components.has(path.componentId) && net.pins.includes(pinKey(path.componentId, path.pins[0])));
  if (!onNet.length) return [];

  const supply = powers.map((p) => p.pin.meta.voltage_v).filter((v): v is number => typeof v === 'number');
  const volts = supply.length ? Math.max(...supply) : null;
  const objects = [...new Set([...powers, ...grounds].map((p) => p.pc.instance.id)), ...onNet.map((p) => p.componentId)];
  const endpoints = [...powers, ...grounds].map((p) => p.key);
  const named = onNet.map((p) => p.componentId).join(', ');

  // In series the current is set by the total; in parallel by the smallest. A
  // single passive is the common case and both agree there, so v0.2 reports the
  // series sum and says so rather than pretending to solve the network.
  const ohms = onNet.reduce<number | null>((sum, p) => (sum === null || p.ohms === null ? null : sum + p.ohms), 0);
  if (volts === null || ohms === null) {
    return [
      res('needs_review', 'passive_load_unknown', 'evidence', `Power and ground are connected through ${named}, but the ${volts === null ? 'supply voltage' : 'resistance'} is unknown, so the current cannot be estimated`, objects, {
        endpoints,
        suggestion: 'Enter the resistance in the component parameters (e.g. 220 or 4.7k), or check the supply voltage.'
      })
    ];
  }
  if (ohms === 0) {
    return [
      res('error', 'power_ground_short', 'net', `Power and ground are connected through ${named}, but the resistance is 0 Ω, which is effectively a direct short`, objects, { endpoints, suggestion: 'Use a resistor with a non-zero value.' })
    ];
  }
  const mA = (volts / ohms) * 1000;
  const detail = `Power and ground are connected through ${named}: ${voltageName(volts)} / ${ohms} Ω ≈ ${mA.toFixed(mA < 10 ? 1 : 0)} mA`;
  // 100 mA is not a datasheet limit, it is the point where a breadboard build is
  // usually a mistake rather than a design; the message says so.
  if (mA > 100) {
    return [res('warning', 'passive_load_excessive', 'net', `${detail}, which is high for a breadboard supply; confirm this is intentional`, objects, { endpoints, suggestion: 'Increase the resistance, or check the current ratings of the supply and the component.' })];
  }
  return [res('info', 'passive_load', 'net', detail, objects, { endpoints })];
}

/**
 * A diode is a hard supply short only when its anode is directly on a supply
 * node and its cathode is directly on ground. `full` also includes resistors,
 * so using only its roots would mistake a series current-limiting resistor for
 * a short (and would miss a diode that is in parallel with one).
 */
function isHardForwardDiodeShort(conn: Connectivity, path: { componentId: string; kind: string; pins: [string, string] }, powers: PinRef[], grounds: PinRef[]): boolean {
  if (path.kind !== 'diode') return false;
  const anode = pinKey(path.componentId, path.pins[0]);
  const cathode = pinKey(path.componentId, path.pins[1]);
  if (conn.direct.connected(anode, cathode)) return false;
  return powers.some((p) => conn.direct.connected(anode, p.key)) && grounds.some((g) => conn.direct.connected(cathode, g.key));
}

/**
 * A forward diode across the supply is a short. The per-net rules above cannot
 * see it: a diode joins neither `direct` nor an undirected root, so its two
 * legs are different nets — which is exactly right for node identity, but it
 * leaves "supply → diode → ground" silent. This rule reads the direction
 * instead: the anode side carries a real source and the cathode side a ground.
 * A reverse diode across the supply does not conduct, so it stays silent here,
 * and a diode whose legs a wire bridges is moot (same net) and skipped.
 */
function diodeAcrossSupplies(model: DesignModel, conn: Connectivity): R[] {
  const bridging = new Map<
    string,
    { diodes: string[]; diodePins: string[]; anodePins: PinRef[]; cathodeGrounds: PinRef[] }
  >();
  for (const path of conn.conducted) {
    if (path.kind !== 'diode' || !model.components.has(path.componentId)) continue;
    const a = pinKey(path.componentId, path.pins[0]);
    const b = pinKey(path.componentId, path.pins[1]);
    const anodeRoot = conn.full.find(a);
    const cathodeRoot = conn.full.find(b);
    const anodeNet = conn.netByRoot.get(anodeRoot);
    const cathodeNet = conn.netByRoot.get(cathodeRoot);
    if (!anodeNet || !cathodeNet) continue;
    const anodePins = pinsOfNet(model, anodeNet).filter(
      (p) => p.pin.meta.role === 'power_out' && typeof p.pin.meta.voltage_v === 'number'
    );
    const cathodeGrounds = pinsOfNet(model, cathodeNet).filter((p) => p.pin.meta.role === 'ground');
    if (!anodePins.length || !cathodeGrounds.length) continue;
    if (!isHardForwardDiodeShort(conn, path, anodePins, cathodeGrounds)) continue;
    const key = `${anodeRoot}|${cathodeRoot}`;
    const entry = bridging.get(key);
    if (entry) {
      entry.diodes.push(path.componentId);
      entry.diodePins.push(a, b);
    } else bridging.set(key, { diodes: [path.componentId], diodePins: [a, b], anodePins, cathodeGrounds });
  }
  const results: R[] = [];
  for (const { diodes, diodePins, anodePins, cathodeGrounds } of bridging.values()) {
    const named = [...new Set(diodes)].join(', ');
    results.push(
      res(
        'error',
        'power_ground_short',
        'net',
        `Power and ground are connected through ${named} in the forward direction: the diode conducts, which is effectively a direct short (about 0.7 V drop; current is limited only by the supply and wiring)`,
        [...new Set([...diodes, ...anodePins.map((p) => p.pc.instance.id), ...cathodeGrounds.map((p) => p.pc.instance.id)])],
        {
          endpoints: [...diodePins, ...anodePins.map((p) => p.key), ...cathodeGrounds.map((p) => p.key)],
          suggestion: `A diode across the supply needs a series current-limiting resistor; check the orientation of ${named} (anode → cathode), then remove or rewire it.`
        }
      )
    );
  }
  return results;
}

function isPower(meta: PinMeta): boolean {
  return meta.role === 'power_in' || meta.role === 'power_out';
}

/** Allowed supply range from instance config, falling back to the definition. */
export function supplyRange(pc: PlacedComponent): { min: number; max: number } | null {
  const cfg = pc.resolved.config.supply_voltage_v;
  if (cfg && typeof cfg === 'object' && !Array.isArray(cfg)) {
    const min = numOrNull(cfg.min);
    const max = numOrNull(cfg.max);
    if (min !== null && max !== null) return { min, max };
  }
  return pc.def.electrical.supply_voltage_v ?? null;
}

function sourceCapacity(ref: PinRef): number | null {
  const cfg = ref.pc.resolved.config;
  for (const k of ['supply_3v3_max_ma', 'capacity_ma']) {
    const v = numOrNull(cfg[k]);
    if (v !== null) return v;
  }
  return typeof ref.pin.meta.max_source_ma === 'number' ? ref.pin.meta.max_source_ma : null;
}

/** Effective SDA/SCL pin names (config override, then definition). */
export function i2cPins(pc: PlacedComponent): { sda: string; scl: string } | null {
  const i2c = pc.def.electrical.i2c;
  if (!i2c) return null;
  const cfg = pc.resolved.config;
  const sda = typeof cfg.i2c_sda_pin === 'string' ? cfg.i2c_sda_pin : i2c.sda_pin;
  const scl = typeof cfg.i2c_scl_pin === 'string' ? cfg.i2c_scl_pin : i2c.scl_pin;
  if (!pc.pins.some((p) => p.name === sda) || !pc.pins.some((p) => p.name === scl)) return null;
  return { sda, scl };
}

export interface I2cBus {
  /** 0 = the default bus (definition or config.i2c_sda_pin/scl), ≥1 = config.i2c_buses[index-1]. */
  index: number;
  sda: string;
  scl: string;
}

/** Every I²C bus a host exposes: the default pair plus any extra pairs declared in `config.i2c_buses`. */
export function i2cBuses(pc: PlacedComponent): I2cBus[] {
  const first = i2cPins(pc);
  if (!first) return [];
  const buses: I2cBus[] = [{ index: 0, sda: first.sda, scl: first.scl }];
  const extra = pc.resolved.config.i2c_buses;
  if (Array.isArray(extra)) {
    for (const [i, raw] of extra.entries()) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
      const sda = (raw as Record<string, unknown>).sda;
      const scl = (raw as Record<string, unknown>).scl;
      if (typeof sda !== 'string' || typeof scl !== 'string') continue;
      if (!pc.pins.some((p) => p.name === sda) || !pc.pins.some((p) => p.name === scl)) continue;
      buses.push({ index: i + 1, sda, scl });
    }
  }
  return buses;
}

export function busLabel(ctl: PlacedComponent, bus: I2cBus): string {
  return bus.index === 0 ? ctl.instance.id : `${ctl.instance.id} bus ${bus.index + 1} (${bus.sda}/${bus.scl})`;
}

/** Effective I²C address from config (explicit null = unknown) or the catalog default. */
export function i2cAddress(pc: PlacedComponent): number | null {
  const cfg = pc.resolved.config;
  // An explicit null in config means "unknown" and overrides the catalog default.
  if ('i2c_address' in cfg) return numOrNull(cfg.i2c_address);
  return pc.def.electrical.i2c?.address_default ?? null;
}

function hex(n: number): string {
  return `0x${n.toString(16).toUpperCase().padStart(2, '0')}`;
}

export interface CheckOutput {
  results: R[];
  connectivity: Connectivity;
}

/** Run every rule on a built model. Model issues (structural) are included. */
export function checkModel(model: DesignModel): CheckOutput {
  const conn = buildConnectivity(model);
  const results: R[] = [...model.issues];
  const comps = [...model.components.values()];

  // ------------------------------------------------------------ placement
  for (let i = 0; i < comps.length; i++) {
    for (let j = i + 1; j < comps.length; j++) {
      const a = comps[i]!;
      const b = comps[j]!;
      if (!rectsOverlap(a.footprint, b.footprint, 200)) continue;
      const zOverlap = a.zRange[0] < b.zRange[1] && b.zRange[0] < a.zRange[1];
      if (!zOverlap) continue;
      results.push(
        res('error', 'body_collision', 'placement', `Bodies of components ${a.instance.id} and ${b.instance.id} overlap at the same height`, [a.instance.id, b.instance.id], {
          blocking: true,
          suggestion: 'Move one of the components, or mount it upright.'
        })
      );
    }
  }

  for (const pc of comps) {
    const inserted = pc.pins.filter((p) => p.hole);
    const byRoot = new Map<string, PlacedPin[]>();
    for (const p of inserted) {
      const root = conn.boardOnly.find(pinKey(pc.instance.id, p.name));
      byRoot.set(root, [...(byRoot.get(root) ?? []), p]);
    }
    const internal = pc.def.internal_nets ?? [];
    for (const pins of byRoot.values()) {
      if (pins.length < 2) continue;
      const names = pins.map((p) => p.name);
      const tied = internal.some((g) => names.every((n) => g.includes(n)));
      if (tied) continue;
      const first = pins[0]!.hole!;
      const pb = model.boards.get(first.board_id)!;
      const kind = pb.resolved.holes.get(first.hole)!.kind;
      results.push(
        res('error', 'pins_shorted_by_board', 'placement', `Pins ${names.join(', ')} of component ${pc.instance.id} are in the same connected group (${kind === 'rail' ? 'power rail' : 'five-hole column'}) and are shorted by the board`, [pc.instance.id], {
          endpoints: pins.map((p) => holeAddress(p.hole!.board_id, p.hole!.hole)),
          suggestion: 'Rotate by 90° so the pins span different columns, or move the component off the power rail.'
        })
      );
    }
  }

  // ------------------------------------------------------------ wires
  for (const w of model.wires.values()) {
    if (!w.from || !w.to) continue;
    const endpointOwners = new Set<string>();
    for (const ep of [w.from, w.to]) {
      if (ep.kind === 'terminal') endpointOwners.add(ep.component_id);
      else {
        // Components with a pin in the same hole group own this wire end.
        for (const h of groupHoles(model, ep.address)) {
          const st = model.holes.get(h);
          if (st?.status === 'occupied' && st.component_id) endpointOwners.add(st.component_id);
        }
      }
    }
    const crossed: string[] = [];
    for (const pc of comps) {
      if (endpointOwners.has(pc.instance.id)) continue;
      if (pc.resolved.orientation === 'upright' && pc.resolved.body.height_um > 0) {
        // upright modules are thin; only the strip matters
      }
      for (let i = 1; i < w.points.length; i++) {
        if (segmentIntersectsRect(w.points[i - 1]!, w.points[i]!, pc.footprint)) {
          crossed.push(pc.instance.id);
          break;
        }
      }
    }
    if (crossed.length) {
      if (w.instance.route === 'flat') {
        results.push(
          res('warning', 'wire_crosses_body', 'wire', `Rigid jumper ${w.instance.id} is routed through the body of component(s) ${crossed.join(', ')}`, [w.instance.id, ...crossed], {
            suggestion: 'Switch to a Dupont wire that can pass over components (route = elevated), or move the waypoints to go around. No 3D collision analysis is performed.'
          })
        );
      } else {
        results.push(res('info', 'wire_over_body', 'wire', `Dupont wire ${w.instance.id} passes over component(s) ${crossed.join(', ')} (illustrative; no 3D collision analysis)`, [w.instance.id, ...crossed]));
      }
    }
  }
  for (const c of model.design.constraints) {
    if (c.type !== 'wire_length_max_um') continue;
    for (const w of model.wires.values()) {
      if (c.wire_ids && !c.wire_ids.includes(w.instance.id)) continue;
      if (w.length_um > c.max_um) {
        results.push(
          res('warning', 'wire_too_long', 'wire', `Wire ${w.instance.id} has an estimated length of ${(w.length_um / 1000).toFixed(1)} mm, over the ${(c.max_um / 1000).toFixed(1)} mm limit of constraint ${c.id}`, [w.instance.id, c.id], {
            suggestion: 'The estimate excludes insertion depth and bend allowance.'
          })
        );
      }
    }
  }

  // ------------------------------------------------------------ solder bridges
  for (const b of model.bridges.values()) {
    if (!b.valid) {
      results.push(res('error', 'bridge_bad_endpoint', 'solder_bridge', `Endpoints of solder bridge ${b.instance.id} are not pads on the same perfboard`, [b.instance.id], {
        suggestion: 'Both ends must point to pads on the same board with render.style = perfboard.'
      }));
      continue;
    }
    if (!b.adjacent) {
      results.push(res('warning', 'bridge_non_adjacent', 'solder_bridge', `Solder bridge ${b.instance.id} spans non-adjacent pads and cannot be built physically`, [b.instance.id], {
        endpoints: [b.instance.a, b.instance.b],
        suggestion: 'Only connect two orthogonally adjacent pads (one hole pitch apart).'
      }));
    }
    const dup = (model.design.solder_bridges ?? []).filter((s) => s.id !== b.instance.id).some(
      (s) => (s.a === b.instance.a && s.b === b.instance.b) || (s.a === b.instance.b && s.b === b.instance.a)
    );
    if (dup) {
      results.push(res('error', 'bridge_duplicate', 'solder_bridge', `Another solder bridge already connects the same pair of holes as ${b.instance.id}`, [b.instance.id]));
    }
  }

  // ------------------------------------------------------------ net intents
  const netsByIntent = new Map<string, Net[]>();
  for (const intent of model.design.net_intents) {
    const roots = new Map<string, string[]>();
    for (const ep of intent.endpoints) {
      const key = resolveAddressKey(model, ep);
      if (!key) {
        results.push(res('error', 'unknown_reference', 'schema', `Net intent ${intent.id} (${intent.name}) references a missing endpoint ${ep}`, [intent.id], { endpoints: [ep], blocking: true }));
        continue;
      }
      const r = conn.full.find(key);
      roots.set(r, [...(roots.get(r) ?? []), ep]);
    }
    const groups = [...roots.values()];
    if (groups.length > 1) {
      results.push(
        res('warning', 'net_intent_open', 'net', `Net ${intent.name} (${intent.id}) is not fully connected yet: ${groups.map((g) => `[${g.join(', ')}]`).join(' and ')}`, [intent.id], {
          endpoints: intent.endpoints,
          suggestion: 'Add wires between the hole groups of these endpoints. Declaring an intent does not create wires.'
        })
      );
    }
    for (const r of roots.keys()) {
      const net = conn.netByRoot.get(r);
      if (net) netsByIntent.set(intent.id, [...(netsByIntent.get(intent.id) ?? []), net]);
    }
  }
  for (const net of conn.nets) {
    if (net.intent_ids.length > 1) {
      results.push(
        res('warning', 'net_intent_merged', 'net', `Net intents ${net.intent_ids.join(' and ')} are actually connected into the same net`, net.intent_ids, {
          endpoints: net.pins,
          suggestion: 'Check whether a wire or a shared five-hole column shorts the two nets together.'
        })
      );
    }
  }

  // ------------------------------------------------------------ electrical per net
  const connectedComponents = new Set<string>();
  for (const net of conn.nets) {
    const owners = new Set(net.pins.map((k) => parseAddress(k)!.owner));
    if (owners.size >= 2) for (const o of owners) connectedComponents.add(o);
  }

  for (const net of conn.nets) {
    const pins = pinsOfNet(model, net);
    const grounds = pins.filter((p) => p.pin.meta.role === 'ground');
    const powers = pins.filter((p) => isPower(p.pin.meta));
    // A short is a *node* fact, not a net fact: since a resistor joins two nodes
    // into one net without making them one node, "power and ground on this net"
    // is no longer enough to call it a short. Only power and ground on the same
    // `direct` root are actually touching.
    const sameNode = (a: PinRef, b: PinRef) => conn.direct.connected(a.key, b.key);
    const shortedGrounds = grounds.filter((g) => powers.some((p) => sameNode(g, p)));
    const shortingPowers = powers.filter((p) => grounds.some((g) => sameNode(g, p)));
    if (shortedGrounds.length && shortingPowers.length) {
      // A closed switch or a 0 Ω link on this node merges it just as a wire does,
      // so say that too — otherwise "check your wires" sends the user looking in
      // the wrong place.
      const linked = conn.conducted.filter(
        (p) => p.kind !== 'resistor' && conn.direct.connected(pinKey(p.componentId, p.pins[0]), shortingPowers[0]!.key)
      );
      const links = [...new Set(linked.map((p) => p.componentId))];
      results.push(
        res('error', 'power_ground_short', 'net', `Power and ground are directly shorted: ${shortingPowers.map((p) => p.key).join(', ')} and ${shortedGrounds.map((p) => p.key).join(', ')} are on the same net`, [...new Set([...shortingPowers, ...shortedGrounds].map((p) => p.pc.instance.id))], {
          endpoints: [...shortingPowers, ...shortedGrounds].map((p) => p.key),
          suggestion: links.length
            ? `Check wire endpoints and five-hole column usage. This node also has closed/conducting passive links (${links.join(', ')}) that merge both sides into the same node as well.`
            : 'Check wire endpoints and five-hole column usage.'
        })
      );
    } else if (grounds.length && powers.length) {
      // Joined, but through something. Say how much current that draws, because
      // that is the number which decides whether it is a load or a mistake.
      const diodeShort = conn.conducted.some((path) =>
        net.pins.includes(pinKey(path.componentId, path.pins[0])) &&
        net.pins.includes(pinKey(path.componentId, path.pins[1])) &&
        isHardForwardDiodeShort(conn, path, powers, grounds)
      );
      if (!diodeShort) for (const result of loadThroughPassives(model, conn, net, powers, grounds)) results.push(result);
    }
    const voltages = new Map<number, string[]>();
    for (const p of powers) {
      const v = p.pin.meta.voltage_v;
      if (typeof v === 'number') voltages.set(v, [...(voltages.get(v) ?? []), p.key]);
    }
    // Same reasoning as the short above: two supplies bridged by a resistor are
    // not paralleled, so only voltages that share a node are a hard conflict.
    const clashing = new Map<number, string[]>();
    for (const p of powers) {
      const v = p.pin.meta.voltage_v;
      if (typeof v !== 'number') continue;
      if (!powers.some((q) => q !== p && typeof q.pin.meta.voltage_v === 'number' && q.pin.meta.voltage_v !== v && sameNode(p, q))) continue;
      clashing.set(v, [...(clashing.get(v) ?? []), p.key]);
    }
    if (clashing.size > 1) {
      const desc = [...clashing.entries()].map(([v, keys]) => `${voltageName(v)} (${keys.join(', ')})`).join(' and ');
      results.push(
        res('error', 'voltage_conflict', 'net', `Power pins with different voltages are on the same net: ${desc}`, [...new Set(powers.map((p) => p.pc.instance.id))], {
          endpoints: powers.map((p) => p.key),
          suggestion: 'Different voltage sources cannot be paralleled; check the power wires.'
        })
      );
    }
    // Supply range check for power_in pins fed by a known power_out voltage.
    const sources = powers.filter((p) => p.pin.meta.role === 'power_out' && typeof p.pin.meta.voltage_v === 'number');
    const sinks = powers.filter((p) => p.pin.meta.role === 'power_in');
    if (sources.length && voltages.size === 1) {
      const v = sources[0]!.pin.meta.voltage_v as number;
      for (const s of sinks) {
        const range = supplyRange(s.pc);
        if (!range) {
          results.push(
            res('needs_review', 'supply_range_unknown', 'evidence', `${s.key} is powered from ${voltageName(v)}, but the allowed supply range of this module is unknown`, [s.pc.instance.id], {
              endpoints: [s.key],
              suggestion: 'Check the breakout board documentation and enter the range in config.supply_voltage_v.'
            })
          );
        } else if (v < range.min || v > range.max) {
          results.push(
            res('error', 'supply_out_of_range', 'net', `${s.key} allows ${range.min}–${range.max} V but is connected to ${voltageName(v)}`, [s.pc.instance.id], {
              endpoints: [s.key, ...sources.map((x) => x.key)]
            })
          );
        }
      }
    }
    // Output conflicts: only pins explicitly declared as push-pull outputs count.
    const outs = pins.filter((p) => p.pin.meta.direction === 'out' && p.pin.meta.drive === 'push_pull');
    if (outs.length >= 2) {
      results.push(
        res('error', 'output_conflict', 'interface', `Multiple push-pull outputs are on the same net: ${outs.map((p) => p.key).join(', ')}`, [...new Set(outs.map((p) => p.pc.instance.id))], {
          endpoints: outs.map((p) => p.key),
          suggestion: 'Push-pull outputs cannot be paralleled; open-drain outputs can share a line.'
        })
      );
    }
    // Logic level between signal pins.
    const signals = pins.filter((p) => ['gpio', 'analog', 'i2c_sda', 'i2c_scl', 'signal_in', 'signal_out'].includes(p.pin.meta.role));
    if (signals.length >= 2) {
      const levels = new Map<number, string[]>();
      const unknown: string[] = [];
      for (const p of signals) {
        const lv = p.pin.meta.io_voltage_v;
        if (typeof lv === 'number') levels.set(lv, [...(levels.get(lv) ?? []), p.key]);
        else {
          const supply = numOrNull(p.pc.resolved.config.supply_v);
          if (supply !== null) levels.set(supply, [...(levels.get(supply) ?? []), p.key]);
          else unknown.push(p.key);
        }
      }
      if (levels.size > 1) {
        results.push(
          res('warning', 'level_mismatch', 'interface', `Signal logic levels differ: ${[...levels.entries()].map(([v, k]) => `${voltageName(v)} (${k.join(', ')})`).join(' and ')}`, [...new Set(signals.map((p) => p.pc.instance.id))], {
            endpoints: signals.map((p) => p.key),
            suggestion: 'Confirm both sides are level-compatible; add a level shifter if needed.'
          })
        );
      }
      if (unknown.length && levels.size) {
        results.push(
          res('needs_review', 'io_level_unknown', 'evidence', `Signal level of ${unknown.join(', ')} is unknown (it depends on the module supply), so compatibility with ${[...levels.values()].flat().join(', ')} cannot be determined`, [...new Set(signals.map((p) => p.pc.instance.id))], {
            endpoints: signals.map((p) => p.key),
            suggestion: 'Enter the actual supply voltage (supply_v) in the module config.'
          })
        );
      }
    }
    // Power budget per supply net.
    if (sources.length && !grounds.length) {
      const consumers = [...new Set(sinks.map((s) => s.pc))];
      if (consumers.length) {
        let capacity: number | null = null;
        for (const s of sources) {
          const c = sourceCapacity(s);
          if (c !== null) capacity = capacity === null ? c : Math.max(capacity, c);
        }
        let typical = 0;
        let peak = 0;
        const unknownTypical: string[] = [];
        const unknownPeak: string[] = [];
        for (const c of consumers) {
          const cur = c.def.electrical.supply_current_ma;
          if (cur && typeof cur.typical === 'number') typical += cur.typical;
          else unknownTypical.push(c.instance.id);
          if (cur && typeof cur.peak === 'number') peak += cur.peak;
          else if (cur && typeof cur.typical === 'number') {
            peak += cur.typical;
            unknownPeak.push(c.instance.id);
          } else unknownPeak.push(c.instance.id);
        }
        const srcDesc = sources.map((s) => s.key).join(', ');
        const objs = [...new Set([...sources.map((s) => s.pc.instance.id), ...consumers.map((c) => c.instance.id)])];
        const budget = `typical total ≥ ${typical.toFixed(1)} mA${unknownTypical.length ? ` (typical current unknown for ${unknownTypical.join(', ')})` : ''}, peak${unknownPeak.length ? ` unknown (${unknownPeak.join(', ')})` : ` ≥ ${peak.toFixed(1)} mA`}`;
        if (capacity === null) {
          results.push(
            res('needs_review', 'power_capacity_unknown', 'evidence', `Output capacity of supply ${srcDesc} is unknown; load: ${budget}`, objs, {
              endpoints: sources.map((s) => s.key),
              suggestion: 'Enter the measured or datasheet output capacity in the power supply or controller config (e.g. capacity_ma, supply_3v3_max_ma).'
            })
          );
        } else if (typical > capacity) {
          results.push(res('error', 'power_budget_exceeded', 'net', `Supply ${srcDesc} capacity of ${capacity} mA is below the total typical load of ${typical.toFixed(1)} mA`, objs, { endpoints: sources.map((s) => s.key) }));
        } else if (unknownPeak.length || unknownTypical.length) {
          results.push(
            res('needs_review', 'power_peak_unknown', 'evidence', `Supply ${srcDesc} capacity is ${capacity} mA; ${budget}. Peak and unknown values are unverified, so the supply cannot be judged sufficient`, objs, {
              endpoints: sources.map((s) => s.key),
              suggestion: 'Look up startup and peak current in the datasheets and leave some margin.'
            })
          );
        } else if (peak > capacity) {
          results.push(res('warning', 'power_peak_exceeded', 'net', `Supply ${srcDesc} capacity of ${capacity} mA is below the total peak load of ${peak.toFixed(1)} mA`, objs, { endpoints: sources.map((s) => s.key) }));
        } else {
          results.push(res('info', 'power_budget_within_datasheet', 'net', `Supply ${srcDesc} capacity is ${capacity} mA; load: ${budget}. This compares datasheet values, not measurements`, objs, { endpoints: sources.map((s) => s.key) }));
        }
      }
    }
  }

  // A forward diode across the supply is a short, but the per-net rules cannot
  // see it: the diode joins neither `direct` nor an undirected root, so its two
  // legs are different nets. This reads the direction instead.
  for (const result of diodeAcrossSupplies(model, conn)) results.push(result);

  // ------------------------------------------------------------ per component power / ground
  const groundNets = new Map<string, Set<string>>(); // component -> roots of its ground pins
  for (const pc of comps) {
    if (!connectedComponents.has(pc.instance.id)) continue;
    for (const p of pc.pins) {
      if (p.meta.role === 'ground') {
        const root = conn.full.find(pinKey(pc.instance.id, p.name));
        groundNets.set(pc.instance.id, new Set([...(groundNets.get(pc.instance.id) ?? []), root]));
      }
    }
    const powerIns = pc.pins.filter((p) => p.meta.role === 'power_in');
    const isSource = pc.pins.some((p) => p.meta.role === 'power_out');
    if (powerIns.length && !isSource) {
      const fed = powerIns.some((p) => {
        const net = conn.netByRoot.get(conn.full.find(pinKey(pc.instance.id, p.name)));
        return net ? pinsOfNet(model, net).some((x) => x.pin.meta.role === 'power_out') : false;
      });
      if (!fed) {
        results.push(
          res('warning', 'power_in_unconnected', 'net', `Component ${pc.instance.id} has signal wires, but its power pins (${powerIns.map((p) => p.name).join(', ')}) are not connected to any power output`, [pc.instance.id], {
            endpoints: powerIns.map((p) => pinKey(pc.instance.id, p.name))
          })
        );
      }
    }
  }
  if (groundNets.size >= 2) {
    const allRoots = new Set<string>();
    for (const s of groundNets.values()) for (const r of s) allRoots.add(r);
    if (allRoots.size > 1) {
      results.push(
        res('warning', 'no_common_ground', 'net', `Connected components do not share a common ground: GND of ${[...groundNets.keys()].join(', ')} is split across ${allRoots.size} nets`, [...groundNets.keys()], {
          suggestion: 'Wire all GND pins to the same power rail or net.'
        })
      );
    }
  }

  // ------------------------------------------------------------ isolate constraints
  for (const c of model.design.constraints) {
    if (c.type !== 'isolate') continue;
    const ka = resolveAddressKey(model, c.a);
    const kb = resolveAddressKey(model, c.b);
    if (!ka || !kb) {
      results.push(res('error', 'unknown_reference', 'schema', `Constraint ${c.id} references a missing endpoint ${!ka ? c.a : c.b}`, [c.id], { blocking: true }));
      continue;
    }
    if (conn.full.connected(ka, kb)) {
      results.push(res('error', 'isolation_violated', 'net', `Constraint ${c.id} requires ${c.a} and ${c.b} to be isolated, but they are connected`, [c.id], { endpoints: [c.a, c.b] }));
    }
  }

  // ------------------------------------------------------------ programs / simulation launch config
  const design = model.design;
  const componentExists = (id: string) => design.components.some((c) => c.id === id);
  for (const program of design.programs ?? []) {
    if (!componentExists(program.target_component_id)) {
      results.push(res('error', 'program_target_missing', 'schema', `Program ${program.id} (${program.name}) targets a missing component ${program.target_component_id}`, [program.id], { blocking: true, suggestion: 'Point the program at an existing controller instance, or remove the program.' }));
      continue;
    }
    const target = model.components.get(program.target_component_id);
    if (!target) continue; // unknown model already reported
    if (!target.def.simulation?.driver) {
      results.push(res('warning', 'program_target_unsupported', 'interface', `Program ${program.id} target ${target.instance.id} (${target.def.name}) has no simulation driver; the code is saved with the project but cannot run`, [program.id, target.instance.id], { suggestion: 'Choose a controller definition with simulation.driver, or add a simulation field to this definition.' }));
    }
    if (target.def.category !== 'mcu') {
      results.push(res('warning', 'program_target_not_controller', 'interface', `Program ${program.id} target ${target.instance.id} (${target.def.name}) is not a controller`, [program.id, target.instance.id], { suggestion: 'Programs should target an MCU board instance.' }));
    }
  }
  const sim = design.simulation;
  if (sim?.active_program_id !== undefined && !(design.programs ?? []).some((p) => p.id === sim.active_program_id)) {
    results.push(res('error', 'simulation_program_missing', 'schema', `Simulation startup program ${sim.active_program_id} does not exist`, ['simulation'], { blocking: true, suggestion: 'Choose an existing program, or clear simulation.active_program_id.' }));
  }
  for (const id of sim?.usb_powered_components ?? []) {
    if (!componentExists(id)) results.push(res('error', 'unknown_reference', 'schema', `Simulation setting usb_powered_components references a missing component ${id}`, ['simulation'], { blocking: true }));
  }

  // ------------------------------------------------------------ I2C buses
  const controllers = comps.filter((pc) => pc.def.category === 'mcu' && i2cPins(pc));
  const devices = comps.filter((pc) => pc.def.category !== 'mcu' && i2cPins(pc));
  const buses: { controller: PlacedComponent; bus: I2cBus; label: string; sdaRoot: string; sclRoot: string; devices: PlacedComponent[] }[] = [];
  for (const ctl of controllers) {
    const declared = i2cBuses(ctl);
    const rawExtra = ctl.resolved.config.i2c_buses;
    if (Array.isArray(rawExtra) && rawExtra.length !== declared.length - 1) {
      results.push(res('warning', 'i2c_bus_config_invalid', 'interface', `${ctl.instance.id}: an entry in config.i2c_buses references a missing pin and was ignored`, [ctl.instance.id], { suggestion: 'Each bus needs {sda, scl} with two existing pin names.' }));
    }
    const maxBuses = ctl.def.electrical.i2c?.controllers;
    if (typeof maxBuses === 'number' && declared.length > maxBuses) {
      results.push(res('warning', 'i2c_bus_count_exceeded', 'interface', `${ctl.instance.id} declares ${declared.length} I²C buses, but the catalog lists only ${maxBuses} I²C controller(s)`, [ctl.instance.id], { suggestion: 'Remove the extra config.i2c_buses entries, or use software I²C and verify it yourself.' }));
    }
    const seenPins = new Set<string>();
    for (const bus of declared) {
      const label = busLabel(ctl, bus);
      for (const pin of [bus.sda, bus.scl]) {
        if (seenPins.has(pin)) results.push(res('error', 'i2c_bus_pin_reused', 'interface', `Pin ${pin} of ${ctl.instance.id} is used by multiple I²C buses`, [ctl.instance.id], { endpoints: [pinKey(ctl.instance.id, pin)] }));
        seenPins.add(pin);
      }
      const sdaRoot = conn.direct.find(pinKey(ctl.instance.id, bus.sda));
      const sclRoot = conn.direct.find(pinKey(ctl.instance.id, bus.scl));
      if (sdaRoot === sclRoot) {
        results.push(res('error', 'i2c_sda_scl_shorted', 'interface', `SDA and SCL of ${label} are on the same net`, [ctl.instance.id], { endpoints: [pinKey(ctl.instance.id, bus.sda), pinKey(ctl.instance.id, bus.scl)] }));
      }
      buses.push({ controller: ctl, bus, label, sdaRoot, sclRoot, devices: [] });
    }
  }
  for (const dev of devices) {
    const p = i2cPins(dev)!;
    const sdaRoot = conn.direct.find(pinKey(dev.instance.id, p.sda));
    const sclRoot = conn.direct.find(pinKey(dev.instance.id, p.scl));
    const wired = comps.some((other) => other !== dev && other.pins.some((pin) => {
      const root = conn.direct.find(pinKey(other.instance.id, pin.name));
      return root === sdaRoot || root === sclRoot;
    }));
    if (!wired) continue;
    let matched = false;
    for (const bus of buses) {
      const sdaOk = bus.sdaRoot === sdaRoot;
      const sclOk = bus.sclRoot === sclRoot;
      if (sdaOk && sclOk) {
        bus.devices.push(dev);
        matched = true;
      } else if (sdaOk || sclOk || bus.sdaRoot === sclRoot || bus.sclRoot === sdaRoot) {
        results.push(
          res('warning', 'i2c_bus_mismatch', 'interface', `${dev.instance.id}: only one of SDA/SCL is connected to the ${bus.label} bus, or SDA/SCL are swapped`, [dev.instance.id, bus.controller.instance.id], {
            endpoints: [pinKey(dev.instance.id, p.sda), pinKey(dev.instance.id, p.scl)]
          })
        );
        matched = true;
      }
    }
    if (!matched) {
      results.push(res('info', 'i2c_device_without_controller', 'interface', `${dev.instance.id}: I²C pins are wired but not connected to the I²C bus of any controller`, [dev.instance.id]));
    }
  }
  for (const bus of buses) {
    const byAddr = new Map<number, PlacedComponent[]>();
    for (const dev of bus.devices) {
      const addr = i2cAddress(dev);
      if (addr === null) {
        results.push(
          res('needs_review', 'i2c_address_unknown', 'evidence', `${dev.instance.id} is on the ${bus.label} I²C bus, but its address is unknown, so conflicts cannot be checked`, [dev.instance.id], {
            suggestion: 'Enter the actual address in config.i2c_address.'
          })
        );
        continue;
      }
      byAddr.set(addr, [...(byAddr.get(addr) ?? []), dev]);
    }
    for (const [addr, devs] of byAddr) {
      if (devs.length > 1) {
        results.push(
          res('error', 'i2c_address_conflict', 'interface', `Multiple devices on the same I²C bus (${bus.label}) use address ${hex(addr)}: ${devs.map((d) => d.instance.id).join(', ')}`, devs.map((d) => d.instance.id), {
            suggestion: 'Change a configurable address (config.i2c_address), use a second bus, or add an I²C multiplexer.'
          })
        );
      }
    }
  }

  // Pull-ups are resistive paths to a supply, never direct unions of SDA/SCL.
  // Inspect each physical line once, including partial buses and remapped pins.
  const checkedLines = new Set<string>();
  const allPins = comps.flatMap((pc) => pc.pins.map((pin) => ({ pc, pin, key: pinKey(pc.instance.id, pin.name) })));
  for (const pc of [...controllers, ...devices]) {
    const pairs = pc.def.category === 'mcu' ? i2cBuses(pc) : [i2cPins(pc)!];
    for (const pair of pairs) for (const line of ['sda', 'scl'] as const) {
      const endpoint = pinKey(pc.instance.id, pair[line]);
      const root = conn.direct.find(endpoint);
      if (checkedLines.has(root)) continue;
      checkedLines.add(root);
      const attached = allPins.filter((p) => conn.direct.find(p.key) === root);
      if (!attached.some((p) => p.pc !== pc)) continue;
      const resistances: (number | undefined)[] = [];
      const supplyRoots = new Set<string>();
      let unknown = false;
      for (const dev of comps) {
        const i2c = dev.def.electrical.i2c;
        if (!i2c) continue;
        // Fixed physical pull-ups must not follow a software pin remapping.
        const fixedPins = [i2c.sda_pin, i2c.scl_pin].filter((name) => dev.pins.some((p) => p.name === name));
        if (!fixedPins.some((name) => conn.direct.find(pinKey(dev.instance.id, name)) === root)) continue;
        const pull = i2c.pullups;
        if (!pull || pull.state === 'unknown') { unknown = true; continue; }
        if (pull.state !== 'present' || !pull.supply_pin) continue;
        const supplyRoot = conn.direct.find(pinKey(dev.instance.id, pull.supply_pin));
        if (supplyRoot === root) continue;
        const supply = allPins.filter((p) => conn.direct.find(p.key) === supplyRoot && p.pin.meta.role === 'power_out');
        if (!supply.length) { unknown = true; continue; }
        resistances.push(pull.resistance_ohms);
        supplyRoots.add(supplyRoot);
      }
      for (const path of conn.conducted) {
        // Only a resistor can pull a bus up. A closed switch or a 0 Ω link
        // between SDA and a supply is a wiring mistake, not a pull-up, and
        // counting it as an unreadable one would replace a correct warning
        // with a vague "unknown".
        if (path.kind !== 'resistor') continue;
        const roots = path.pins.map((pin) => conn.direct.find(pinKey(path.componentId, pin)));
        if (!roots.includes(root) || roots[0] === roots[1]) continue;
        const other = roots[0] === root ? roots[1] : roots[0];
        if (!allPins.some((p) => conn.direct.find(p.key) === other && p.pin.meta.role === 'power_out')) continue;
        if (path.ohms === null || path.ohms <= 0) { unknown = true; continue; }
        resistances.push(path.ohms);
        supplyRoots.add(other!);
      }
      const objects = [...new Set(attached.map((p) => p.pc.instance.id))];
      const endpoints = attached.map((p) => p.key);
      if (!resistances.length || unknown) results.push(res(unknown ? 'needs_review' : 'warning', unknown ? 'i2c_pullup_unknown' : 'i2c_pullup_missing', 'interface', `${endpoint}: ${unknown ? `pull-up information or supply wiring is incomplete${resistances.length ? '; pull-ups were found, but extra parallel ones cannot be ruled out' : '; an effective pull-up cannot be confirmed'}` : 'no I²C pull-up to a supply was found'}`, objects, { endpoints, suggestion: 'Check the built-in pull-ups on the modules; external pull-ups should connect SDA and SCL, each through a resistor, to a compatible supply.' }));
      if (resistances.length > 1) {
        const equivalent = supplyRoots.size === 1 && resistances.every((r) => r !== undefined) ? 1 / resistances.reduce<number>((g, r) => g + 1 / r!, 0) : null;
        results.push(res('warning', 'i2c_pullup_parallel', 'interface', `${endpoint}: found ${resistances.length} pull-ups in parallel${equivalent === null ? (supplyRoots.size > 1 ? ' on different supply nodes, so they cannot be combined into one parallel value' : ', resistance values incomplete') : `, equivalent to about ${Math.round(equivalent)} Ω`}; check sink current and rise time`, objects, { endpoints }));
      }
    }
  }

  // Multiplexing is conditional risk, whereas reserved memory pins are unavailable.
  for (const pc of comps) for (const pin of pc.pins) {
    if (!pin.meta.reserved && !pin.meta.multiplex?.length) continue;
    const endpoint = pinKey(pc.instance.id, pin.name);
    const used = allPins.some((p) => p.pc !== pc && conn.full.connected(endpoint, p.key)) ||
      [...model.wires.values()].some((w) => w.conducts && w.from && conn.direct.connected(endpoint, w.from.address));
    if (!used) continue;
    if (pin.meta.reserved) results.push(res('warning', 'reserved_pin_used', 'interface', `${endpoint} is used by the on-board ${pin.meta.reserved} and cannot serve as an external GPIO. ${pin.meta.notes ?? ''}`, [pc.instance.id], { endpoints: [endpoint] }));
    for (const kind of pin.meta.multiplex ?? []) {
      const explanation = kind === 'strapping' ? 'External circuitry may change the level sampled at power-on/reset, affecting boot, memory voltage or debug selection' : kind === 'usb' ? 'Shared with native USB D−/D+; may conflict when USB is used at the same time' : 'Shared with the external JTAG debug interface; may conflict when that interface is enabled';
      results.push(res('warning', `gpio_${kind}_used`, 'interface', `${endpoint}: ${explanation}. ${pin.meta.notes ?? ''}`, [pc.instance.id], { endpoints: [endpoint], suggestion: 'Prefer a regular GPIO. If you must use this one, check the board variant, boot levels and firmware peripheral configuration. Static checks do not infer eFuse or runtime multiplexing state.' }));
    }
  }

  // ------------------------------------------------------------ evidence
  for (const pb of model.boards.values()) {
    if (pb.def.geometry_status !== 'verified' || pb.def.electrical_status !== 'verified') {
      results.push(
        res('needs_review', 'model_unverified', 'evidence', `Board ${pb.instance.id} (${pb.def.name}) geometry=${pb.def.geometry_status}, electrical=${pb.def.electrical_status}: ${pb.def.status_notes ?? 'not measured'}`, [pb.instance.id])
      );
    }
  }
  for (const pc of comps) {
    if (pc.def.geometry_status !== 'verified' || pc.def.electrical_status !== 'verified') {
      results.push(
        res('needs_review', 'model_unverified', 'evidence', `Component ${pc.instance.id} (${pc.def.name}) geometry=${pc.def.geometry_status}, electrical=${pc.def.electrical_status}: ${pc.def.status_notes ?? 'not measured'}`, [pc.instance.id])
      );
    }
  }

  return { results, connectivity: conn };
}
